import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { I18nProvider, messages } from "@rumik/i18n";
import { FIXTURES, FIXTURE_NOW, type FixtureName } from "./fixtures";
import { IntentRunner, handleIntent, type IntentHost } from "./intent-handler";
import type { PanelLevels, PanelTransport } from "./panel-transport";
import {
  clockAt,
  countdownAt,
  validateIntent,
  type IntentContext,
  type PanelIntent,
  type PanelReply,
  type PanelSnapshot,
} from "./protocol";
import { RecorderPanelView } from "./recorder-panel-view";
import { NOT_READY_AFTER_MS, REPLY_TIMEOUT_MS, RecorderPanelWindow } from "./recorder-panel-window";
import { SegmentLines } from "./segment-lines";
import { buildSession, buildSnapshot, formatRecentAt, recentsOf } from "./snapshot-builder";
import { NO_RECORDING, type DictationSnapshot } from "../notes/dictation/dictation-controller";

type Handlers = Omit<
  Parameters<typeof RecorderPanelView>[0],
  "snapshot" | "now" | "quick" | "line" | "error"
>;

const context = (patch: Partial<IntentContext> = {}): IntentContext => ({
  profileKey: "profile-1",
  sessionId: "s1",
  savedNoteId: null,
  voice: { enabled: true, reason: null },
  meeting: { enabled: true, reason: null },
  ...patch,
});

const intent = (body: PanelIntent["body"], patch: Partial<PanelIntent> = {}): PanelIntent => ({
  requestId: "q1",
  profileKey: "profile-1",
  sessionId: "s1",
  body,
  ...patch,
});

