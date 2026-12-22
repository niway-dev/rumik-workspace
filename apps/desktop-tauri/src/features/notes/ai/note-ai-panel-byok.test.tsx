import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiStreamChunk, AiStreamPayload, ProviderView } from "@/bindings";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";

vi.mock("@/bindings", () => ({
  commands: {
    adeGetConfig: vi.fn(async () => ({ preset: null, binaryPath: null })),
    adeRunTask: vi.fn(),
    noteAudioList: vi.fn(async () => []),
    noteAudioPath: vi.fn(async () => ""),
  },
  events: {},
}));

import type { AiStreamApi } from "./ai-adapter";
import { NoteAiPanel } from "./note-ai-panel";
import { AI_PROVIDERS_CHANGED } from "./note-ai-runner-choice";

const view = (over: Partial<ProviderView>): ProviderView => ({
  id: "anthropic-1",
  kind: "anthropic",
  label: "My Claude",
  baseUrl: "https://api.anthropic.com",
  model: "claude-x",
  hasKey: true,
  host: "api.anthropic.com",
  local: false,
  ...over,
});
const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

function streams() {
  const handlers = new Set<(chunk: AiStreamChunk) => void>();
  const started: { requestId: string; providerId: string; prompt: string }[] = [];
  const cancelled: string[] = [];
  const api: AiStreamApi = {
    listen: async (handler) => {
      handlers.add(handler);
      return () => handlers.delete(handler);
    },
    start: async (requestId, providerId, prompt) => {
      started.push({ requestId, providerId, prompt });
    },
    cancel: async (requestId) => {
      cancelled.push(requestId);
    },
  };
  const emit = (seq: number, payload: AiStreamPayload) =>
    act(() => {
      const requestId = started[started.length - 1]?.requestId ?? "";
      for (const handler of handlers) handler({ requestId, seq, payload });
    });
  return { api, started, cancelled, emit };
}

function setup(providers: ProviderView[], over: { configured?: boolean } = {}) {
  installFakeApi();
  const content = { type: "doc", content: [para("Alpha"), para("Beta")] };
  const editor = { getContent: () => content, replaceContent: vi.fn(() => true) };
  const run = vi.fn();
  const s = streams();
  renderWithProviders(
    <NoteAiPanel
      noteId="n1"
      profileKey="abc.db"
      online
      readOnly={false}
      teams={[]}
      getEditor={() => editor}
      createDoc={vi.fn()}
      onOpenTeam={vi.fn()}
      run={run}
      configured={over.configured ?? true}
      providersApi={{ list: async () => providers }}
      streamApi={s.api}
    />,
  );
  return { editor, run, ...s };
}

const openPanel = () => userEvent.click(screen.getByRole("button", { name: "AI tools" }));

