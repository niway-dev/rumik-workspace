import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";

vi.mock("@/bindings", () => ({
  commands: {
    adeGetConfig: vi.fn(async () => ({ preset: "claude", binaryPath: "/usr/bin/claude" })),
    adeRunTask: vi.fn(),
    adeCancel: vi.fn(async () => {}),
    noteAudioList: vi.fn(async () => [{ audioId: "a1" }, { audioId: "a2" }]),
    noteAudioPath: vi.fn(async (_profile: string, id: string) => `/audio/${id}.opus`),
  },
}));

import { NoteAiPanel, type NoteAiPanelProps } from "./note-ai-panel";
import { hasTicketPrefill, takeTicketPrefill } from "./ticket-prefill";

const para = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });
const doc = (...texts: string[]) => ({ type: "doc", content: texts.map(para) });

function setup(over: Partial<NoteAiPanelProps> = {}, initial: unknown = doc("Alpha", "Beta")) {
  installFakeApi();
  let content = initial;
  const editor = {
    getContent: () => content,
    replaceContent: vi.fn((next: unknown) => {
      content = next;
      return true;
    }),
  };
  const run = vi.fn();
  const createDoc = vi.fn(async () => ({ docId: "d1", key: "DOC-9" }));
  const onOpenTeam = vi.fn();
  function Harness() {
    const [, setTick] = useState(0);
    return (
      <>
        <button type="button" onClick={() => setTick((n) => n + 1)}>
          re-render parent
        </button>
        <NoteAiPanel
          noteId="n1"
          profileKey="abc.db"
          online
          readOnly={false}
          teams={[{ id: "t1", name: "Core" }]}
          getEditor={() => editor}
          createDoc={createDoc}
          onOpenTeam={onOpenTeam}
          run={run}
          configured
          {...over}
        />
      </>
    );
  }
  const view = renderWithProviders(<Harness />);
  return { editor, run, createDoc, onOpenTeam, view, set: (next: unknown) => (content = next) };
}

const answer = (value: unknown) => JSON.stringify(value);

