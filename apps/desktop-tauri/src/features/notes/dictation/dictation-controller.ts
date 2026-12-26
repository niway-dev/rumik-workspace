import type {
  DictationLevels,
  DictationNotice,
  DictationPhase,
  DictationStateChanged,
  SessionMode,
  SttTranscriptPartial,
  SttTranscriptSegment,
} from "@/bindings";
import { newLogicalId } from "@rumik/domain/scope";
import type { RecordingBlockAttrs, RecordingKind, RecordingLine } from "@rumik/markdown";
import type { RecordingSessionTarget } from "@rumik/web-ui";
import {
  continuationTitle,
  continuedFromParagraph,
  continuedInParagraph,
  partOf,
} from "./continuation";
import { LevelStore } from "./level-store";
import { fitsHardLimit, planDictationAppend, splitDictationText } from "./rollover";
import { meetingPhrase } from "./speaker-label";

/** How long text may sit unflushed after dictation ended before its note is opened to take it. */
export const DEFAULT_STOP_GRACE_MS = 3000;
/** How long `stop()` waits for the Rust core to reach Idle before it reports done anyway. */
export const STOP_IDLE_TIMEOUT_MS = 25_000;
/** How soon a refused delivery is tried again (a note's editor loads after its screen opens). */
export const SINK_RETRY_MS = 200;
/** Tries before a refusing sink is left to the grace timer: about 5 s. */
export const SINK_RETRY_LIMIT = 25;

/** An interruption of a recording, on the clock its lines use. */
export type RecordingPause = RecordingBlockAttrs["pauses"][number];

/** What a note on screen offers the controller (the note editor behind the screen). */
export type DictationSink = {
  /** Appends one plain-text paragraph; false when the editor cannot take it right now. */
  appendParagraph(text: string): boolean;
  /**
   * Appends one paragraph of runs, each optionally inline code. A sink without it gets the runs
   * joined as plain text.
   */
  appendParagraphParts?(parts: readonly LineRun[]): boolean;
  /** The JSON body size of the note as the editor holds it now. */
  bodyBytes(): number;
  // A sink with these takes a session as a recording block; without them it gets paragraphs.
  // Each answers false when the editor cannot take the change right now.
  openRecording?(session: RecordingSessionTarget): boolean;
  appendRecordingLine?(line: RecordingLine, session: RecordingSessionTarget): boolean;
  updateRecording?(
    recordingId: string,
    patch: { durationMs?: number; appendPause?: RecordingPause },
  ): boolean;
};

/** One run of a line the member typed: `code` makes it inline code (the time chip). */
export type LineRun = { text: string; code?: boolean };

/** Which recording a new session writes into; all of it is optional. */
export type RecordingStart = {
  /** Continue this recording. Left out, the session makes a new one. */
  recordingId?: string;
  title?: string;
  /** What the recording already holds, so new lines are timed after it. */
  baseMs?: number;
  /**
   * Epoch ms the continued recording last stopped capturing, when the block can tell. With it, the
   * gap until this session listens is kept as a pause; without it, none is.
   */
  previousEndedAt?: number | null;
};

/** The generated commands and events, as the controller uses them. */
export type DictationApi = {
  start(noteId: string, profileKey: string): Promise<unknown>;
  /** Meeting mode: the microphone as `Me` and the system audio as `Them`. */
  startMeeting(noteId: string, profileKey: string): Promise<unknown>;
  stop(): Promise<unknown>;
  /** Drops capture handles and freezes the session while keeping the same recording. */
  pause(): Promise<unknown>;
  /** Reopens capture for a paused session on the same recording. */
  resume(): Promise<unknown>;
  /** Closes or reopens the microphone of a running meeting; the call audio keeps recording. */
  setMicMuted(muted: boolean): Promise<unknown>;
  /** The member is still there: clears the silence warning and restarts its countdown. */
  keepRecording(): Promise<unknown>;
  retarget(noteId: string): Promise<unknown>;
  status(): Promise<DictationStateChanged>;
  onStateChanged(listener: (state: DictationStateChanged) => void): () => void;
  onSegment(listener: (segment: SttTranscriptSegment) => void): () => void;
  /** The words being heard right now, before they are committed as a segment. Optional. */
  onPartial?(listener: (partial: SttTranscriptPartial) => void): () => void;
  onNotice(listener: (notice: DictationNotice) => void): () => void;
  /** How loud each source is, several times per second. Optional. */
  onLevels?(listener: (levels: DictationLevels) => void): () => void;
};

export type DictationTimers = {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
};

