import { act, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { installFakeApi } from "@/test/fake-api";
import { renderWithProviders } from "@/test/render";
import { DictationProvider } from "../notes/dictation/dictation-provider";
import { fakeDictationApi } from "../notes/dictation/fake-dictation-api";
import {
  PANEL_EVENTS,
  type PanelIntentBody,
  type PanelReply,
  type PanelSnapshot,
} from "./protocol";
import { RecorderPanelBridge } from "./recorder-panel-bridge";

type Handler = (event: { payload: unknown }) => void;

// One in-memory event bus stands in for Tauri's; the bridge and the dictation provider are real.
const bus = vi.hoisted(() => ({
  handlers: new Map<string, Set<(event: { payload: unknown }) => void>>(),
  sent: [] as Array<{ name: string; payload: unknown }>,
  listen(name: string, handler: (event: { payload: unknown }) => void) {
    const set = this.handlers.get(name) ?? new Set();
    set.add(handler);
    this.handlers.set(name, set);
    return Promise.resolve(() => void set.delete(handler));
  },
}));

vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  isTauri: () => true,
}));
vi.mock("@tauri-apps/api/event", () => ({
  emit: async (name: string, payload: unknown) => void bus.sent.push({ name, payload }),
  listen: (name: string, handler: Handler) => bus.listen(name, handler),
}));
vi.mock("@/bindings", async (original) => {
  const real = await original<typeof import("@/bindings")>();
  const event = (name: string) => ({ listen: (handler: Handler) => bus.listen(name, handler) });
  return {
    ...real,
    events: {
      dictationStateChanged: event("state"),
      sttTranscriptSegment: event("segment"),
      recorderPanelVisibility: event("visibility"),
    },
  };
});
const notes = vi.hoisted(() => ({
  rows: [{ id: "n1", title: "Standup", mode: "meeting", tags: [], createdAt: 0, updatedAt: 0 }],
  createNote: vi.fn(async () => ({ noteId: "n2" })),
}));
vi.mock("@rumik/sync-react", async (original) => ({
  ...(await original<typeof import("@rumik/sync-react")>()),
  useNotes: () => notes.rows,
  useReplicaRows: () => [{ id: "w1" }],
  useNoteActions: () => ({ createNote: notes.createNote }),
}));
vi.mock("@/features/notes/use-note-server", () => ({ useNoteServer: () => ({}) }));
vi.mock("@/features/sync/desktop-sync-provider", () => ({ useReplicaKey: () => "profile-1" }));
const dispatch = vi.hoisted(() => vi.fn());
vi.mock("@/features/tabs/desktop-tabs-provider", () => ({ useDesktopTabs: () => ({ dispatch }) }));

const fire = (name: string, payload: unknown): void => {
  for (const handler of bus.handlers.get(name) ?? []) handler({ payload });
};
const snapshots = (): PanelSnapshot[] =>
  bus.sent
    .filter((entry) => entry.name === PANEL_EVENTS.snapshot)
    .map((entry) => entry.payload as PanelSnapshot);
const last = (): PanelSnapshot | undefined => snapshots().at(-1);
const count = (name: string): number => bus.sent.filter((entry) => entry.name === name).length;