describe("NoteAiPanel with a bring-your-own-key provider", () => {
  beforeEach(() => window.localStorage.clear());

  it("offers no selector when no provider can run", async () => {
    setup([view({ hasKey: false })]);
    await openPanel();
    await waitFor(() => expect(screen.getByText(/goes to the AI CLI you configured/)).toBeTruthy());
    expect(screen.queryByLabelText("Run with")).toBeNull();
  });

  it("offers Ollama without a key, and says the text stays on this computer", async () => {
    const t = setup([
      view({
        id: "ollama-1",
        kind: "ollama",
        label: "Local",
        hasKey: false,
        host: "127.0.0.1:11434",
        local: true,
      }),
    ]);
    await openPanel();
    await userEvent.selectOptions(await screen.findByLabelText("Run with"), "ollama-1");
    expect(screen.getByRole("note").textContent).toMatch(/127\.0\.0\.1:11434, on this computer/);
    expect(t.run).not.toHaveBeenCalled();
  });

  it("names the host, streams a live preview, and applies only on the button", async () => {
    const t = setup([view({})], { configured: false });
    await openPanel();
    await userEvent.selectOptions(await screen.findByLabelText("Run with"), "anthropic-1");
    expect(screen.getByRole("note").textContent).toMatch(
      /sent over the internet to api\.anthropic\.com/,
    );
    // The CLI is not configured, yet the provider makes the tools available.
    await userEvent.click(screen.getByRole("checkbox", { name: /Beta/ }));
    await userEvent.click(screen.getByRole("button", { name: "Summarize" }));
    await waitFor(() => expect(t.started).toHaveLength(1));
    expect(t.started[0]?.providerId).toBe("anthropic-1");
    expect(t.started[0]?.prompt).toContain("Beta");
    expect(t.started[0]?.prompt).not.toContain("Alpha");
    expect(t.run).not.toHaveBeenCalled();

    await t.emit(0, { type: "delta", text: '{"title":"S",' });
    expect((await screen.findByLabelText("Streamed answer")).textContent).toBe('{"title":"S",');
    await t.emit(1, { type: "delta", text: '"markdown":"Short"}' });
    await t.emit(2, { type: "done" });

    await screen.findByRole("list", { name: "Changes to your note" });
    expect(screen.queryByLabelText("Streamed answer")).toBeNull();
    expect(t.editor.replaceContent).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Replace with this" }));
    expect(t.editor.replaceContent).toHaveBeenCalledTimes(1);
  });

  it("cancels the request in the Rust core and drops the answer", async () => {
    const t = setup([view({})]);
    await openPanel();
    await userEvent.selectOptions(await screen.findByLabelText("Run with"), "anthropic-1");
    await userEvent.click(screen.getByRole("button", { name: "Summarize" }));
    await waitFor(() => expect(t.started).toHaveLength(1));
    await t.emit(0, { type: "delta", text: "partial" });
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(t.cancelled).toEqual([t.started[0]?.requestId]));
    await t.emit(1, { type: "done" });
    expect(screen.queryByRole("list", { name: "Changes to your note" })).toBeNull();
    expect(t.editor.replaceContent).not.toHaveBeenCalled();
  });

  it("shows a provider failure and writes nothing", async () => {
    const t = setup([view({})]);
    await openPanel();
    await userEvent.selectOptions(await screen.findByLabelText("Run with"), "anthropic-1");
    await userEvent.click(screen.getByRole("button", { name: "Summarize" }));
    await waitFor(() => expect(t.started).toHaveLength(1));
    await t.emit(0, { type: "error", message: "The provider answered 401." });
    expect((await screen.findByRole("alert")).textContent).toMatch(/The provider answered 401\./);
    expect(t.editor.replaceContent).not.toHaveBeenCalled();
  });

  it("remembers the choice, and falls back to the CLI when that provider is gone", async () => {
    window.localStorage.setItem("rumik.noteAi.runner", "removed-provider");
    setup([view({})]);
    await openPanel();
    const select = (await screen.findByLabelText("Run with")) as HTMLSelectElement;
    expect(select.value).toBe("cli");
    await userEvent.selectOptions(select, "anthropic-1");
    expect(window.localStorage.getItem("rumik.noteAi.runner")).toBe("anthropic-1");
  });

  it("re-reads the providers when Settings changes one", async () => {
    installFakeApi();
    let list: ProviderView[] = [];
    const editor = {
      getContent: () => ({ type: "doc", content: [para("A")] }),
      replaceContent: vi.fn(),
    };
    renderWithProviders(
      <NoteAiPanel
        noteId="n1"
        profileKey={null}
        online
        readOnly={false}
        teams={[]}
        getEditor={() => editor}
        createDoc={vi.fn()}
        onOpenTeam={vi.fn()}
        run={vi.fn()}
        configured
        providersApi={{ list: async () => list }}
        streamApi={streams().api}
      />,
    );
    await openPanel();
    expect(screen.queryByLabelText("Run with")).toBeNull();
    list = [view({})];
    act(() => void window.dispatchEvent(new Event(AI_PROVIDERS_CHANGED)));
    expect(await screen.findByLabelText("Run with")).toBeTruthy();
  });
});

describe("NoteAiPanel asked to summarize one recording", () => {
  beforeEach(() => window.localStorage.clear());

  it("waits for the chosen provider and sends only that recording", async () => {
    installFakeApi();
    window.localStorage.setItem("rumik.noteAi.runner", "anthropic-1");
    const content = {
      type: "doc",
      content: [
        para("Typed by hand"),
        {
          type: "recordingBlock",
          attrs: {
            recordingId: "rec-1",
            title: "Standup",
            lines: [{ speaker: "me", text: "Said aloud", offsetMs: 0 }],
          },
        },
      ],
    };
    const run = vi.fn();
    const s = streams();
    renderWithProviders(
      <NoteAiPanel
        noteId="n1"
        profileKey="abc.db"
        online
        readOnly={false}
        teams={[]}
        getEditor={() => ({ getContent: () => content, replaceContent: () => true })}
        createDoc={vi.fn()}
        onOpenTeam={vi.fn()}
        run={run}
        configured
        providersApi={{ list: async () => [view({})] }}
        streamApi={s.api}
        open
        onOpenChange={() => {}}
        request={{ recordingId: "rec-1", nonce: 1 }}
      />,
    );
    await waitFor(() => expect(s.started).toHaveLength(1));
    expect(s.started[0]!.providerId).toBe("anthropic-1");
    expect(s.started[0]!.prompt).toContain("Said aloud");
    expect(s.started[0]!.prompt).not.toContain("Typed by hand");
    expect(run).not.toHaveBeenCalled();
  });
});