export type DictationControllerPorts = {
  api: DictationApi;
  /**
   * Creates the continuation note and returns its id. `paragraphs` are the plain-text paragraphs it
   * starts with (the `Continued from:` link); the dictated text follows through its own sink.
   */
  createContinuationNote(title: string, paragraphs: string[]): Promise<string>;
  openNote(noteId: string): void;
  profileKey(): string;
  /** The stored title of a note, used for the continuation title and the link paragraphs. */
  noteTitle(noteId: string): string;
  /** Whether the member is looking at the note now; the continuation opens only from there. */
  isViewing?(noteId: string): boolean;
  timers?: DictationTimers;
  stopGraceMs?: number;
  stopTimeoutMs?: number;
  /** Clock for meeting phrase timestamps (elapsed since `start`). Default `Date.now`. */
  now?: () => number;
};

export type DictationNoticeEntry = {
  id: number;
  /**
   * The Rust kinds (`backlog`, `decode`, `device`, `audio`, `gap`, `autoStopped`) plus
   * `nearLimit`, `rollover`, `muteFailed`, `keepFailed`, and `pauseFailed`, `resumeFailed` and
   * `stopFailed`, which the tray menu publishes too. The silence warning is state (`silence`),
   * never a notice.
   */
  kind: string;
  /** For a `rollover` notice, which step stopped: the UI words it in its language. */
  step?: { at: "full" } | { at: "start" | "move"; reason: string };
  message: string;
};

export type DictationSnapshot = {
  phase: DictationPhase;
  /** What the running session captures; `dictation` while none runs. */
  mode: SessionMode;
  /** The note the Rust core is dictating into. */
  noteId: string | null;
  savingAudio: boolean;
  error: string | null;
  notices: DictationNoticeEntry[];
  /** The note the text goes to now: it moves to a continuation note on rollover. */
  targetNoteId: string | null;
  /** Each rollover so far: `from` is the full note, `to` the note the text continued in. */
  links: ReadonlyArray<{ from: string; to: string }>;
  /** The recording the running session writes into; `null` without a session started here. */
  recordingId: string | null;
  recordingTitle: string | null;
  /** Epoch ms the running session started. */
  startedAt: number | null;
  /** What the recording held before the running session. */
  baseMs: number;
  /** Active recording time before the current listening stretch, excluding paused time. */
  elapsedMs: number;
  /** Epoch ms the current listening stretch began; `null` while starting, paused or draining. */
  resumedAt: number | null;
  /**
   * The words being heard right now, shown before they are committed as a line. `atMs` is where
   * the phrase began on the recording clock (what the recording held before, plus paused time
   * excluded), the time the finished line will carry; null when the core did not say.
   */
  partial: { speaker: "me" | "them"; text: string; atMs: number | null } | null;
  /** The member closed the microphone of this meeting; the call audio keeps recording. */
  micMuted: boolean;
  /** The microphone in use, by its system name. */
  device: string | null;
  /**
   * Prolonged silence is warned: `since` and `stopAt` are epoch ms on this machine's clock, taken
   * from the event's relative values when it arrived, so a screen counts down by itself. `stopAt`
   * is null with the automatic stop off.
   */
  silence: { since: number; stopAt: number | null } | null;
  /** Epoch ms a paused session stops and saves, or null when it never does. */
  pauseStopAt: number | null;
};

/** No recording: the part of the snapshot that describes one, at rest. */
export const NO_RECORDING = {
  recordingId: null,
  recordingTitle: null,
  startedAt: null,
  baseMs: 0,
  elapsedMs: 0,
  resumedAt: null,
  partial: null,
  micMuted: false,
  device: null,
  silence: null,
  pauseStopAt: null,
} satisfies Partial<DictationSnapshot>;

type Continuation = { noteId: string; title: string };

/** One thing waiting for its note: the block of a session, a spoken phrase or a plain line. */
type Pending =
  | { kind: "open"; session: RecordingSessionTarget }
  | { kind: "line"; runs: readonly LineRun[] }
  | {
      kind: "phrase";
      /** The paragraph written where a recording block cannot be. */
      text: string;
      recording?: { line: RecordingLine; session: RecordingSessionTarget };
    };

/** The session this controller started, until the Rust core is idle again. */
type Capture = {
  session: RecordingSessionTarget;
  baseMs: number;
  /** The Rust core reported the session, so a later `idle` is its end. */
  seen: boolean;
  /** It reached `listening`: it has a block and a duration. */
  listened: boolean;
  /** Epoch ms capture last stopped (a pause, the stop), or null while it runs. */
  stoppedAt: number | null;
  /** Where the pause that now stands began; it is a pause only if the session resumes. */
  pausedFrom: { at: number; offsetMs: number } | null;
  /** Epoch ms the recording last stopped capturing before this session, when it is known. */
  previousEndedAt: number | null;
};