describe("NoteAiPanel", () => {
  beforeEach(() => {
    while (hasTicketPrefill("t1")) takeTicketPrefill("t1");
  });

  it("says no AI CLI is configured and offers no run", async () => {
    setup({ configured: false });
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    expect(screen.getByText(/Choose an AI CLI in Settings/)).toBeTruthy();
    expect((screen.getByRole("button", { name: "Summarize" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

  it("sends only the checked blocks, shows the compare, and applies it only on the button", async () => {
    const t = setup();
    t.run.mockResolvedValue(answer({ title: "S", markdown: "Short" }));
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("checkbox", { name: /Beta/ }));
    await userEvent.click(screen.getByRole("button", { name: "Summarize" }));
    await screen.findByRole("list", { name: "Changes to your note" });
    expect(t.run.mock.calls[0]?.[0]).toContain("Beta");
    expect(t.run.mock.calls[0]?.[0]).not.toContain("Alpha");
    expect(t.run.mock.calls[0]?.[1]).toBe("noteFormalize");
    expect(t.editor.replaceContent).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Replace with this" }));
    expect(t.editor.replaceContent).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/Applied/)).toBeTruthy();
  });

  it("refuses to apply when the note changed while the AI worked", async () => {
    const t = setup();
    t.run.mockImplementation(async () => {
      t.set(doc("Alpha", "Beta typed meanwhile"));
      return answer({ title: "S", markdown: "Short" });
    });
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Summarize" }));
    await userEvent.click(await screen.findByRole("button", { name: "Replace with this" }));
    expect(t.editor.replaceContent).not.toHaveBeenCalled();
    expect(screen.getByText(/changed while the AI worked/)).toBeTruthy();
  });

  it("shows a rejected answer as an error and writes nothing", async () => {
    const t = setup();
    t.run.mockResolvedValue("not json at all");
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Summarize" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/could not do that/);
    expect(t.editor.replaceContent).not.toHaveBeenCalled();
  });

  it("ignores an answer that arrives after Cancel", async () => {
    const t = setup();
    let release: (value: string) => void = () => {};
    t.run.mockImplementation(() => new Promise<string>((resolve) => (release = resolve)));
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Summarize" }));
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    release(answer({ title: "S", markdown: "Short" }));
    await waitFor(() => expect(screen.getByText(/Cancelled/)).toBeTruthy());
    expect(screen.queryByRole("list", { name: "Changes to your note" })).toBeNull();
  });

  it("stops the CLI run on Cancel, and only when one is running", async () => {
    const cancelRun = vi.fn(async () => {});
    const t = setup({ cancelRun });
    t.run.mockImplementation(() => new Promise<string>(() => {}));
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Summarize" }));
    await userEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(cancelRun).toHaveBeenCalledTimes(1);
  });

  it("stops the CLI run when the member leaves the note", async () => {
    const cancelRun = vi.fn(async () => {});
    const t = setup({ cancelRun });
    t.run.mockImplementation(() => new Promise<string>(() => {}));
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Summarize" }));
    await screen.findByRole("button", { name: "Cancel" });
    t.view.unmount();
    expect(cancelRun).toHaveBeenCalledTimes(1);
  });

  it("does not call the cancel command when no run is in flight", async () => {
    const cancelRun = vi.fn(async () => {});
    const t = setup({ cancelRun });
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    t.view.unmount();
    expect(cancelRun).not.toHaveBeenCalled();
  });

  it("creates a workspace document only after the preview, with the scope warning, and disables it offline", async () => {
    const t = setup();
    t.run.mockResolvedValue(answer({ title: "Spec", markdown: "# Spec\n\nBody" }));
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Make a doc" }));
    await screen.findByText(/visible to everyone who can open workspace docs/);
    expect(t.createDoc).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Create document" }));
    await screen.findByText("Created DOC-9.");
    expect(t.createDoc).toHaveBeenCalledTimes(1);
    expect(t.editor.replaceContent).not.toHaveBeenCalled();
  });

  it("does not offer Create document while offline", async () => {
    const t = setup({ online: false });
    t.run.mockResolvedValue(answer({ title: "Spec", markdown: "Body" }));
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Make a doc" }));
    const create = await screen.findByRole("button", { name: "Create document" });
    expect((create as HTMLButtonElement).disabled).toBe(true);
  });

  it("hands a ticket to the team's New issue dialog without creating it", async () => {
    const t = setup();
    t.run.mockResolvedValue(answer({ title: "Export", description: "Do **it**", priority: 2 }));
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Make a ticket" }));
    await userEvent.click(await screen.findByRole("button", { name: "Open in New issue" }));
    expect(t.onOpenTeam).toHaveBeenCalledWith("t1");
    const taken = takeTicketPrefill("t1");
    expect(taken).toMatchObject({ title: "Export", priority: 2, noteId: "n1" });
  });

  it("previews the handoff text and copies exactly what is shown, with audio only when ticked", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const t = setup();
    t.run.mockResolvedValue(answer({ title: "Export", description: "Body", priority: 1 }));
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Make a ticket" }));
    await userEvent.click(await screen.findByRole("button", { name: "Prepare agent handoff" }));
    const copy = await screen.findByRole("button", { name: "Copy" });
    expect((copy as HTMLButtonElement).disabled).toBe(true);
    await userEvent.type(screen.getByLabelText("Ticket key"), "RMK-12");
    const audio = await screen.findByRole("checkbox", { name: /local audio file/ });
    expect((audio as HTMLInputElement).checked).toBe(false);
    await userEvent.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const first = (writeText.mock.calls[0] as unknown as [string])[0];
    expect(first).toContain("rumik issues get RMK-12 --md");
    expect(first).not.toContain("/audio/");
    await userEvent.click(audio);
    await userEvent.click(screen.getByRole("button", { name: /Copy|Copied/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(2));
    expect((writeText.mock.calls[1] as unknown as [string])[0]).toContain(
      "/audio/a1.opus, /audio/a2.opus",
    );
  });

  it("keeps the checked blocks when the parent re-renders", async () => {
    setup();
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("checkbox", { name: /Beta/ }));
    // A new `getEditor` function on every render, as NoteView passes it.
    await userEvent.click(screen.getByRole("button", { name: "re-render parent" }));
    expect((screen.getByRole("checkbox", { name: /Beta/ }) as HTMLInputElement).checked).toBe(true);
  });

  it("keeps a created document across hide and reopen, so Create cannot run twice", async () => {
    const t = setup();
    t.run.mockResolvedValue(answer({ title: "Spec", markdown: "Body" }));
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Make a doc" }));
    await userEvent.click(await screen.findByRole("button", { name: "Create document" }));
    await screen.findByText("Created DOC-9.");
    await userEvent.click(screen.getByRole("button", { name: "Hide AI tools" }));
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    expect(screen.getByText("Created DOC-9.")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Create document" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(t.createDoc).toHaveBeenCalledTimes(1);
  });

  it("shows the source beside the proposal for a doc and for a ticket before any action", async () => {
    const t = setup();
    t.run.mockResolvedValueOnce(answer({ title: "Spec", markdown: "Formal body" }));
    await userEvent.click(screen.getByRole("button", { name: "AI tools" }));
    await userEvent.click(screen.getByRole("button", { name: "Make a doc" }));
    const docDiff = await screen.findByRole("list", { name: "Changes to your note" });
    expect(docDiff.textContent).toContain("Alpha");
    expect(docDiff.textContent).toContain("Formal body");
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    t.run.mockResolvedValueOnce(answer({ title: "T", description: "Ticket body", priority: 1 }));
    await userEvent.click(screen.getByRole("button", { name: "Make a ticket" }));
    const ticketDiff = await screen.findByRole("list", { name: "Changes to your note" });
    expect(ticketDiff.textContent).toContain("Alpha");
    expect(ticketDiff.textContent).toContain("Ticket body");
  });
});
