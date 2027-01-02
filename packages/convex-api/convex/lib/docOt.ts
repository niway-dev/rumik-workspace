import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Step } from "@tiptap/pm/transform";
import type { Doc } from "../_generated/dataModel";
import { appError } from "./errors";
import type { Access } from "./guard";

// The pure and small parts of the Layer 7.4 live-collaboration surface (`docsCollab.ts`,
// `docsPresence.ts`): the timing constants, the id the sync component stores a doc under, the
// session lookups and the validation of what a client submits.

/** While an OT session is live the server writes the OT state into `bodies` this often. */
export const MATERIALIZE_INTERVAL_MS = 5_000;
/** A session stays open this long after its last sign of life (a step or a presence heartbeat). */
export const SESSION_GRACE_MS = 60_000;
/** `activeUntil` is pushed forward at most this often, so the `docs` row is not an OCC hotspot. */
export const SESSION_EXTEND_EVERY_MS = 20_000;
/** The server snapshots the log once it is this many steps past the latest snapshot. */
export const OT_COMPACT_EVERY_STEPS = 100;
/** `clientId` of the collab plugin is a random number; a string one is bounded. */
export const MAX_CLIENT_ID_LENGTH = 128;
/** A revision of an ongoing OT session is kept at most this often; the session's end always keeps one. */
export const OT_REVISION_EVERY_MS = 300_000;

/** One ProseMirror step as JSON text; a real step is a few hundred bytes. */
export const MAX_STEP_BYTES = 65_536;
export const MAX_STEPS_PER_SUBMIT = 1_000;
export const MAX_SUBMIT_BYTES = 262_144;
/** A snapshot is a whole body: the same cap as `saveBody`. */
export const MAX_SNAPSHOT_BYTES = 524_288;
/**
 * A compaction snapshot keeps mention labels, so it can outgrow the body cap; past this it would
 * near Convex's 1 MiB document limit.
 */
export const MAX_OT_SNAPSHOT_BYTES = 900_000;
/** What `materializeOt` will write into `bodies`: the `saveBody` cap. */
export const MAX_BODY_BYTES_OT = MAX_SNAPSHOT_BYTES;

const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/;

export const MAX_PRESENCE_SESSIONS_PER_MEMBER = 20;

/** The id the sync component stores a doc's steps under: one per handover epoch. */
export function componentDocId(docId: string, otEpoch: number): string {
  return `${docId}:${otEpoch}`;
}

/** The presence room of a doc: the verified workspace and the doc id, never client text. */
export function presenceRoomId(workspaceId: string, docId: string): string {
  return `${workspaceId}:${docId}`;
}

/** A presence `userId` is `<memberId>:<sessionId>`, so two tabs of one member count as two editors. */
export function presenceUserId(memberId: string, sessionId: string): string {
  if (!SESSION_ID.test(sessionId)) throw appError("VALIDATION", "Invalid session id");
  return `${memberId}:${sessionId}`;
}

export function memberOfPresenceUser(userId: string): string {
  return userId.slice(0, userId.indexOf(":"));
}

export function requireMember(access: Access): void {
  if (access.actor.kind !== "member") {
    throw appError("FORBIDDEN", "A member must do this", { reason: "agent" });
  }
}

type SessionDoc = Doc<"docs"> & { otSession: NonNullable<Doc<"docs">["otSession"]> };

/**
 * The doc when its OT session is live at `otEpoch`; else `CONFLICT` with `reason` `OT_INACTIVE` (a
 * client holding a stale epoch re-enters through `docsCollab:enterOt`).
 */
export function requireOtSession(doc: Doc<"docs">, otEpoch: number): SessionDoc {
  if (doc.otSession === undefined || doc.otSession.epoch !== otEpoch) {
    throw appError("CONFLICT", "No live OT session at this epoch", {
      reason: "OT_INACTIVE",
      otEpoch: doc.otEpoch,
    });
  }
  return { ...doc, otSession: doc.otSession };
}

/**
 * The session with `activeUntil` pushed out, or `null` when it was extended recently enough.
 * `memberId` is the member who wrote (it becomes `lastEditorId`); a heartbeat passes `undefined`,
 * because an open tab is not an author. 20 s against a 30 s heartbeat leaves an idle tab at least
 * 10 s of margin before the 60 s grace ends.
 */
export function extendedSession(
  session: NonNullable<Doc<"docs">["otSession"]>,
  now: number,
  memberId: string | undefined,
): NonNullable<Doc<"docs">["otSession"]> | null {
  if (session.activeUntil - now > SESSION_GRACE_MS - SESSION_EXTEND_EVERY_MS) return null;
  return {
    ...session,
    activeUntil: now + SESSION_GRACE_MS,
    ...(memberId === undefined ? {} : { lastEditorId: memberId }),
  };
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

/**
 * Refuses steps the shared schema cannot parse and anything past the size bounds. A step that is
 * valid JSON but cannot be applied is caught later, by `materializeOt`, which closes the session
 * instead of failing on every run.
 */
export function validateSteps(steps: string[]): void {
  if (steps.length === 0 || steps.length > MAX_STEPS_PER_SUBMIT) {
    throw appError("VALIDATION", `Send 1 to ${MAX_STEPS_PER_SUBMIT} steps`, { field: "steps" });
  }
  let total = 0;
  for (const raw of steps) {
    const size = byteLength(raw);
    total += size;
    if (size > MAX_STEP_BYTES || total > MAX_SUBMIT_BYTES) {
      throw appError("VALIDATION", "The steps are too large", { field: "steps" });
    }
    try {
      Step.fromJSON(editorSchema, JSON.parse(raw));
    } catch {
      throw appError("VALIDATION", "A step is not valid", { field: "steps" });
    }
  }
}

/** Refuses a snapshot that is too large or is not a document of the shared schema. */
export function validateSnapshot(content: string): void {
  if (byteLength(content) > MAX_SNAPSHOT_BYTES) {
    throw appError("VALIDATION", "The snapshot is too large", { field: "content" });
  }
  try {
    Node.fromJSON(editorSchema, JSON.parse(content)).check();
  } catch {
    throw appError("VALIDATION", "The snapshot is not a valid document", { field: "content" });
  }
}