const defaultTimers: DictationTimers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

const messageOf = (error: unknown): string =>
  error instanceof Error && error.message !== "" ? error.message : String(error);

/** A block waiting to be opened is not worth opening its note for; spoken text is. */
const hasText = (queue: readonly Pending[]) =>
  queue.some((item) => item.kind === "phrase" || item.kind === "line");

/**
 * Carries dictated text from the Rust core to the notes. It holds no React: a screen registers a
 * sink per note on screen and reads `getSnapshot()` through `useSyncExternalStore`.
 *
 * Text is never discarded. A segment goes to the target note's sink in arrival order; with no sink
 * it waits in memory (and opens the note once dictation has ended and the grace time passed); a
 * sink that refuses keeps it queued. When the note nears the body cap, the rest continues in a new
 * note and the Rust core is retargeted, with later segments queued behind that switch.
 */
export class DictationController {
  private snapshot: DictationSnapshot = {
    phase: "idle",
    mode: "dictation",
    noteId: null,
    savingAudio: false,
    error: null,
    notices: [],
    targetNoteId: null,
    links: [],
    ...NO_RECORDING,
  };
  private readonly listeners = new Set<() => void>();
  private readonly sinks = new Map<string, DictationSink>();
  /** What no sink has taken yet, per note, in arrival order. */
  private readonly buffers = new Map<string, Pending[]>();
  /** Recording durations a closed note could not take yet. */
  private readonly pendingDurations = new Map<string, Map<string, number>>();
  /** Pauses a closed note could not take yet. */
  private readonly pendingPauses = new Map<
    string,
    Array<{ recordingId: string; pause: RecordingPause }>
  >();
  /** When each recording of this run last stopped capturing. */
  private readonly endedAt = new Map<string, number>();
  /** How loud each source is; apart from the snapshot, so a reading renders only the bars. */
  readonly levels = new LevelStore();
  private capture: Capture | null = null;
  /** A start command is running: a second press must not replace its recording. */
  private opening = false;
  /** A `Continued in:` line a closed note could not take yet. */
  private readonly pendingLinks = new Map<string, string>();
  /** A continuation note created whose retarget failed: reused, never created twice. */
  private readonly continuations = new Map<string, Continuation>();
  private readonly queued = new Set<string>();
  /** Delivery retries after a sink refused: tries so far, and the timer of the next one. */
  private readonly retries = new Map<string, number>();
  private readonly retryTimers = new Map<string, unknown>();
  private readonly warned = new Set<string>();
  private readonly idleWaiters = new Set<() => void>();
  private readonly unsubscribes: Array<() => void>;
  private readonly timers: DictationTimers;
  private readonly stopGraceMs: number;
  private readonly stopTimeoutMs: number;
  private readonly now: () => number;
  private session: string | null = null;
  private target: string | null = null;
  private chain: Promise<void> = Promise.resolve();
  private graceTimer: unknown = null;
  private nextNoticeId = 1;
  private disposed = false;

  constructor(private readonly ports: DictationControllerPorts) {
    this.timers = ports.timers ?? defaultTimers;
    this.stopGraceMs = ports.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
    this.stopTimeoutMs = ports.stopTimeoutMs ?? STOP_IDLE_TIMEOUT_MS;
    this.now = ports.now ?? Date.now;
    this.unsubscribes = [
      ports.api.onStateChanged((state) => this.onState(state)),
      ports.api.onSegment((segment) => this.onSegment(segment)),
      ports.api.onNotice((notice) => this.onNotice(notice)),
      ...(ports.api.onPartial === undefined
        ? []
        : [ports.api.onPartial((partial) => this.onPartial(partial))]),
      ...(ports.api.onLevels === undefined
        ? []
        : [ports.api.onLevels((levels) => this.onLevels(levels))]),
    ];
  }