async function mount() {
  installFakeApi();
  const fake = fakeDictationApi({ enabled: true });
  const view = renderWithProviders(
    <DictationProvider
      api={fake.api}
      profileKey={() => "profile-1"}
      createContinuationNote={async () => "cont"}
      openNote={() => {}}
      noteTitle={() => ""}
      isViewing={() => true}
      teardownMs={10}
      stopTimeoutMs={10}
    >
      <RecorderPanelBridge />
    </DictationProvider>,
  );
  await waitFor(() => expect(fake.listenerCount()).toBeGreaterThanOrEqual(4));
  await waitFor(() => expect(count(PANEL_EVENTS.hello)).toBeGreaterThan(0));
  /** One state change, as Rust tells it to the controller and to the bridge. */
  const state = (...args: Parameters<typeof fake.emitState>): void =>
    act(() => {
      const [phase, extra] = args;
      fire("state", { phase, sessionId: phase === "idle" ? "" : "s1", ...extra });
      fake.emitState(...args);
    });
  const visibility = (visible: boolean): Promise<void> =>
    act(async () => fire("visibility", { visible }));
  let asked = 0;
  const intent = async (body: PanelIntentBody, sessionId: string | null): Promise<PanelReply> => {
    const before = count(PANEL_EVENTS.reply);
    await act(async () =>
      fire(PANEL_EVENTS.intent, {
        requestId: `q${++asked}`,
        profileKey: "profile-1",
        sessionId,
        body,
      }),
    );
    await waitFor(() => expect(count(PANEL_EVENTS.reply)).toBe(before + 1));
    return bus.sent.filter((e) => e.name === PANEL_EVENTS.reply).at(-1)!.payload as PanelReply;
  };
  return { ...fake, view, state, visibility, intent };
}

describe("RecorderPanelBridge", () => {
  beforeEach(() => {
    bus.handlers.clear();
    bus.sent.length = 0;
    notes.createNote.mockClear();
    dispatch.mockClear();
  });

  it("sends the panel every change of a recording while it is open", async () => {
    const t = await mount();
    await t.visibility(true);
    await waitFor(() => expect(last()?.session).toBeNull());
    t.state("listening", { mode: "meeting" });
    await waitFor(() => expect(last()?.session?.phase).toBe("recording"));
    // Nothing else changes here, so only the dictation subscription can carry the pause.
    act(() => t.emitState("paused", { mode: "meeting", elapsedMs: 2_000 }));
    await waitFor(() => expect(last()?.session?.phase).toBe("paused"));
  });

  it("offers the recording that ended while the panel was closed", async () => {
    const t = await mount();
    t.state("listening", { mode: "meeting" });
    t.state("draining", { mode: "meeting", elapsedMs: 90_000 });
    t.state("idle");
    await t.visibility(true);
    await waitFor(() =>
      expect(last()?.saved).toMatchObject({ noteId: "n1", title: "Standup", durationMs: 90_000 }),
    );
  });

  it("keeps a hidden panel current when a recording starts, but not with its text", async () => {
    const t = await mount();
    t.state("listening", { mode: "meeting" });
    await waitFor(() => expect(last()?.session?.phase).toBe("recording"), { timeout: 2_500 });
    const sent = snapshots().length;
    act(() => fire("segment", { sessionId: "s1", text: "hello", speaker: "me", final: true }));
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    expect(snapshots()).toHaveLength(sent);
  });

  it("lets a new recording start after one failed", async () => {
    const t = await mount();
    await t.visibility(true);
    t.state("listening");
    t.state("error", { error: "The microphone was unplugged" });
    await waitFor(() => expect(last()?.session).toBeNull());
    expect(await t.intent({ type: "record-voice" }, null)).toMatchObject({ ok: true });
    expect(notes.createNote).toHaveBeenCalledOnce();
  });

  it("answers a panel that opened before it was listening", async () => {
    await mount();
    await act(async () => fire(PANEL_EVENTS.ready, { open: true }));
    expect(last()?.profileKey).toBe("profile-1");
  });

  it("counts for itself and tells the panel to forget it when it goes away", async () => {
    const first = await mount();
    await first.visibility(true);
    await waitFor(() => expect(last()).toBeDefined());
    const old = last()!;
    first.state("listening");
    first.view.unmount();
    expect(bus.sent.at(-1)).toEqual({ name: PANEL_EVENTS.bye, payload: { source: old.source } });
    const sent = bus.sent.length;
    // The throttled snapshot that was waiting dies with it.
    await new Promise((resolve) => setTimeout(resolve, 260));
    expect(bus.sent).toHaveLength(sent);

    const second = await mount();
    await second.visibility(true);
    await waitFor(() => expect(last()!.source).not.toBe(old.source));
  });
});
