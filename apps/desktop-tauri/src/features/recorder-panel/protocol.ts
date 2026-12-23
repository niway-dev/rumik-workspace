// The wire between the main window and the recorder panel.
//
// The main window owns the notes, the sync engine and the dictation controller. The panel is a
// thin view: it receives a snapshot and sends typed intents back. Pause, resume, stop, mute and
// keep do not travel here; the panel calls those Rust commands directly.

export const PANEL_EVENTS = {
  /** Main to panel: everything the panel draws. */
  snapshot: "recorder-panel:snapshot",
  /** Panel to main: the panel mounted (or became visible) and wants a snapshot. */
  ready: "recorder-panel:ready",
  /** Panel to main: one intent. */
  intent: "recorder-panel:intent",
  /** Main to panel: the outcome of one intent. */
  reply: "recorder-panel:reply",
  /** Main to panel: a sender is listening; an open panel answers with `ready`. */
  hello: "recorder-panel:hello",
  /** Main to panel: the sender is going away (sign-out, another workspace); drop its data. */
  bye: "recorder-panel:bye",
} as const;

export const PANEL_WINDOW_LABEL = "recorder";
export const MAIN_WINDOW_LABEL = "main";

/** Bumped when the shape of a snapshot or an intent changes; a panel ignores any other version. */
export const PANEL_PROTOCOL_VERSION = 1;

export type PanelPhase = "starting" | "recording" | "paused" | "finishing";
export type PanelKind = "voice" | "meeting";
export type PanelLocale = "en" | "es";
export type PanelTheme = "dark" | "light";

export type PanelLine = {
  speaker: "me" | "them";
  text: string;
  /** Recorded clock when the phrase arrived; `null` when unknown. */
  atMs: number | null;
};

export type PanelSession = {
  sessionId: string;
  recordingId: string | null;
  noteId: string | null;
  title: string;
  mode: PanelKind;
  phase: PanelPhase;
  micMuted: boolean;
  /** Present while no speech is heard past the warning point; `stopInMs` is `null` with auto-stop off. */
  silence: { silentMs: number; stopInMs: number | null } | null;
  /** Time left before a paused recording is stopped and saved; `null` with auto-stop off. */
  pauseStopInMs: number | null;
  /** Recorded time as of `receivedAt`, excluding paused time. */
  elapsedMs: number;
  /** Whether the clock advances: only while listening. */
  running: boolean;
  /** Epoch ms (main window clock) at which `elapsedMs` and the two countdowns were read. */
  receivedAt: number;
  micDevice: string | null;
  /** The last two committed lines, oldest first. */
  lines: PanelLine[];
  /** The words being heard right now, before they become a line. */
  partial: { speaker: "me" | "them"; text: string } | null;
};

/** The note the last recording ended in, for the "just saved" row. */
export type PanelSaved = {
  noteId: string;
  title: string;
  kind: PanelKind;
  recordingId: string | null;
  durationMs: number;
};

export type PanelRecent = {
  noteId: string;
  title: string;
  /** Whether the note holds a recording, which picks its icon. */
  recorded: boolean;
  /** Already formatted for the member: a clock time today, a weekday this week. */
  at: string;
};

export type PanelAvailability = {
  enabled: boolean;
  /** Why it is disabled, as a sentence for the member; `null` when enabled. */
  reason: string | null;
};

export type PanelSnapshot = {
  version: typeof PANEL_PROTOCOL_VERSION;
  /**
   * Who sent it. The main window mounts a new sender for each workspace and sign-in while the
   * panel window lives on, so `seq` only means something between snapshots of one sender.
   */
  source: string;
  /** Increases with every snapshot of one `source`, so a late one never replaces a newer one. */
  seq: number;
  /** The open profile; every intent carries it back. `null` while signed out. */
  profileKey: string | null;
  locale: PanelLocale;
  theme: PanelTheme;
  voice: PanelAvailability;
  meeting: PanelAvailability;
  session: PanelSession | null;
  saved: PanelSaved | null;
  recents: PanelRecent[];
};

export type PanelIntentBody =
  | { type: "record-voice" }
  | { type: "record-meeting" }
  | { type: "continue"; noteId: string }
  | { type: "open-note"; noteId: string }
  | { type: "quick-note"; text: string }
  | { type: "add-line"; text: string; atMs: number }
  | { type: "open-settings" };

export type PanelIntent = {
  requestId: string;
  /** The profile the panel was showing when the member acted. */
  profileKey: string | null;
  /** The session the panel was showing, `null` when it showed none. */
  sessionId: string | null;
  body: PanelIntentBody;
};