  // --- observable snapshot (useSyncExternalStore) ---

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): DictationSnapshot => this.snapshot;

  private update(patch: Partial<DictationSnapshot>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    for (const listener of this.listeners) listener();
  }

  dismissNotice(id: number): void {
    this.update({ notices: this.snapshot.notices.filter((entry) => entry.id !== id) });
  }

  /** Shows a notice that did not come from the Rust core (for example "dictation is off"). */
  notify(kind: string, message: string): void {
    this.addNotice(kind, message);
  }

  /** Clears the last start or device error once the member has seen it. */
  dismissError(): void {
    if (this.snapshot.error !== null) this.update({ error: null });
  }

  /** The notes that still hold dictated text no screen has taken. */
  bufferedNoteIds(): string[] {
    return [...this.buffers].filter(([, queue]) => hasText(queue)).map(([noteId]) => noteId);
  }

  private addNotice(kind: string, message: string, step?: DictationNoticeEntry["step"]): void {
    const last = this.snapshot.notices.at(-1);
    if (last !== undefined && last.kind === kind && last.message === message) return;
    this.update({
      notices: [...this.snapshot.notices, { id: this.nextNoticeId++, kind, message, step }].slice(
        -20,
      ),
    });
  }

  // --- commands ---

  /** Reads the Rust core's state once, for a screen that mounts while a session already runs. */
  async sync(): Promise<void> {
    try {
      this.onState(await this.ports.api.status());
    } catch {
      // An unreadable status is not a dictation failure: the snapshot stays idle and no state is
      // claimed. The next state event corrects it.
    }
  }

  async start(
    noteId: string,
    mode: SessionMode = "dictation",
    recording: RecordingStart = {},
  ): Promise<void> {
    if (this.disposed || this.opening || !this.isStartable()) return;
    this.opening = true;
    this.target = noteId;
    // The next state event names the new session; until then no old id may reject its segments.
    this.session = null;
    const startedAt = this.now();
    const kind: RecordingKind = mode === "meeting" ? "meeting" : "voice";
    const session: RecordingSessionTarget = {
      recordingId: recording.recordingId ?? newLogicalId(),
      kind,
      title: recording.title ?? "",
      startedAt,
    };
    const baseMs = recording.baseMs ?? 0;
    this.capture = {
      session,
      baseMs,
      seen: false,
      listened: false,
      stoppedAt: null,
      pausedFrom: null,
      previousEndedAt:
        recording.recordingId === undefined || baseMs <= 0
          ? null
          : (this.endedAt.get(recording.recordingId) ?? recording.previousEndedAt ?? null),
    };
    this.update({
      error: null,
      noteId,
      targetNoteId: noteId,
      mode,
      recordingId: session.recordingId,
      recordingTitle: session.title,
      startedAt,
      baseMs,
      elapsedMs: 0,
      resumedAt: null,
      partial: null,
    });
    try {
      const profileKey = this.ports.profileKey();
      await (mode === "meeting"
        ? this.ports.api.startMeeting(noteId, profileKey)
        : this.ports.api.start(noteId, profileKey));
    } catch (error) {
      this.capture = null;
      this.update({
        error: messageOf(error),
        phase: "idle",
        noteId: null,
        mode: "dictation",
        ...NO_RECORDING,
      });
    } finally {
      this.opening = false;
    }
  }

  /** Drops capture and freezes the clock while keeping the same recording session. */
  async pause(): Promise<void> {
    if (this.disposed) return;
    try {
      await this.ports.api.pause();
    } catch (error) {
      // A refused pause is a transient, dismissible notice: the session itself is still healthy.
      this.addNotice("pauseFailed", messageOf(error));
    }
  }

  /** Reopens capture for the paused session on the same recording. */
  async resume(): Promise<void> {
    if (this.disposed) return;
    try {
      await this.ports.api.resume();
    } catch (error) {
      // A refused resume is a dismissible notice; a resume that dies publishes a real Error state.
      this.addNotice("resumeFailed", messageOf(error));
    }
  }

  /** Closes or reopens the microphone of a running meeting; a refusal is a dismissible notice. */
  async setMicMuted(muted: boolean): Promise<void> {
    if (this.disposed || this.snapshot.mode !== "meeting") return;
    try {
      await this.ports.api.setMicMuted(muted);
    } catch (error) {
      this.addNotice("muteFailed", messageOf(error));
    }
  }

  /**
   * The member renamed the block of `recordingId`: the title shown outside the note (the title bar
   * segment) follows it. Another recording's rename, or none running, changes nothing.
   */
  renameRecording(recordingId: string, title: string): void {
    if (this.disposed || this.snapshot.recordingId !== recordingId) return;
    if (this.snapshot.recordingTitle === title) return;
    this.update({ recordingTitle: title });
  }

  /** Tells the session the member is still there; a refusal is a dismissible notice. */
  async keepRecording(): Promise<void> {
    if (this.disposed) return;
    try {
      await this.ports.api.keepRecording();
    } catch (error) {
      this.addNotice("keepFailed", messageOf(error));
    }
  }

  /** Ends capture and resolves once the last phrases are delivered (or after the timeout). */
  async stop(): Promise<void> {
    if (this.disposed || this.isIdle()) return;
    try {
      await this.ports.api.stop();
    } catch (error) {
      this.update({ error: messageOf(error) });
      return;
    }
    await this.waitForIdle();
    await this.chain;
  }

  /** Idle (or a failed session) starts on `noteId`, listening stops, paused resumes. */
  async toggle(noteId?: string): Promise<void> {
    const { phase } = this.snapshot;
    if (phase === "listening") return this.stop();
    if (phase === "paused") return this.resume();
    if (this.isStartable() && noteId !== undefined) return this.start(noteId);
  }

  private isIdle = (): boolean => this.snapshot.phase === "idle";
  private isStartable = (): boolean =>
    this.snapshot.phase === "idle" || this.snapshot.phase === "error";

  private waitForIdle(): Promise<void> {
    if (this.isStartable()) return Promise.resolve();
    return new Promise((resolve) => {
      let timer: unknown = null;
      const done = () => {
        this.idleWaiters.delete(done);
        if (timer !== null) this.timers.clearTimeout(timer);
        resolve();
      };
      this.idleWaiters.add(done);
      timer = this.timers.setTimeout(done, this.stopTimeoutMs);
    });
  }

  // --- sinks ---

  registerSink(noteId: string, sink: DictationSink): () => void {
    this.sinks.set(noteId, sink);
    this.retries.delete(noteId);
    const link = this.pendingLinks.get(noteId);
    if (link !== undefined && sink.appendParagraph(link)) this.pendingLinks.delete(noteId);
    this.schedule(noteId);
    return () => {
      if (this.sinks.get(noteId) === sink) this.sinks.delete(noteId);
    };
  }

  // --- events from the Rust core ---

  /** Active recording time so far, excluding paused time: the frozen offset plus the live stretch. */
  private activeElapsedMs(): number {
    const { elapsedMs, resumedAt, phase } = this.snapshot;
    return (
      elapsedMs +
      (phase === "listening" && resumedAt !== null ? Math.max(0, this.now() - resumedAt) : 0)
    );
  }

  private onState(state: DictationStateChanged): void {
    if (this.disposed) return;
    if (state.sessionId !== "" && state.sessionId !== this.session) {
      this.session = state.sessionId;
      this.target = state.noteId ?? this.target;
    }
    const now = this.now();
    const previous = this.snapshot;
    const previousLive =
      previous.elapsedMs +
      (previous.resumedAt !== null ? Math.max(0, now - previous.resumedAt) : 0);
    const reported =
      typeof state.elapsedMs === "number" && Number.isFinite(state.elapsedMs)
        ? state.elapsedMs
        : null;
    const ended = state.phase === "idle" || state.phase === "error";
    const clearsPartial = ended || state.phase === "paused";
    // Elapsed active time excludes paused stretches: `Paused`/`Draining` reports a frozen offset,
    // a resumed `Listening` reports the offset to continue from, and `idle` ends the stretch.
    let elapsedMs: number;
    let resumedAt: number | null = null;
    if (state.phase === "listening") {
      elapsedMs = reported ?? (previous.phase === "listening" ? previousLive : 0);
      resumedAt = now;
    } else if (state.phase === "starting") {
      elapsedMs = reported ?? 0;
    } else if (state.phase === "paused" || state.phase === "draining") {
      elapsedMs = reported ?? previousLive;
    } else if (state.phase === "error") {
      // An Error event can carry the backend's measured active time; Idle always reports 0.
      elapsedMs = reported ?? previousLive;
    } else {
      elapsedMs = previousLive;
    }
    this.update({
      phase: state.phase,
      mode: state.mode,
      noteId: state.noteId,
      savingAudio: state.savingAudio,
      error: state.error ?? (state.phase === "starting" ? null : this.snapshot.error),
      targetNoteId: this.target,
      elapsedMs: ended ? 0 : elapsedMs,
      resumedAt: ended ? null : resumedAt,
      ...(clearsPartial ? { partial: null } : {}),
      micMuted: !ended && state.micMuted === true,
      device: ended ? null : (state.device ?? null),
      silence:
        ended || state.phase === "paused" || !state.silence
          ? null
          : {
              since: now - state.silence.silentMs,
              stopAt: state.silence.stopInMs === null ? null : now + state.silence.stopInMs,
            },
      pauseStopAt:
        state.phase === "paused" && typeof state.pauseStopInMs === "number"
          ? now + state.pauseStopInMs
          : null,
    });
    // Sources are closed outside a listening stretch: their bars read `null`.
    if (state.phase !== "listening") this.levels.reset();
    this.trackPause(previous.phase, state.phase, now);
    this.followCapture(state.phase, ended, elapsedMs);
    if (ended) {
      for (const wake of this.idleWaiters) wake();
      this.armGrace();
    }
  }

  /**
   * A pause that ends in a resume is kept on the block, timed on the clock its lines use. One that
   * ends in Stop is not: the session just ended.
   */
  private trackPause(from: DictationPhase, to: DictationPhase, now: number): void {
    const capture = this.capture;
    if (capture === null || !capture.listened) return;
    if (to === "listening") {
      const pausedFrom = capture.pausedFrom;
      capture.pausedFrom = null;
      capture.stoppedAt = null;
      if (from === "paused" && pausedFrom !== null) {
        this.addPause(capture, pausedFrom.offsetMs, now - pausedFrom.at);
      }
      return;
    }
    if (from === "listening") capture.stoppedAt = now;
    if (to === "paused" && from !== "paused") {
      capture.pausedFrom = {
        at: now,
        offsetMs: capture.baseMs + this.snapshot.elapsedMs,
      };
    } else if (to !== "paused") {
      capture.pausedFrom = null;
    }
  }

  private addPause(capture: Capture, offsetMs: number, durationMs: number): void {
    const noteId = this.target;
    if (noteId === null) return;
    const queue = this.pendingPauses.get(noteId) ?? [];
    queue.push({
      recordingId: capture.session.recordingId,
      pause: {
        offsetMs: Math.floor(Math.max(0, offsetMs) / 1000) * 1000,
        durationMs: Math.round(Math.max(0, durationMs)),
      },
    });
    this.pendingPauses.set(noteId, queue);
    this.schedule(noteId);
  }

  /** Opens the block once the session listens, and records its length once it ends. */
  private followCapture(phase: DictationPhase, ended: boolean, endedElapsedMs: number): void {
    const capture = this.capture;
    if (capture === null) return;
    const noteId = this.target;
    if (!ended) {
      capture.seen = true;
      if (phase !== "listening" || capture.listened || noteId === null) return;
      capture.listened = true;
      this.enqueue(noteId, [{ kind: "open", session: capture.session }]);
      // Continuing a recording: the time since it last stopped is a pause of the block.
      if (capture.previousEndedAt !== null) {
        this.addPause(capture, capture.baseMs, this.now() - capture.previousEndedAt);
      }
      return;
    }
    // An `idle` told before the session was ever reported is the previous state, not its end.
    if (!capture.seen && phase !== "error") return;
    this.capture = null;
    this.update(NO_RECORDING);
    this.levels.reset();
    if (capture.listened) {
      this.endedAt.set(capture.session.recordingId, capture.stoppedAt ?? this.now());
    }
    if (!capture.listened || noteId === null) return;
    const durations = this.pendingDurations.get(noteId) ?? new Map<string, number>();
    durations.set(capture.session.recordingId, capture.baseMs + Math.max(0, endedElapsedMs));
    this.pendingDurations.set(noteId, durations);
    this.schedule(noteId);
  }

  /**
   * Adds a line the member typed to `noteId`, after what is already there. It goes through the
   * same queue as dictated text, so it lands whether or not the note's editor is mounted now.
   */
  appendUserLine(noteId: string, runs: readonly LineRun[]): void {
    if (this.disposed) return;
    this.enqueue(noteId, [{ kind: "line", runs }]);
  }

  private enqueue(noteId: string, items: Pending[]): void {
    const queue = this.buffers.get(noteId) ?? [];
    queue.push(...items);
    this.buffers.set(noteId, queue);
    this.schedule(noteId);
  }

  private onNotice(notice: DictationNotice): void {
    if (this.disposed) return;
    // No id: the tray refused a control after the session had ended.
    if (notice.sessionId !== "" && this.isStale(notice.sessionId)) return;
    // The silence warning is state (`silence`), drawn on the card and the title bar.
    if (notice.kind === "silenceWarning" || notice.kind === "silenceCleared") return;
    this.addNotice(notice.kind, notice.message);
  }

  private onSegment(segment: SttTranscriptSegment): void {
    if (this.disposed || this.isStale(segment.sessionId)) return;
    if (this.session === null) this.session = segment.sessionId;
    // The words just heard are now a line: nothing is left to preview.
    if (this.snapshot.partial !== null) this.update({ partial: null });
    const noteId = this.target ?? segment.noteId;
    this.target = noteId;
    // The phrase began where the core says; its own clock is only the fallback, and it reads the
    // moment the phrase landed, after it was spoken and decoded.
    const elapsedMs = finiteOrNull(segment.startMs) ?? this.activeElapsedMs();
    const capture = this.capture;
    const items = splitDictationText(segment.text).map((piece, index): Pending => {
      const text = index === 0 ? meetingPhrase(piece, segment.speaker, elapsedMs) : piece;
      if (capture === null) return { kind: "phrase", text };
      const line: RecordingLine = {
        speaker: segment.speaker ?? "me",
        text: piece,
        offsetMs: Math.floor((capture.baseMs + elapsedMs) / 1000) * 1000,
      };
      return { kind: "phrase", text, recording: { line, session: capture.session } };
    });
    if (items.length > 0) this.enqueue(noteId, items);
  }

  private onLevels(levels: DictationLevels): void {
    if (this.disposed || this.isStale(levels.sessionId)) return;
    if (this.snapshot.phase !== "listening") return;
    this.levels.set({ me: levels.me, them: levels.them });
  }

  /** A session id that is not the current one belongs to a session that was replaced. */
  private isStale(sessionId: string): boolean {
    return this.session !== null && sessionId !== this.session;
  }

  /**
   * What is being heard right now, shown on the recording block while the words are still being
   * recognized. Only while the session listens or drains; empty text clears the preview.
   */
  private onPartial(partial: SttTranscriptPartial): void {
    if (this.disposed || this.isStale(partial.sessionId)) return;
    if (this.session === null) this.session = partial.sessionId;
    const { phase } = this.snapshot;
    if (phase !== "listening" && phase !== "draining") return;
    const text = partial.text.trim();
    const startMs = finiteOrNull(partial.startMs);
    this.update({
      partial:
        text === ""
          ? null
          : {
              speaker: partial.speaker === "them" ? "them" : "me",
              text,
              atMs: startMs === null ? null : this.snapshot.baseMs + Math.max(0, startMs),
            },
    });
  }

  // --- delivery ---

  private schedule(noteId: string): void {
    // One waiting pump per note is enough: it reads the buffer when it runs.
    if (this.disposed || this.queued.has(noteId)) return;
    this.queued.add(noteId);
    this.chain = this.chain
      .then(() => {
        this.queued.delete(noteId);
        return this.pump(noteId);
      })
      .catch((error: unknown) => this.addNotice("rollover", messageOf(error)))
      .then(() => {
        // Text parked after the session ended (a rollover from a closed note) still needs its note.
        if (this.isStartable()) this.armGrace();
      });
  }

  /** Delivers what waits for `noteId` in order, rolling over to a continuation when it fills. */
  private async pump(start: string): Promise<void> {
    let noteId = start;
    let rolledOver = false;
    for (;;) {
      const queue = this.buffers.get(noteId);
      const sink = this.sinks.get(noteId);
      if (this.disposed || sink === undefined) return;
      if (queue === undefined || queue.length === 0) {
        this.deliverDurations(noteId, sink);
        return;
      }
      const item = queue[0]!;
      if (item.kind === "open") {
        if (sink.openRecording !== undefined && !sink.openRecording(item.session)) {
          this.retryLater(noteId);
          return;
        }
      } else if (item.kind === "line") {
        const taken =
          sink.appendParagraphParts !== undefined
            ? sink.appendParagraphParts(item.runs)
            : sink.appendParagraph(item.runs.map((run) => run.text).join(""));
        if (!taken) {
          this.retryLater(noteId);
          return;
        }
      } else {
        const { text, recording } = item;
        const plan = planDictationAppend({ bodyBytes: sink.bodyBytes(), text });
        if (plan.warn && !this.warned.has(noteId)) {
          this.warned.add(noteId);
          this.addNotice(
            "nearLimit",
            "This note is nearly full; dictation will continue in a new note.",
          );
        }
        let append = plan.action === "append";
        if (!append) {
          if (rolledOver) {
            this.addNotice(
              "rollover",
              "The continuation note is already full; the text stays queued.",
              { at: "full" },
            );
            return;
          }
          const next = await this.rollover(noteId, sink);
          if (next !== null) {
            noteId = next;
            rolledOver = true;
            continue;
          }
          // The switch failed: the old note takes the text while it still fits under the hard cap.
          append = fitsHardLimit(sink.bodyBytes(), text);
        }
        if (!append) return;
        const taken =
          recording !== undefined && sink.appendRecordingLine !== undefined
            ? sink.appendRecordingLine(recording.line, recording.session)
            : sink.appendParagraph(text);
        if (!taken) {
          // The editor is not ready yet (a note opened with buffered text): try again shortly,
          // so the text shows without waiting for the next phrase.
          this.retryLater(noteId);
          return;
        }
      }
      this.retries.delete(noteId);
      rolledOver = false;
      queue.shift();
      if (queue.length === 0) this.buffers.delete(noteId);
    }
  }

  private deliverDurations(noteId: string, sink: DictationSink): void {
    this.deliverPauses(noteId, sink);
    const durations = this.pendingDurations.get(noteId);
    if (durations === undefined) return;
    if (sink.updateRecording !== undefined) {
      for (const [recordingId, durationMs] of durations) {
        if (!sink.updateRecording(recordingId, { durationMs })) {
          this.retryLater(noteId);
          return;
        }
        durations.delete(recordingId);
      }
    }
    this.pendingDurations.delete(noteId);
  }

  private deliverPauses(noteId: string, sink: DictationSink): void {
    const pauses = this.pendingPauses.get(noteId);
    if (pauses === undefined) return;
    if (sink.updateRecording !== undefined) {
      while (pauses.length > 0) {
        const { recordingId, pause } = pauses[0]!;
        if (!sink.updateRecording(recordingId, { appendPause: pause })) {
          this.retryLater(noteId);
          return;
        }
        pauses.shift();
      }
    }
    this.pendingPauses.delete(noteId);
  }

  private retryLater(noteId: string): void {
    if (this.disposed || this.retryTimers.has(noteId)) return;
    const tries = this.retries.get(noteId) ?? 0;
    if (tries >= SINK_RETRY_LIMIT) return;
    this.retries.set(noteId, tries + 1);
    this.retryTimers.set(
      noteId,
      this.timers.setTimeout(() => {
        this.retryTimers.delete(noteId);
        this.schedule(noteId);
      }, SINK_RETRY_MS),
    );
  }

  /** Moves the dictation to a continuation note; returns its id, or null with the text kept. */
  private async rollover(noteId: string, sink: DictationSink): Promise<string | null> {
    let next = this.continuations.get(noteId);
    if (next === undefined) {
      const oldTitle = this.ports.noteTitle(noteId);
      const title = continuationTitle(oldTitle, partOf(oldTitle) + 1);
      try {
        const created = await this.ports.createContinuationNote(title, [
          continuedFromParagraph(oldTitle),
        ]);
        next = { noteId: created, title };
        this.continuations.set(noteId, next);
      } catch (error) {
        const reason = messageOf(error);
        this.addNotice("rollover", `Could not start the next note: ${reason}`, {
          at: "start",
          reason,
        });
        return null;
      }
    }
    const live = noteId === this.target && !this.isStartable();
    if (live) {
      try {
        await this.ports.api.retarget(next.noteId);
      } catch (error) {
        const reason = messageOf(error);
        this.addNotice("rollover", `Could not move dictation to the next note: ${reason}`, {
          at: "move",
          reason,
        });
        return null;
      }
      this.target = next.noteId;
      this.update({ targetNoteId: next.noteId });
    }
    this.continuations.delete(noteId);
    this.update({ links: [...this.snapshot.links, { from: noteId, to: next.noteId }] });
    const moved = this.buffers.get(noteId) ?? [];
    this.buffers.delete(noteId);
    this.buffers.set(next.noteId, [...moved, ...(this.buffers.get(next.noteId) ?? [])]);
    const link = continuedInParagraph(next.title);
    if (!sink.appendParagraph(link)) this.pendingLinks.set(noteId, link);
    if ((this.ports.isViewing ?? (() => true))(noteId)) this.ports.openNote(next.noteId);
    return next.noteId;
  }

  // --- grace: text that no screen took ---

  private armGrace(): void {
    if (this.graceTimer !== null || ![...this.buffers.values()].some(hasText)) return;
    this.graceTimer = this.timers.setTimeout(() => {
      this.graceTimer = null;
      if (this.disposed) return;
      for (const [noteId, queue] of this.buffers) {
        if (!hasText(queue)) continue;
        if (this.sinks.has(noteId)) this.schedule(noteId);
        else this.ports.openNote(noteId);
      }
    }, this.stopGraceMs);
  }

  /** Resolves when everything queued so far has been delivered or parked (for hosts and tests). */
  settled(): Promise<void> {
    return this.chain;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const unsubscribe of this.unsubscribes) unsubscribe();
    this.unsubscribes.length = 0;
    if (this.graceTimer !== null) this.timers.clearTimeout(this.graceTimer);
    this.graceTimer = null;
    for (const timer of this.retryTimers.values()) this.timers.clearTimeout(timer);
    this.retryTimers.clear();
    for (const wake of this.idleWaiters) wake();
    this.listeners.clear();
  }
}

function finiteOrNull(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