describe("intent validation", () => {
  it("accepts an add-line for the session the panel showed", () => {
    expect(validateIntent(intent({ type: "add-line", text: "hi", atMs: 5000 }), context())).toEqual(
      {
        ok: true,
      },
    );
  });

  it("drops an add-line for a session that has been replaced", () => {
    const stale = intent({ type: "add-line", text: "hi", atMs: 5000 }, { sessionId: "old" });
    expect(validateIntent(stale, context())).toEqual({ ok: false, reason: "stale-session" });
  });

  it("drops an add-line when nothing records any more", () => {
    const verdict = validateIntent(
      intent({ type: "add-line", text: "hi", atMs: 5000 }),
      context({ sessionId: null }),
    );
    expect(verdict).toEqual({ ok: false, reason: "no-session" });
  });

  it("drops an intent from another profile, except opening the settings", () => {
    const other = context({ profileKey: "profile-2" });
    expect(validateIntent(intent({ type: "open-note", noteId: "n1" }), other)).toEqual({
      ok: false,
      reason: "other-profile",
    });
    expect(validateIntent(intent({ type: "open-settings" }), other)).toEqual({ ok: true });
  });

  it("never starts a recording over one that began after the panel drew", () => {
    const verdict = validateIntent(
      intent({ type: "record-voice" }, { sessionId: null }),
      context(),
    );
    expect(verdict).toEqual({ ok: false, reason: "stale-session" });
  });

  it("refuses a recording the settings do not allow, and a blank or oversized text", () => {
    const idle = context({ sessionId: null, voice: { enabled: false, reason: "off" } });
    expect(validateIntent(intent({ type: "record-voice" }, { sessionId: null }), idle)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(validateIntent(intent({ type: "quick-note", text: "  " }), context())).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(
      validateIntent(intent({ type: "add-line", text: "x".repeat(2001), atMs: 0 }), context()),
    ).toEqual({ ok: false, reason: "invalid" });
  });

  it("continues only the note of the row the panel showed", () => {
    const idle = context({ sessionId: null, savedNoteId: "n1" });
    const ask = (noteId: string) =>
      validateIntent(intent({ type: "continue", noteId }, { sessionId: null }), idle);
    expect(ask("n1")).toEqual({ ok: true });
    expect(ask("n9")).toEqual({ ok: false, reason: "stale-session" });
  });
});

describe("intent handler", () => {
  const host = (patch: Partial<IntentHost> = {}): IntentHost => ({
    context: () => context(),
    recordVoice: vi.fn(async () => {}),
    recordMeeting: vi.fn(async () => {}),
    continueSaved: vi.fn(async () => {}),
    openNote: vi.fn(),
    openSettings: vi.fn(),
    quickNote: vi.fn(async () => {}),
    addLine: vi.fn(async () => {}),
    ...patch,
  });

  it("performs a valid intent and answers ok", async () => {
    const h = host();
    const reply = await handleIntent(intent({ type: "add-line", text: " hi ", atMs: 5000 }), h);
    expect(reply).toEqual({ requestId: "q1", ok: true });
    expect(h.addLine).toHaveBeenCalledWith("hi", 5000);
  });

  it("answers a stale intent without performing it", async () => {
    const h = host();
    const reply = await handleIntent(
      intent({ type: "add-line", text: "hi", atMs: 1 }, { sessionId: "old" }),
      h,
    );
    expect(reply).toEqual({ requestId: "q1", ok: false, reason: "stale-session" });
    expect(h.addLine).not.toHaveBeenCalled();
  });

  it("performs a retried intent once and gives the retry the first answer", async () => {
    let finish = (): void => {};
    const quickNote = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const h = host({ quickNote });
    const runner = new IntentRunner();
    const note = intent({ type: "quick-note", text: "buy milk" });
    const first = runner.run(note, h);
    const during = runner.run(note, h);
    finish();
    expect(await first).toEqual({ requestId: "q1", ok: true });
    expect(await during).toEqual({ requestId: "q1", ok: true });
    expect(await runner.run(note, h)).toEqual({ requestId: "q1", ok: true });
    expect(quickNote).toHaveBeenCalledOnce();
  });

  it("joins a start that is still running, and starts again once it is over", async () => {
    let finish = (): void => {};
    const recordVoice = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    const recordMeeting = vi.fn(async () => {});
    const h = host({ context: () => context({ sessionId: null }), recordVoice, recordMeeting });
    const runner = new IntentRunner();
    const press = (requestId: string, type: "record-voice" | "record-meeting") =>
      runner.run(intent({ type }, { requestId, sessionId: null }), h);
    const first = press("q1", "record-voice");
    const second = press("q2", "record-voice");
    expect(await press("q3", "record-meeting")).toMatchObject({ requestId: "q3", ok: false });
    finish();
    expect(await first).toEqual({ requestId: "q1", ok: true });
    expect(await second).toEqual({ requestId: "q2", ok: true });
    expect(recordVoice).toHaveBeenCalledOnce();
    expect(recordMeeting).not.toHaveBeenCalled();

    // That recording was stopped: the next press is a new recording.
    const later = press("q4", "record-voice");
    finish();
    expect(await later).toEqual({ requestId: "q4", ok: true });
    expect(recordVoice).toHaveBeenCalledTimes(2);
  });

  it("really runs the retry of an intent that failed", async () => {
    const quickNote = vi.fn(async () => {});
    quickNote.mockRejectedValueOnce(new Error("disk full"));
    const h = host({ quickNote });
    const runner = new IntentRunner();
    const note = intent({ type: "quick-note", text: "buy milk" });
    expect(await runner.run(note, h)).toMatchObject({ ok: false, reason: "failed" });
    expect(await runner.run(note, h)).toEqual({ requestId: "q1", ok: true });
    expect(quickNote).toHaveBeenCalledTimes(2);
  });

  it("answers failed when the action throws", async () => {
    const h = host({ quickNote: vi.fn(async () => Promise.reject(new Error("offline"))) });
    const reply = await handleIntent(intent({ type: "quick-note", text: "x" }), h);
    expect(reply).toEqual({ requestId: "q1", ok: false, reason: "failed" });
  });
});

describe("snapshot", () => {
  const dictation = (patch: Partial<DictationSnapshot>): DictationSnapshot => ({
    phase: "listening",
    mode: "meeting",
    noteId: "n1",
    savingAudio: false,
    error: null,
    notices: [],
    targetNoteId: "n1",
    links: [],
    ...NO_RECORDING,
    micMuted: true,
    device: "Mic",
    silence: { since: FIXTURE_NOW - 310_000, stopAt: FIXTURE_NOW + 50_000 },
    recordingId: "r1",
    recordingTitle: "Sync",
    baseMs: 10_000,
    elapsedMs: 20_000,
    resumedAt: FIXTURE_NOW - 5_000,
    ...patch,
  });
  const input = (patch: Partial<Parameters<typeof buildSession>[0]> = {}) => ({
    source: "main-1",
    seq: 3,
    profileKey: "profile-1",
    locale: "en" as const,
    theme: "dark" as const,
    now: FIXTURE_NOW,
    dictation: dictation({}),
    sessionId: "s1",
    title: "Sync",
    lines: [],
    voice: { enabled: true, reason: null },
    meeting: { enabled: true, reason: null },
    saved: null,
    recents: [],
    ...patch,
  });

  it("reads every clock at the moment it is built, so the panel counts forward from it", () => {
    const session = buildSession(input())!;
    expect(session.elapsedMs).toBe(35_000);
    expect(session.running).toBe(true);
    expect(session.receivedAt).toBe(FIXTURE_NOW);
    expect(session.silence).toEqual({ silentMs: 310_000, stopInMs: 50_000 });
    expect(clockAt(session, FIXTURE_NOW + 2_000)).toBe(37_000);
    expect(countdownAt(session, session.silence!.stopInMs, FIXTURE_NOW + 70_000)).toBe(0);
  });

  it("shows no session while idle or after an error, and the saved row only then", () => {
    const saved = {
      noteId: "n1",
      title: "Sync",
      kind: "meeting" as const,
      recordingId: "r1",
      durationMs: 5,
    };
    const idle = buildSnapshot(input({ dictation: dictation({ phase: "idle" }), saved }));
    expect(idle.session).toBeNull();
    expect(idle.saved).toEqual(saved);
    expect(buildSnapshot(input({ dictation: dictation({ phase: "error" }) })).session).toBeNull();
    expect(buildSnapshot(input({ saved })).saved).toBeNull();
  });

  it("maps the capture phases to the panel's words", () => {
    const phase = (value: DictationSnapshot["phase"]) =>
      buildSession(input({ dictation: dictation({ phase: value, resumedAt: null }) }))!.phase;
    expect([phase("starting"), phase("listening"), phase("paused"), phase("draining")]).toEqual([
      "starting",
      "recording",
      "paused",
      "finishing",
    ]);
  });

  it("lists the newest live notes with a clock, weekday or date", () => {
    const row = (id: string, updatedAt: number, patch = {}) => ({
      id,
      scopeKey: "u",
      title: id,
      mode: "quick" as const,
      tags: [],
      createdAt: 0,
      updatedAt,
      ...patch,
    });
    const hour = 3_600_000;
    const list = recentsOf(
      [
        row("old", FIXTURE_NOW - 30 * 86_400_000),
        row("gone", FIXTURE_NOW, { archivedAt: 1 }),
        row("blank", FIXTURE_NOW - hour, { title: "" }),
        row("rec", FIXTURE_NOW - 2 * hour),
      ],
      new Set(["rec"]),
      FIXTURE_NOW,
      "en",
      "Untitled note",
    );
    expect(list.map((entry) => entry.noteId)).toEqual(["blank", "rec", "old"]);
    expect(list[0]!.title).toBe("Untitled note");
    expect(list[1]!.recorded).toBe(true);
    const midnight = new Date(FIXTURE_NOW);
    midnight.setHours(0, 5, 0, 0);
    expect(formatRecentAt(midnight.getTime(), FIXTURE_NOW, "en")).toBe("00:05");
    expect(formatRecentAt(FIXTURE_NOW - 3 * 86_400_000, FIXTURE_NOW, "en")).toMatch(/^[A-Za-z]{3}/);
  });

  it("keeps the last two lines of the running session only", () => {
    const lines = new SegmentLines();
    for (const text of ["one", "two", "three"]) {
      lines.record({ sessionId: "s1", text, speaker: "them" });
    }
    expect(lines.of("s1").map((line) => line.text)).toEqual(["two", "three"]);
    expect(lines.of("s2")).toEqual([]);
    lines.record({ sessionId: "s2", text: "fresh", speaker: null });
    expect(lines.of("s1")).toEqual([]);
    expect(lines.of("s2")[0]).toMatchObject({ speaker: "me", text: "fresh" });
  });
});

function renderView(name: FixtureName, locale: "en" | "es" = "en") {
  const handlers = Object.fromEntries(
    [
      "onQuickChange",
      "onLineChange",
      "onSubmitQuick",
      "onSubmitLine",
      "onPause",
      "onResume",
      "onStop",
      "onMute",
      "onKeep",
      "onOpenNote",
      "onRecordVoice",
      "onRecordMeeting",
      "onContinue",
      "onShowWindow",
      "onOpenSettings",
      "onQuit",
    ].map((key) => [key, vi.fn()]),
  );
  render(
    <I18nProvider initialLocale={locale} messagesByLocale={messages}>
      <RecorderPanelView
        {...(handlers as unknown as Handlers)}
        snapshot={FIXTURES[name]}
        now={FIXTURE_NOW}
        quick=""
        line=""
        error={null}
      />
    </I18nProvider>,
  );
  return handlers;
}

describe("panel states", () => {
  it("idle offers both tiles, a quick note, recents and the footer", () => {
    const h = renderView("idle");
    fireEvent.click(screen.getByRole("button", { name: /Record voice/ }));
    fireEvent.click(screen.getByRole("button", { name: /Record meeting/ }));
    expect(h.onRecordVoice).toHaveBeenCalledOnce();
    expect(h.onRecordMeeting).toHaveBeenCalledOnce();
    expect(screen.getByPlaceholderText("Write a quick note")).toBeTruthy();
    expect(screen.getByText("Standup notes")).toBeTruthy();
    fireEvent.click(screen.getByText("Standup notes"));
    expect(h.onOpenNote).toHaveBeenCalledWith("n2");
    for (const name of ["Show window", "Settings", "Quit"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
  });

  it("a disabled tile says why and does nothing", () => {
    const h = renderView("idle-voice-off");
    const tile = screen.getByRole("button", { name: /Record voice/ });
    expect(tile.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(tile);
    expect(h.onRecordVoice).not.toHaveBeenCalled();
    const reason = screen.getByText("Dictation is off. Turn it on in Settings.");
    expect(tile.getAttribute("aria-describedby")).toBe(reason.id);
  });

  it("only the unavailable tile is disabled when meeting capture is missing", () => {
    renderView("idle-meeting-unavailable");
    expect(screen.getByRole("button", { name: /Record voice/ }).getAttribute("aria-disabled")).toBe(
      "false",
    );
    expect(
      screen.getByRole("button", { name: /Record meeting/ }).getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      screen.getByRole("button", { name: /Record meeting/ }).getAttribute("aria-describedby"),
    ).toBe(screen.getByText("This computer cannot capture system audio.").id);
  });

  it("just saved offers Continue and Open note", () => {
    const h = renderView("idle-saved");
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(h.onContinue).toHaveBeenCalledWith(FIXTURES["idle-saved"].saved);
    fireEvent.click(screen.getByRole("button", { name: "Open note" }));
    expect(h.onOpenNote).toHaveBeenCalledWith("n1");
  });

  it("recording shows the clock, the sources, the lines and the add-line field", () => {
    const h = renderView("recording");
    expect(screen.getByText("01:26")).toBeTruthy();
    expect(screen.getByText("Weekly sync with design")).toBeTruthy();
    expect(screen.getByText("Yes, once the board is matched.")).toBeTruthy();
    expect(screen.getByPlaceholderText("Add a line at 01:26")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    fireEvent.click(screen.getByRole("button", { name: /Stop/ }));
    expect(h.onPause).toHaveBeenCalledOnce();
    expect(h.onStop).toHaveBeenCalledOnce();
  });

  it("muted marks the mute button pressed and a press unmutes", () => {
    const h = renderView("muted");
    const button = screen.getByRole("button", { name: "Record my microphone again" });
    expect(button.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(button);
    expect(h.onMute).toHaveBeenCalledWith(false);
  });

  it("paused offers Resume instead of Pause", () => {
    const h = renderView("paused");
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(h.onResume).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  });

  it("no speech warns with the countdown and keeps recording on request", () => {
    const h = renderView("no-speech");
    // The countdown on screen ticks every second; only the spoken summary is a live region.
    expect(screen.getByText(/04:32/).closest("[aria-live]")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Keep recording" }));
    expect(h.onKeep).toHaveBeenCalledOnce();
  });

  it("starting and finishing disable what cannot be done yet", () => {
    const starting = renderView("starting");
    const pause = screen.getByRole("button", { name: "Pause" });
    expect(pause.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(pause);
    expect(starting.onPause).not.toHaveBeenCalled();
  });

  it("finishing disables stop", () => {
    renderView("finishing");
    expect(screen.getByRole("button", { name: /Stop/ }).getAttribute("aria-disabled")).toBe("true");
  });

  it("speaks Spanish", () => {
    renderView("idle", "es");
    expect(screen.getByRole("button", { name: /Grabar voz/ })).toBeTruthy();
  });
});

type Fake = ReturnType<typeof fakeTransport>;
function fakeTransport() {
  const snapshots = new Set<(snapshot: PanelSnapshot) => void>();
  const replies = new Set<(reply: PanelReply) => void>();
  const visibility = new Set<(visible: boolean) => void>();
  const hellos = new Set<() => void>();
  const byes = new Set<(source: string) => void>();
  const sent: PanelIntent[] = [];
  const transport: PanelTransport = {
    onSnapshot: (listener) => (snapshots.add(listener), () => snapshots.delete(listener)),
    onReply: (listener) => (replies.add(listener), () => replies.delete(listener)),
    onHello: (listener) => (hellos.add(listener), () => hellos.delete(listener)),
    onBye: (listener) => (byes.add(listener), () => byes.delete(listener)),
    onVisibility: (listener) => (visibility.add(listener), () => visibility.delete(listener)),
    onLevels: (_listener: (levels: PanelLevels) => void) => () => {},
    ready: vi.fn(),
    sendIntent: (value) => void sent.push(value),
    fit: vi.fn(),
    hide: vi.fn(),
    action: vi.fn(),
    pause: vi.fn(async () => {}),
    resume: vi.fn(async () => {}),
    stop: vi.fn(async () => {}),
    setMicMuted: vi.fn(async () => {}),
    keepRecording: vi.fn(async () => {}),
  };
  return {
    transport,
    sent,
    push: (snapshot: PanelSnapshot) => act(() => snapshots.forEach((fn) => fn(snapshot))),
    show: (visible: boolean) => act(() => visibility.forEach((fn) => fn(visible))),
    hello: () => act(() => hellos.forEach((fn) => fn())),
    bye: (source: string) => act(() => byes.forEach((fn) => fn(source))),
    reply: (reply: PanelReply) => act(() => replies.forEach((fn) => fn(reply))),
  };
}

function mountWindow(fake: Fake) {
  render(<RecorderPanelWindow transport={fake.transport} clock={() => FIXTURE_NOW} />);
}

describe("panel window", () => {
  it("reads the no-speech warning also when the automatic stop is off", async () => {
    const fake = fakeTransport();
    mountWindow(fake);
    fake.push({ ...FIXTURES.recording, seq: 1 });
    await screen.findByRole("button", { name: /^Stop/ });
    const live = document.querySelector("[aria-live]");
    expect(live).toHaveTextContent("Recording");
    const { session } = FIXTURES["no-speech"];
    fake.push({
      ...FIXTURES["no-speech"],
      session: { ...session!, silence: { silentMs: 300_000, stopInMs: null } },
      seq: 2,
    });
    expect(live).toHaveTextContent("No speech heard. The recording keeps going.");
  });

  it("asks for a snapshot on mount and draws nothing before it arrives", () => {
    const fake = fakeTransport();
    mountWindow(fake);
    expect(fake.transport.ready).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ignores a snapshot older than the one it shows", async () => {
    const fake = fakeTransport();
    mountWindow(fake);
    fake.push({ ...FIXTURES.recording, seq: 5 });
    await screen.findByText("Weekly sync with design");
    fake.push({ ...FIXTURES.idle, seq: 4 });
    expect(screen.getByText("Weekly sync with design")).toBeTruthy();
  });

  it("takes the first snapshot of a new sender, whose count starts over", async () => {
    const fake = fakeTransport();
    mountWindow(fake);
    fake.push({ ...FIXTURES.recording, seq: 40 });
    await screen.findByText("Weekly sync with design");
    fake.push({ ...FIXTURES.idle, source: "main-2", profileKey: "profile-2", seq: 1 });
    await screen.findByPlaceholderText("Write a quick note");
    expect(screen.queryByText("Weekly sync with design")).toBeNull();
  });

  it("forgets a profile when its sender goes away, and ignores the bye of an older one", async () => {
    const fake = fakeTransport();
    mountWindow(fake);
    fake.push({ ...FIXTURES.recording, seq: 1 });
    await screen.findByText("Weekly sync with design");
    fake.bye("main-0");
    expect(screen.getByText("Weekly sync with design")).toBeTruthy();
    fake.bye("main-1");
    expect(screen.queryByText("Weekly sync with design")).toBeNull();
  });

  it("does not carry a typed note into another workspace", async () => {
    const fake = fakeTransport();
    mountWindow(fake);
    fake.push({ ...FIXTURES.idle, seq: 1 });
    const input = await screen.findByPlaceholderText("Write a quick note");
    fireEvent.change(input, { target: { value: "buy milk" } });
    fake.push({ ...FIXTURES.idle, seq: 2 });
    expect(screen.getByDisplayValue("buy milk")).toBeTruthy();
    fake.push({ ...FIXTURES.idle, source: "main-2", profileKey: "profile-2", seq: 1 });
    expect(screen.queryByDisplayValue("buy milk")).toBeNull();
  });

  it("answers a sender that starts late, and says whether it is open", () => {
    const fake = fakeTransport();
    mountWindow(fake);
    vi.mocked(fake.transport.ready).mockClear();
    fake.hello();
    expect(fake.transport.ready).toHaveBeenLastCalledWith(false);
    fake.show(true);
    fake.hello();
    expect(fake.transport.ready).toHaveBeenLastCalledWith(true);
  });

  it("keeps the typed line until the main window confirms it, and clears it after", async () => {
    const fake = fakeTransport();
    mountWindow(fake);
    fake.push({ ...FIXTURES.recording, seq: 1 });
    const input = await screen.findByPlaceholderText("Add a line at 01:26");
    fireEvent.change(input, { target: { value: "call Ana" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]).toMatchObject({
      profileKey: "profile-1",
      sessionId: "s1",
      body: { type: "add-line", text: "call Ana", atMs: 86_000 },
    });
    expect((input as HTMLInputElement).value).toBe("call Ana");
    fake.reply({ requestId: fake.sent[0]!.requestId, ok: true });
    await waitFor(() => expect((input as HTMLInputElement).value).toBe(""));
  });

  it("keeps the typed draft when the session changes state under it", async () => {
    const fake = fakeTransport();
    mountWindow(fake);
    fake.push({ ...FIXTURES.recording, seq: 1 });
    const input = await screen.findByPlaceholderText("Add a line at 01:26");
    fireEvent.change(input, { target: { value: "call Ana" } });
    fake.push({ ...FIXTURES.paused, seq: 2 });
    await waitFor(() => expect(screen.queryByRole("button", { name: "Resume" })).toBeTruthy());
    const kept = screen.getByDisplayValue("call Ana") as HTMLInputElement;
    expect(kept).toBe(input);
  });

  it("keeps the typed text and says so when the intent is refused", async () => {
    const fake = fakeTransport();
    mountWindow(fake);
    fake.push({ ...FIXTURES.idle, seq: 1 });
    const input = await screen.findByPlaceholderText("Write a quick note");
    fireEvent.change(input, { target: { value: "buy milk" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fake.reply({ requestId: fake.sent[0]!.requestId, ok: false, reason: "failed" });
    await screen.findByRole("alert");
    expect((input as HTMLInputElement).value).toBe("buy milk");
  });

  it("treats a missing answer as a failure and keeps the text", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeTransport();
      mountWindow(fake);
      fake.push({ ...FIXTURES.idle, seq: 1 });
      const input = await screen.findByPlaceholderText("Write a quick note");
      fireEvent.change(input, { target: { value: "buy milk" } });
      fireEvent.keyDown(input, { key: "Enter" });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS + 10);
      });
      await screen.findByRole("alert");
      expect((input as HTMLInputElement).value).toBe("buy milk");

      // The first try may still land, so the retry of the same note is the same request.
      fireEvent.keyDown(input, { key: "Enter" });
      expect(fake.sent[1]!.requestId).toBe(fake.sent[0]!.requestId);
      fake.reply({ requestId: fake.sent[1]!.requestId, ok: true });
      await waitFor(() => expect((input as HTMLInputElement).value).toBe(""));

      // The same words written again later are another note.
      fireEvent.change(input, { target: { value: "buy milk" } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(fake.sent[2]!.requestId).not.toBe(fake.sent[0]!.requestId);
    } finally {
      vi.useRealTimers();
    }
  });

  it("says so when Stop is refused", async () => {
    const fake = fakeTransport();
    vi.mocked(fake.transport.stop).mockRejectedValue(new Error("no"));
    mountWindow(fake);
    fake.push({ ...FIXTURES.recording, seq: 1 });
    fireEvent.click(await screen.findByRole("button", { name: /^Stop/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("still on");
  });

  it("says so when Stop never answers, also after the panel was hidden meanwhile", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeTransport();
      let finish = (): void => {};
      vi.mocked(fake.transport.stop).mockReturnValue(
        new Promise<void>((resolve) => {
          finish = () => resolve();
        }),
      );
      mountWindow(fake);
      fake.push({ ...FIXTURES.recording, seq: 1 });
      fireEvent.click(await screen.findByRole("button", { name: /^Stop/ }));
      fake.show(false);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS + 10);
      });
      fake.show(true);
      expect(screen.getByRole("alert")).toHaveTextContent("still on");
      // The microphone answered at last, so the recording did stop.
      await act(async () => finish());
      expect(screen.queryByRole("alert")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the error of the last control when an older one answers late", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeTransport();
      let finishPause = (): void => {};
      vi.mocked(fake.transport.pause).mockReturnValue(
        new Promise<void>((resolve) => {
          finishPause = () => resolve();
        }),
      );
      vi.mocked(fake.transport.stop).mockRejectedValue(new Error("no"));
      mountWindow(fake);
      fake.push({ ...FIXTURES.recording, seq: 1 });
      fireEvent.click(await screen.findByRole("button", { name: /^Pause/ }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS + 10);
      });
      fireEvent.click(screen.getByRole("button", { name: /^Stop/ }));
      expect(await screen.findByRole("alert")).toHaveTextContent("still on");
      await act(async () => finishPause());
      expect(screen.getByRole("alert")).toHaveTextContent("still on");
    } finally {
      vi.useRealTimers();
    }
  });

  it("says that Stop got no answer also when another control worked meanwhile", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeTransport();
      vi.mocked(fake.transport.stop).mockReturnValue(new Promise<void>(() => {}));
      mountWindow(fake);
      fake.push({ ...FIXTURES.recording, seq: 1 });
      fireEvent.click(await screen.findByRole("button", { name: /^Stop/ }));
      fireEvent.click(screen.getByRole("button", { name: /^Pause/ }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS + 10);
      });
      expect(screen.getByRole("alert")).toHaveTextContent("still on");
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps the error of a failed note when an older control answers late", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeTransport();
      let finish = (): void => {};
      vi.mocked(fake.transport.pause).mockReturnValue(
        new Promise<void>((resolve) => {
          finish = () => resolve();
        }),
      );
      mountWindow(fake);
      fake.push({ ...FIXTURES.recording, seq: 1 });
      fireEvent.click(await screen.findByRole("button", { name: /^Pause/ }));
      const line = screen.getByRole("textbox");
      fireEvent.change(line, { target: { value: "A line" } });
      fireEvent.keyDown(line, { key: "Enter" });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS + 10);
      });
      expect(screen.getByRole("alert")).toHaveTextContent("still on");
      await act(async () => finish());
      expect(screen.getByRole("alert")).not.toHaveTextContent("still on");
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends a text once while its answer is awaited, and a rewritten one as another", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeTransport();
      mountWindow(fake);
      fake.push({ ...FIXTURES.idle, seq: 1 });
      const input = await screen.findByPlaceholderText("Write a quick note");
      fireEvent.change(input, { target: { value: "buy milk" } });
      fireEvent.keyDown(input, { key: "Enter" });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(fake.sent).toHaveLength(1);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS + 10);
      });
      fireEvent.change(input, { target: { value: "" } });
      fireEvent.change(input, { target: { value: "buy milk" } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(fake.sent[1]!.requestId).not.toBe(fake.sent[0]!.requestId);
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for a new recording on every press, also after one got no answer in time", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const fake = fakeTransport();
      mountWindow(fake);
      fake.push({ ...FIXTURES.idle, seq: 1 });
      const tile = await screen.findByRole("button", { name: /Record voice/ });
      fireEvent.click(tile);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(REPLY_TIMEOUT_MS + 10);
      });
      fireEvent.click(tile);
      expect(fake.sent).toHaveLength(2);
      expect(fake.sent[1]!.requestId).not.toBe(fake.sent[0]!.requestId);
    } finally {
      vi.useRealTimers();
    }
  });

  it("calls the Rust commands directly for pause, stop and mute", async () => {
    const fake = fakeTransport();
    mountWindow(fake);
    fake.push({ ...FIXTURES.recording, seq: 1 });
    fireEvent.click(await screen.findByRole("button", { name: "Pause" }));
    fireEvent.click(screen.getByRole("button", { name: /Stop/ }));
    fireEvent.click(
      screen.getByRole("button", { name: "Mute in this recording. The call still hears you" }),
    );
    expect(fake.transport.pause).toHaveBeenCalledOnce();
    expect(fake.transport.stop).toHaveBeenCalledOnce();
    expect(fake.transport.setMicMuted).toHaveBeenCalledWith(true);
    expect(fake.sent).toHaveLength(0);
  });

  it("hides on Escape and reports its height after a snapshot", async () => {
    // jsdom lays nothing out, so the height is given.
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 344, 311.4));
    try {
      const fake = fakeTransport();
      mountWindow(fake);
      fake.push({ ...FIXTURES.idle, seq: 1 });
      await screen.findByRole("dialog");
      await waitFor(() => expect(fake.transport.fit).toHaveBeenCalledWith(312));
      fireEvent.keyDown(window, { key: "Escape" });
      expect(fake.transport.hide).toHaveBeenCalledOnce();
    } finally {
      rect.mockRestore();
    }
  });

  it("reports its height while hidden, when no animation frame runs", () => {
    const frames = vi.spyOn(window, "requestAnimationFrame").mockReturnValue(0);
    const rect = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockReturnValue(new DOMRect(0, 0, 344, 311.4));
    try {
      const fake = fakeTransport();
      mountWindow(fake);
      fake.push({ ...FIXTURES.idle, seq: 1 });
      expect(fake.transport.fit).toHaveBeenCalledWith(312);
    } finally {
      rect.mockRestore();
      frames.mockRestore();
    }
  });

  it("shows the way out when no snapshot ever comes (signed out)", () => {
    vi.useFakeTimers();
    try {
      const fake = fakeTransport();
      mountWindow(fake);
      expect(screen.queryByRole("dialog")).toBeNull();
      act(() => void vi.advanceTimersByTime(NOT_READY_AFTER_MS + 10));
      expect(screen.getByText("Open Rumik to start recording.")).toBeTruthy();
      fireEvent.click(screen.getByRole("button", { name: "Show window" }));
      expect(fake.transport.action).toHaveBeenCalledWith("showWindow");
    } finally {
      vi.useRealTimers();
    }
  });

  it("follows the window's own colour scheme while it is open", () => {
    const listeners = new Set<() => void>();
    let dark = false;
    const query = {
      get matches() {
        return dark;
      },
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    };
    const spy = vi.spyOn(window, "matchMedia").mockReturnValue(query as unknown as MediaQueryList);
    try {
      mountWindow(fakeTransport());
      expect(document.documentElement.classList.contains("dark")).toBe(false);
      dark = true;
      act(() => listeners.forEach((fn) => fn()));
      expect(document.documentElement.classList.contains("dark")).toBe(true);
      dark = false;
      act(() => listeners.forEach((fn) => fn()));
      expect(document.documentElement.classList.contains("dark")).toBe(false);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("call audio subtitle", () => {
  const withPlatform = (platform: string, run: () => void) => {
    const spy = vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
    try {
      run();
    } finally {
      spy.mockRestore();
    }
  };

  it("names this Mac on macOS", () => {
    withPlatform("MacIntel", () => {
      renderView("recording");
      expect(screen.getByText("What this Mac plays")).toBeTruthy();
    });
  });

  it("names this computer elsewhere", () => {
    withPlatform("Win32", () => {
      renderView("recording");
      expect(screen.getByText("What this computer plays")).toBeTruthy();
    });
  });

  it("is translated", () => {
    withPlatform("MacIntel", () => {
      renderView("recording", "es");
      expect(screen.getByText("Lo que suena en este Mac")).toBeTruthy();
    });
    cleanup();
    withPlatform("Linux x86_64", () => {
      renderView("recording", "es");
      expect(screen.getByText("Lo que suena en este equipo")).toBeTruthy();
    });
  });
});