export type RejectReason =
  | "other-profile"
  | "stale-session"
  | "no-session"
  | "unavailable"
  | "invalid"
  | "failed";

export type PanelReply =
  | { requestId: string; ok: true }
  | { requestId: string; ok: false; reason: RejectReason };

/** What the main window knows right now, to judge an intent against. */
export type IntentContext = {
  profileKey: string | null;
  /** The running session, `null` when none runs. */
  sessionId: string | null;
  /** The note of the "just saved" row, `null` when it is not shown. */
  savedNoteId: string | null;
  voice: PanelAvailability;
  meeting: PanelAvailability;
};

export const MAX_LINE_LENGTH = 2_000;
export const MAX_QUICK_NOTE_LENGTH = 20_000;

export type Verdict = { ok: true } | { ok: false; reason: RejectReason };

const OK: Verdict = { ok: true };
const reject = (reason: RejectReason): Verdict => ({ ok: false, reason });

/**
 * Decides whether an intent still describes the world. The panel acts on a picture that may be a
 * moment old: another profile may be open now, the recording it showed may have ended, a new one
 * may have started. A stale intent is dropped and answered, never applied to something else.
 */
export function validateIntent(intent: PanelIntent, context: IntentContext): Verdict {
  const { body } = intent;
  if (body.type === "open-settings") return OK;
  if (intent.profileKey !== context.profileKey || context.profileKey === null) {
    return reject("other-profile");
  }
  switch (body.type) {
    case "open-note":
      return body.noteId === "" ? reject("invalid") : OK;
    case "quick-note": {
      const text = body.text.trim();
      return text === "" || text.length > MAX_QUICK_NOTE_LENGTH ? reject("invalid") : OK;
    }
    case "add-line": {
      const text = body.text.trim();
      if (text === "" || text.length > MAX_LINE_LENGTH || !Number.isFinite(body.atMs)) {
        return reject("invalid");
      }
      if (context.sessionId === null) return reject("no-session");
      return intent.sessionId === context.sessionId ? OK : reject("stale-session");
    }
    case "record-voice":
    case "record-meeting": {
      // The panel showed no session; one that started since is not to be replaced.
      if (context.sessionId !== null) return reject("stale-session");
      const available = body.type === "record-voice" ? context.voice : context.meeting;
      return available.enabled ? OK : reject("unavailable");
    }
    case "continue":
      if (context.sessionId !== null) return reject("stale-session");
      return context.savedNoteId !== null && body.noteId === context.savedNoteId
        ? OK
        : reject("stale-session");
  }
}

/** Whether a received value is a snapshot this build understands. */
export function isSnapshot(value: unknown): value is PanelSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<PanelSnapshot>;
  return (
    candidate.version === PANEL_PROTOCOL_VERSION &&
    typeof candidate.source === "string" &&
    typeof candidate.seq === "number" &&
    Array.isArray(candidate.recents)
  );
}

/** Whether `next` replaces `shown`: always for another sender, else only when it is newer. */
export const supersedes = (next: PanelSnapshot, shown: PanelSnapshot | null): boolean =>
  shown === null || shown.source !== next.source || next.seq > shown.seq;

/** The sender a `bye` names; `null` for a payload that is not one. */
export function byeSource(value: unknown): string | null {
  if (typeof value !== "object" || value === null) return null;
  const { source } = value as { source?: unknown };
  return typeof source === "string" ? source : null;
}

export function isReply(value: unknown): value is PanelReply {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<PanelReply>;
  return typeof candidate.requestId === "string" && typeof candidate.ok === "boolean";
}

export function isIntent(value: unknown): value is PanelIntent {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<PanelIntent>;
  return (
    typeof candidate.requestId === "string" &&
    typeof candidate.body === "object" &&
    candidate.body !== null &&
    typeof (candidate.body as { type?: unknown }).type === "string"
  );
}

/**
 * Recorded time at `now` (the receiver's clock must be the sender's: both windows share one
 * machine and one clock). Frozen unless the clock runs.
 */
export function clockAt(session: PanelSession, now: number): number {
  if (!session.running) return session.elapsedMs;
  return session.elapsedMs + Math.max(0, now - session.receivedAt);
}

/** A countdown read at `receivedAt`, advanced to `now`; `null` stays `null`. */
export function countdownAt(
  session: PanelSession,
  value: number | null,
  now: number,
): number | null {
  if (value === null) return null;
  return Math.max(0, value - Math.max(0, now - session.receivedAt));
}
