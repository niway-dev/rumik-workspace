import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { RecordingLevelStore } from "@rumik/web-ui";
import type { DictationHostApi } from "./dictation-api";
import {
  DictationController,
  NO_RECORDING,
  type DictationSink,
  type DictationSnapshot,
  type DictationTimers,
  type LineRun,
  type RecordingStart,
} from "./dictation-controller";
import { LevelStore } from "./level-store";

/** How long a sign-out or a server switch waits for the last phrases before it cancels. */
export const TEARDOWN_STOP_MS = 8_000;

const IDLE: DictationSnapshot = {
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

/**
 * What a screen can do with dictation, plus the way to read its live state. The value never changes
 * while a session runs, so holding it costs no render per partial transcript.
 */
export type DictationActions = {
  /** The state right now, for a handler: reading it subscribes to nothing. */
  getSnapshot(): DictationSnapshot;
  subscribe(listener: () => void): () => void;
  /** Starts dictating into the note, or stops when it is already listening. */
  toggleInNote(noteId: string): Promise<void>;
  /**
   * Starts a voice or meeting recording (microphone as `Me`, system audio as `Them`) into a block
   * of the note. The Rust core still refuses one the member did not turn on.
   */
  recordInNote(
    noteId: string,
    kind: "voice" | "meeting",
    recording?: RecordingStart,
  ): Promise<void>;
  /** Whether meeting mode is on and this machine can capture system audio; reads state only. */
  meetingAvailability(): Promise<MeetingAvailability>;
  /** Ends capture and resolves once the last phrases are delivered (or after the timeout). */
  stop(): Promise<void>;
  /** Drops capture and freezes the clock while continuing the same recording later. */
  pause(): Promise<void>;
  /** Reopens capture for a paused recording. */
  resume(): Promise<void>;
  /** Adds a line the member typed after what the note holds; it lands even before its editor mounts. */
  appendUserLine(noteId: string, runs: readonly LineRun[]): void;
  /** Closes or reopens the microphone of the meeting that runs; the call audio keeps recording. */
  setMicMuted(muted: boolean): Promise<void>;
  /** The member renamed the block that records: the title bar segment shows the new title. */
  renameRecording(recordingId: string, title: string): void;
  /** The member is still there: dismisses the silence warning and restarts its countdown. */
  keepRecording(): Promise<void>;
  /** How loud each source is now; a store of its own, so a reading never renders the snapshot. */
  readonly levels: RecordingLevelStore;
  /** A screen shows a note: its editor takes the dictated text while registered. */
  registerSink(noteId: string, sink: DictationSink): () => void;
  dismissNotice(id: number): void;
  dismissError(): void;
  /** Shows a notice of the host's own (for example "dictation is off"). */
  notify(kind: string, message: string): void;
  /** The member's `enabled` setting; reading it never touches the microphone. */
  isEnabled(): Promise<boolean>;
};

/** The actions with the whole live state: only for what draws live dictation. */
export type Dictation = DictationActions & { snapshot: DictationSnapshot };

/** What the meeting button needs to know before it offers a meeting. */
export type MeetingAvailability = {
  /** The member turned meeting mode on (which needs the participant consent). */
  enabled: boolean;
  /** This machine can capture system audio. */
  supported: boolean;
  /** Why it cannot, as a sentence for the member. */
  reason: string | null;
};

const UNAVAILABLE: MeetingAvailability = { enabled: false, supported: false, reason: null };

const NO_LEVEL_STORE = new LevelStore();

const noop = () => {};
const subscribeNothing = () => noop;
const getIdle = () => IDLE;
const INERT: DictationActions = {
  getSnapshot: getIdle,
  subscribe: subscribeNothing,
  toggleInNote: async () => {},
  recordInNote: async () => {},
  meetingAvailability: async () => UNAVAILABLE,
  stop: async () => {},
  pause: async () => {},
  resume: async () => {},
  appendUserLine: noop,
  setMicMuted: async () => {},
  renameRecording: noop,
  keepRecording: async () => {},
  levels: NO_LEVEL_STORE,
  registerSink: () => noop,
  dismissNotice: noop,
  dismissError: noop,
  notify: noop,
  isEnabled: async () => false,
};

const DictationContext = createContext<DictationActions>(INERT);

/** Dictation outside a provider (a screen rendered alone) is idle and does nothing. */
export const useDictationActions = (): DictationActions => useContext(DictationContext);

/**
 * One value of the live state: the caller re-renders only when it changes. `select` must return a
 * primitive or a part of the snapshot, never an object it builds.
 */
export function useDictationSelector<T>(select: (snapshot: DictationSnapshot) => T): T {
  const { subscribe, getSnapshot } = useDictationActions();
  return useSyncExternalStore(subscribe, () => select(getSnapshot()));
}

const wholeSnapshot = (snapshot: DictationSnapshot) => snapshot;

/** The actions and every change of the live state (each partial transcript included). */
export function useDictation(): Dictation {
  const actions = useDictationActions();
  const snapshot = useDictationSelector(wholeSnapshot);
  return useMemo(() => ({ ...actions, snapshot }), [actions, snapshot]);
}

export type DictationProviderProps = {
  api: DictationHostApi;
  /** The open replica's key; null while no replica is open (a start then fails with a message). */
  profileKey(): string | null;
  createContinuationNote(title: string, paragraphs: string[]): Promise<string>;
  openNote(noteId: string): void;
  noteTitle(noteId: string): string;
  isViewing(noteId: string): boolean;
  children: ReactNode;
  timers?: DictationTimers;
  stopGraceMs?: number;
  stopTimeoutMs?: number;
  teardownMs?: number;
};

/**
 * Owns the one `DictationController` of the signed-in shell. Nothing here records: the controller
 * starts only when a member presses the toggle, and the Rust core refuses unless dictation is on.
 *
 * Leaving the shell (sign-out, a server switch) never drops dictated text: it stops capture for a
 * bounded time, cancels a session that did not end, opens the notes that still hold unflushed text
 * and only then disposes the controller.
 */
export function DictationProvider({
  api,
  profileKey,
  createContinuationNote,
  openNote,
  noteTitle,
  isViewing,
  children,
  timers,
  stopGraceMs,
  stopTimeoutMs,
  teardownMs = TEARDOWN_STOP_MS,
}: DictationProviderProps) {
  const [controller, setController] = useState<DictationController | null>(null);
  // The ports read the latest props: the controller is built once per mount.
  const ports = useRef({ profileKey, createContinuationNote, openNote, noteTitle, isViewing });
  ports.current = { profileKey, createContinuationNote, openNote, noteTitle, isViewing };

  useEffect(() => {
    const created = new DictationController({
      api,
      createContinuationNote: (title, paragraphs) =>
        ports.current.createContinuationNote(title, paragraphs),
      openNote: (noteId) => ports.current.openNote(noteId),
      profileKey: () => {
        const key = ports.current.profileKey();
        if (key === null) throw new Error("The workspace is not open yet.");
        return key;
      },
      noteTitle: (noteId) => ports.current.noteTitle(noteId),
      isViewing: (noteId) => ports.current.isViewing(noteId),
      ...(timers === undefined ? {} : { timers }),
      ...(stopGraceMs === undefined ? {} : { stopGraceMs }),
      ...(stopTimeoutMs === undefined ? {} : { stopTimeoutMs }),
    });
    setController(created);
    // A session that already runs (the webview reloaded) is shown; this never starts one.
    void created.sync();
    return () => {
      void leave(created, api, teardownMs, (noteId) => ports.current.openNote(noteId));
    };
    // The controller lives as long as the shell: its ports are read through `ports`.
  }, [api, timers, stopGraceMs, stopTimeoutMs, teardownMs]);

  const registerSink = useCallback(
    (noteId: string, sink: DictationSink) => controller?.registerSink(noteId, sink) ?? noop,
    [controller],
  );
  // No snapshot in here: a consumer subscribes to the controller itself, so a partial transcript
  // never re-renders what only acts on dictation.
  const value = useMemo<DictationActions>(
    () => ({
      getSnapshot: controller?.getSnapshot ?? getIdle,
      subscribe: controller?.subscribe ?? subscribeNothing,
      toggleInNote: async (noteId) => controller?.toggle(noteId),
      recordInNote: async (noteId, kind, recording) =>
        controller?.start(noteId, kind === "meeting" ? "meeting" : "dictation", recording),
      meetingAvailability: async () => {
        try {
          return await api.meetingAvailability();
        } catch {
          // Unknown means unavailable: nothing may start from a setting that could not be read.
          return UNAVAILABLE;
        }
      },
      stop: async () => controller?.stop(),
      pause: async () => controller?.pause(),
      resume: async () => controller?.resume(),
      appendUserLine: (noteId, runs) => controller?.appendUserLine(noteId, runs),
      setMicMuted: async (muted) => controller?.setMicMuted(muted),
      renameRecording: (recordingId, title) => controller?.renameRecording(recordingId, title),
      keepRecording: async () => controller?.keepRecording(),
      levels: controller?.levels ?? NO_LEVEL_STORE,
      registerSink,
      dismissNotice: (id) => controller?.dismissNotice(id),
      dismissError: () => controller?.dismissError(),
      notify: (kind, message) => controller?.notify(kind, message),
      isEnabled: async () => {
        try {
          return await api.isEnabled();
        } catch {
          // Unknown means off: nothing may start from a setting that could not be read.
          return false;
        }
      },
    }),
    [controller, registerSink, api],
  );
  return <DictationContext.Provider value={value}>{children}</DictationContext.Provider>;
}

/** Ends a controller without losing text: stop (bounded), cancel what is left, keep the buffers. */
async function leave(
  controller: DictationController,
  api: DictationHostApi,
  teardownMs: number,
  openNote: (noteId: string) => void,
): Promise<void> {
  try {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      controller.stop(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, teardownMs);
      }),
    ]);
    clearTimeout(timer);
    if (controller.getSnapshot().phase !== "idle") await api.cancel().catch(noop);
    // Text that no screen took is kept in its note: opening it hands the note an editor to land in.
    for (const noteId of controller.bufferedNoteIds()) openNote(noteId);
  } finally {
    controller.dispose();
  }
}
