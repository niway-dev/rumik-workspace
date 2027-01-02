import { ProsemirrorSync } from "@convex-dev/prosemirror-sync";
import { canonicalBlock, mergeDocuments } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import { neutralizeMentionLabels } from "@rumik/markdown/mentions";
import { docDiffTransform, editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Step, Transform } from "@tiptap/pm/transform";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import { internalMutation, type MutationCtx } from "./_generated/server";
import {
  componentDocId,
  extendedSession,
  MATERIALIZE_INTERVAL_MS,
  MAX_BODY_BYTES_OT,
  MAX_CLIENT_ID_LENGTH,
  MAX_OT_SNAPSHOT_BYTES,
  OT_COMPACT_EVERY_STEPS,
  OT_REVISION_EVERY_MS,
  requireMember,
  requireOtSession,
  SESSION_GRACE_MS,
  validateSnapshot,
  validateSteps,
} from "./lib/docOt";
import { appError } from "./lib/errors";
import { emitMeterTag } from "./lib/metering";
import { touchPublishUndo } from "./lib/publishUndo";
import {
  appendOperationWith,
  buildGuardedCtx,
  guardedMutation,
  guardedQuery,
  type Access,
} from "./lib/guard";
import { reconcileAttachments } from "./model/attachments";
import { advanceDocHead, commitBody, type BodyWriteCtx } from "./model/children";
import { rebuildDocLinks, recordDocRevision } from "./model/docBodies";
import { loadDoc } from "./model/docs";
import type { ReadCtx, WriteCtx } from "./model/shared";
import { isPurging } from "./lib/workspaceState";

// Layer 7.4: the live-collaboration surface of a doc. Solo editing stays `bodies:saveBody` with a
// `baseRev`; when two editors are present the doc enters a server-owned OT session
// (`docs.otSession`). The six guarded functions below are the client-facing API: the five that
// wrap `components.prosemirrorSync.lib` (the client passes `workspaceId`, `docId` and the `otEpoch`
// it entered with; the component's own document id is derived here) and `mergeIncoming`.
// `materializeOt` writes the OT state into `bodies` on a schedule, so nothing depends on a client
// staying alive. Presence lives in `docsPresence.ts`.

const sync = new ProsemirrorSync(components.prosemirrorSync);
const epochArgs = { docId: v.string(), otEpoch: v.number() };
const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

type MutationCtxLike = WriteCtx & { access: Access } & Pick<
    MutationCtx,
    "runQuery" | "runMutation"
  >;

/** The doc a member may edit: a write rule or an `edit` grant, not archived. */
async function requireEditableDoc(ctx: MutationCtxLike, docId: string): Promise<Doc<"docs">> {
  requireMember(ctx.access);
  const doc = await loadDoc(ctx, ctx.access, docId);
  if (!(await ctx.sys.canWriteDoc(doc.id))) {
    throw appError("FORBIDDEN", "No write access to this document");
  }
  if (doc.archivedAt !== undefined) throw appError("CONFLICT", "The document is archived");
  return doc;
}

// Keep both filters, a system job reads the raw database: docs/features/docs-bank.md
async function bodyOf(
  ctx: { db: MutationCtxLike["db"] | MutationCtx["db"] },
  doc: Pick<Doc<"docs">, "id" | "workspaceId">,
): Promise<Doc<"bodies"> | null> {
  return await ctx.db
    .query("bodies")
    .withIndex("by_root", (q) => q.eq("rootId", doc.id))
    .filter((q) =>
      q.and(q.eq(q.field("workspaceId"), doc.workspaceId), q.eq(q.field("rootKind"), "doc")),
    )
    .first();
}

async function latestRevisionOf(
  ctx: { db: MutationCtxLike["db"] | MutationCtx["db"] },
  doc: Pick<Doc<"docs">, "id" | "workspaceId">,
): Promise<Doc<"docRevisions"> | null> {
  return await ctx.db
    .query("docRevisions")
    .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", doc.id))
    .filter((q) => q.eq(q.field("workspaceId"), doc.workspaceId))
    .order("desc")
    .first();
}

/** For a session that ends without writing its body: docs/features/docs-bank.md */
async function advanceHeldHead(ctx: BodyWriteCtx, doc: Doc<"docs">): Promise<void> {
  const existing = await bodyOf(ctx, doc);
  if (existing === null) return;
  const latest = await latestRevisionOf(ctx, doc);
  if (latest === null || latest.bodyRev !== existing.rev) {
    await advanceDocHead(ctx, doc, existing);
  }
}

type OtState = { doc: Node; version: number; snapshotVersion: number };

/**
 * The authoritative OT document: the latest snapshot plus every step after it. The component
 * returns at most 100 delta rows per `getSteps` call, so this reads until a call comes back empty
 * (`sync.getDoc` and `sync.transform` stop after one call and would silently drop the rest).
 * `upTo` replays only to that version (the snapshot at or before it, then the steps up to it): what
 * `submitSnapshot` verifies a client's snapshot against.
 */
async function readOtState(
  ctx: Pick<MutationCtx, "runQuery">,
  docId: string,
  otEpoch: number,
  upTo?: number,
): Promise<OtState> {
  const id = componentDocId(docId, otEpoch);
  const snapshot = await ctx.runQuery(components.prosemirrorSync.lib.getSnapshot, {
    id,
    ...(upTo === undefined ? {} : { version: upTo }),
  });
  if (snapshot.content === null) throw new Error("The OT document has no snapshot");
  const transform = new Transform(editorSchema.nodeFromJSON(JSON.parse(snapshot.content)));
  let version = snapshot.version;
  while (upTo === undefined || version < upTo) {
    const page = await ctx.runQuery(components.prosemirrorSync.lib.getSteps, { id, version });
    if (page.steps.length === 0) break;
    for (const step of page.steps) {
      if (upTo !== undefined && version >= upTo) break;
      transform.step(Step.fromJSON(editorSchema, JSON.parse(step)));
      version += 1;
    }
  }
  return { doc: transform.doc, version, snapshotVersion: snapshot.version };
}

async function requireStepVersion(
  ctx: Pick<MutationCtx, "runQuery">,
  docId: string,
  otEpoch: number,
  version: number,
  minimum: number,
): Promise<void> {
  const latest = await ctx.runQuery(components.prosemirrorSync.lib.latestVersion, {
    id: componentDocId(docId, otEpoch),
  });
  if (!Number.isInteger(version) || version < minimum || latest === null || version > latest) {
    throw appError("VALIDATION", "The version is not one of this session", { field: "version" });
  }
}

/** Pushes `activeUntil` out (at most every 20 s); the one write of a session's steady state. */
async function extendSession(
  ctx: MutationCtxLike,
  doc: Doc<"docs"> & { otSession: object },
  options: { writer: boolean } = { writer: true },
) {
  const session = doc.otSession as NonNullable<Doc<"docs">["otSession"]>;
  const next = extendedSession(
    session,
    Date.now(),
    options.writer ? ctx.access.member.id : undefined,
  );
  if (next !== null) await ctx.sys.patchDocOt(doc.id, { otSession: next });
}

/**
 * Wakes a parked session (`materializeJobId` absent) by scheduling one `materializeOt` run and
 * recording its id, so a second wake cannot start a second loop. Optionally extends `activeUntil`
 * in the same patch.
 */
async function ensureOtSessionRunning(
  ctx: MutationCtxLike,
  doc: Doc<"docs"> & { otSession: NonNullable<Doc<"docs">["otSession"]> },
  options: { extend: boolean; writer: boolean },
): Promise<void> {
  const session = doc.otSession;
  const next = options.extend
    ? extendedSession(session, Date.now(), options.writer ? ctx.access.member.id : undefined)
    : null;
  const parked = session.materializeJobId === undefined;
  if (next === null && !parked) return;
  const base = next ?? session;
  const materializeJobId = parked
    ? await ctx.scheduler.runAfter(MATERIALIZE_INTERVAL_MS, internal.docsCollab.materializeOt, {
        docId: doc.id,
        otEpoch: session.epoch,
      })
    : base.materializeJobId;
  await ctx.sys.patchDocOt(doc.id, {
    otSession: {
      ...base,
      ...(materializeJobId === undefined ? {} : { materializeJobId }),
    },
  });
}

export async function wakeParkedOtSession(ctx: MutationCtxLike, doc: Doc<"docs">): Promise<void> {
  if (doc.otSession === undefined) return;
  await ensureOtSessionRunning(
    ctx,
    { ...doc, otSession: doc.otSession },
    { extend: false, writer: false },
  );
}

export { extendSession as extendOtSession };

/** A doc in publish mode has no live editing: each member writes their own draft. */
function requireLiveEditMode(doc: Doc<"docs">): void {
  if (doc.editMode === "publish") {
    throw appError("CONFLICT", "This document only changes when a person publishes", {
      reason: "PUBLISH_MODE",
    });
  }
}

/**
 * Idempotent: the first editor of a doc seeds the OT state from the stored body and opens the
 * session; a second one gets the same `{ otEpoch, baseBodyRev }`. While the session is open
 * `saveBody` answers `OT_ACTIVE`.
 */
export const enterOt = guardedMutation({
  args: { docId: v.string() },
  handler: async (ctx, { docId }) => {
    const doc = await requireEditableDoc(ctx, docId);
    requireLiveEditMode(doc);
    if (doc.otSession !== undefined) {
      await ensureOtSessionRunning(
        ctx,
        { ...doc, otSession: doc.otSession },
        { extend: true, writer: true },
      );
      return { otEpoch: doc.otSession.epoch, baseBodyRev: doc.otSession.baseBodyRev };
    }
    const body = await bodyOf(ctx, doc);
    const otEpoch = doc.otEpoch + 1;
    // The component's first snapshot is version 1, not 0 (`ProsemirrorSync.create`).
    await sync.create(
      ctx,
      componentDocId(doc.id, otEpoch),
      body === null ? EMPTY_DOC : JSON.parse(body.contentJson),
    );
    const jobId = await ctx.scheduler.runAfter(
      MATERIALIZE_INTERVAL_MS,
      internal.docsCollab.materializeOt,
      { docId: doc.id, otEpoch },
    );
    const baseBodyRev = body?.rev ?? 0;
    await ctx.sys.patchDocOt(doc.id, {
      otEpoch,
      otSession: {
        epoch: otEpoch,
        baseBodyRev,
        activeUntil: Date.now() + SESSION_GRACE_MS,
        materializedVersion: 1,
        lastEditorId: ctx.access.member.id,
        materializeJobId: jobId,
      },
    });
    return { otEpoch, baseBodyRev };
  },
});

async function readableSession(
  ctx: { access: Access; db: ReadCtx["db"] },
  docId: string,
  otEpoch: number,
): Promise<Doc<"docs">> {
  requireMember(ctx.access);
  const doc = await ctx.db
    .query("docs")
    .withIndex("by_logical_id", (q) => q.eq("id", docId))
    .first();
  if (doc === null || doc.workspaceId !== ctx.access.workspaceId) {
    throw appError("NOT_FOUND", "Document not found");
  }
  requireOtSession(doc, otEpoch);
  return doc;
}

export const getSnapshot = guardedQuery({
  args: { ...epochArgs, version: v.optional(v.number()) },
  handler: async (ctx, { docId, otEpoch, version }) => {
    await readableSession(ctx, docId, otEpoch);
    return await ctx.runQuery(components.prosemirrorSync.lib.getSnapshot, {
      id: componentDocId(docId, otEpoch),
      ...(version === undefined ? {} : { version }),
    });
  },
});

export const latestVersion = guardedQuery({
  args: epochArgs,
  handler: async (ctx, { docId, otEpoch }) => {
    await readableSession(ctx, docId, otEpoch);
    return await ctx.runQuery(components.prosemirrorSync.lib.latestVersion, {
      id: componentDocId(docId, otEpoch),
    });
  },
});

export const getSteps = guardedQuery({
  args: { ...epochArgs, version: v.number() },
  handler: async (ctx, { docId, otEpoch, version }) => {
    await readableSession(ctx, docId, otEpoch);
    return await ctx.runQuery(components.prosemirrorSync.lib.getSteps, {
      id: componentDocId(docId, otEpoch),
      version,
    });
  },
});

/**
 * A client's compaction of the log. The server never trusts the text: it replays the log to
 * `version` and stores its own canonical JSON of that document, refusing a snapshot whose content
 * differs (`VALIDATION`). Without it any `edit` grantee could forge the base every later reader
 * (and `materializeOt`) starts from. The component hides where one submitted batch of steps
 * ends, so a version inside a batch cannot be told apart by its position; its content is checked
 * the same way, so only a replayed-equal document is ever stored.
 */
export const submitSnapshot = guardedMutation({
  args: { ...epochArgs, version: v.number(), content: v.string() },
  handler: async (ctx, { docId, otEpoch, version, content }) => {
    const doc = await requireEditableDoc(ctx, docId);
    requireOtSession(doc, otEpoch);
    validateSnapshot(content);
    // A snapshot is a compaction of the log: at a version the log has reached, never ahead of it.
    await requireStepVersion(ctx, doc.id, otEpoch, version, 2);
    let replayed: OtState;
    try {
      replayed = await readOtState(ctx, doc.id, otEpoch, version);
    } catch {
      throw appError("VALIDATION", "The log cannot be replayed to this version", {
        field: "version",
      });
    }
    if (replayed.version !== version) {
      throw appError("VALIDATION", "The version is not one of this session", { field: "version" });
    }
    if (!Node.fromJSON(editorSchema, JSON.parse(content)).eq(replayed.doc)) {
      throw appError("VALIDATION", "The snapshot does not match the log at this version", {
        field: "content",
      });
    }
    return await ctx.runMutation(components.prosemirrorSync.lib.submitSnapshot, {
      id: componentDocId(doc.id, otEpoch),
      version,
      content: JSON.stringify(replayed.doc.toJSON()),
      pruneSnapshots: true,
    });
  },
});

export const submitSteps = guardedMutation({
  args: {
    ...epochArgs,
    version: v.number(),
    clientId: v.union(v.string(), v.number()),
    steps: v.array(v.string()),
  },
  handler: async (ctx, { docId, otEpoch, version, clientId, steps }) => {
    const doc = await requireEditableDoc(ctx, docId);
    const live = requireOtSession(doc, otEpoch);
    validateSteps(steps);
    if (typeof clientId === "string" && clientId.length > MAX_CLIENT_ID_LENGTH) {
      throw appError("VALIDATION", "The client id is too long", { field: "clientId" });
    }
    // A version past the log's end would leave a gap that no reader could replay.
    await requireStepVersion(ctx, doc.id, otEpoch, version, 1);
    const result = await ctx.runMutation(components.prosemirrorSync.lib.submitSteps, {
      id: componentDocId(doc.id, otEpoch),
      version,
      clientId,
      steps,
    });
    if (result.status === "synced") {
      await touchPublishUndo(ctx.sys.db, doc.workspaceId, doc.id, ctx.access.member.id);
      await ensureOtSessionRunning(ctx, live, { extend: true, writer: true });
    }
    return result;
  },
});

/**
 * An incoming whole-body write (a resolved offline merge, a draft `Publish`, an agent's `docs.update`) against
 * an OT session: three-way merge `(base, incoming, current OT doc)`, then `current -> merged`
 * applied as steps in this one mutation, as the smallest block
 * replacement so editors' unconfirmed steps rebase over it. A conflict writes nothing.
 * `baseBodyRev` is the body revision the incoming content started from: the current body or a kept
 * `docRevisions` row, read only when the caller sends no `baseContent`.
 */
export const mergeIncoming = guardedMutation({
  args: {
    docId: v.string(),
    baseBodyRev: v.number(),
    content: v.any(),
    /** The text the caller merged against; it wins over the stored revision `baseBodyRev`. */
    baseContent: v.optional(v.any()),
  },
  handler: async (ctx, { docId, baseBodyRev, content, baseContent }) => {
    const doc = await requireEditableDoc(ctx, docId);
    requireLiveEditMode(doc);
    return await mergeIntoOtSession(ctx, doc, {
      baseBodyRev,
      content,
      ...(baseContent === undefined ? {} : { baseContent }),
    });
  },
});

/** A base the caller supplies: a valid document within the body cap, like any content it writes. */
function validatedBase(supplied: unknown): unknown {
  let node: Node;
  try {
    node = Node.fromJSON(editorSchema, supplied);
    node.check();
  } catch {
    throw appError("VALIDATION", "The base content is not a valid document", {
      field: "baseContent",
    });
  }
  const json = node.toJSON() as unknown;
  if (new TextEncoder().encode(JSON.stringify(json)).byteLength > MAX_BODY_BYTES_OT) {
    throw appError("VALIDATION", "The base content is too large", { field: "baseContent" });
  }
  return json;
}

/** The body at `baseBodyRev`: the current one, the empty body (0) or a kept `docRevisions` row. */
async function storedBase(
  ctx: MutationCtxLike,
  doc: Pick<Doc<"docs">, "id" | "workspaceId">,
  baseBodyRev: number,
): Promise<unknown> {
  const body = await bodyOf(ctx, doc);
  if (body !== null && body.rev === baseBodyRev) return JSON.parse(body.contentJson);
  if (baseBodyRev === 0) return EMPTY_DOC;
  const revision = await ctx.db
    .query("docRevisions")
    .withIndex("by_root_body_rev", (q) => q.eq("rootId", doc.id).eq("bodyRev", baseBodyRev))
    .first();
  const payload =
    revision === null
      ? null
      : await ctx.db
          .query("docRevisionBodies")
          .withIndex("by_revision", (q) => q.eq("revisionId", revision.id))
          .first();
  if (payload !== null) return JSON.parse(payload.contentJson);
  throw appError("CONFLICT", "The base revision is no longer kept", {
    reason: "BASE_UNAVAILABLE",
    currentRev: body?.rev ?? 0,
  });
}

/** `merged` with each block that differs from a live one only in mention labels put back as it was. */
function withLiveLabels(merged: unknown, live: unknown): unknown {
  const blocksOf = (json: unknown) => (json as { content?: unknown[] }).content ?? [];
  const asTyped = new Map<string, unknown[]>();
  for (const block of blocksOf(live)) {
    const [neutral] = blocksOf(neutralizeMentionLabels({ type: "doc", content: [block] }));
    const key = canonicalBlock(neutral);
    asTyped.set(key, [...(asTyped.get(key) ?? []), block]);
  }
  return {
    ...(merged as object),
    content: blocksOf(merged).map((block) => asTyped.get(canonicalBlock(block))?.shift() ?? block),
  };
}

/**
 * The body of `mergeIncoming`, for a caller that has already proved write access to `doc`: a member
 * (`mergeIncoming`) or an agent (`agentDocs.updateDocForAgent`, Decision 12). Three-way merges
 * `(base, incoming, current OT doc)` and applies `current -> merged` as steps (the log read to its end) in
 * the caller's mutation; a conflict throws `CONFLICT` (`MERGE_CONFLICT`) and writes nothing. Only a
 * member becomes the session's `lastEditorId`: an agent is not a human editor.
 */
export async function mergeIntoOtSession(
  ctx: MutationCtxLike,
  doc: Doc<"docs">,
  input: { baseBodyRev: number; content: unknown; baseContent?: unknown },
): Promise<{ content: unknown }> {
  const { baseBodyRev, content, baseContent: suppliedBase } = input;
  if (!Number.isInteger(baseBodyRev) || baseBodyRev < 0) {
    throw appError("VALIDATION", "Invalid base revision", { field: "baseBodyRev" });
  }
  if (doc.otSession === undefined) {
    throw appError("CONFLICT", "No live OT session", { reason: "OT_INACTIVE" });
  }
  // Base precedence: docs/features/docs-bank.md, `## Decisions`.
  const baseContent =
    suppliedBase === undefined
      ? await storedBase(ctx, doc, baseBodyRev)
      : validatedBase(suppliedBase);
  let incoming: Node;
  try {
    incoming = Node.fromJSON(editorSchema, neutralizeMentionLabels(content));
    incoming.check();
  } catch {
    throw appError("VALIDATION", "The content is not a valid document", { field: "content" });
  }
  if (new TextEncoder().encode(JSON.stringify(incoming.toJSON())).byteLength > MAX_BODY_BYTES_OT) {
    throw appError("VALIDATION", "The document is too large", { field: "content" });
  }
  // `sync.transform` reads one page of 100 delta rows: past that it would merge against a
  // truncated document. `readOtState` reads the log to its end.
  const epoch = doc.otSession.epoch;
  let state: OtState;
  try {
    state = await readOtState(ctx, doc.id, epoch);
  } catch {
    throw appError("CONFLICT", "The live editing session cannot be read", {
      reason: "OT_UNREADABLE",
    });
  }
  const live = state.doc.toJSON() as unknown;
  // All three sides compare with neutral mention labels: a name is not a change.
  const result = mergeDocuments(
    neutralizeMentionLabels(baseContent),
    incoming.toJSON(),
    neutralizeMentionLabels(live),
  );
  if (result.status === "conflict") {
    throw appError("CONFLICT", "The changes overlap", {
      reason: "MERGE_CONFLICT",
      conflicts: result.result.conflictCount,
    });
  }
  const next = Node.fromJSON(editorSchema, withLiveLabels(result.content, live));
  const tr = docDiffTransform(state.doc, next);
  const mergedDoc = tr === null ? state.doc : tr.doc;
  const mergedJson = mergedDoc.toJSON() as unknown;
  const mergedText = JSON.stringify(mergedJson);
  // Throwing rolls the whole mutation back, so an oversized merge is never written.
  if (new TextEncoder().encode(mergedText).byteLength > MAX_BODY_BYTES_OT) {
    throw appError("VALIDATION", "The merged document is too large", { field: "content" });
  }
  if (tr !== null) {
    const id = componentDocId(doc.id, epoch);
    const submitted = await ctx.runMutation(components.prosemirrorSync.lib.submitSteps, {
      id,
      version: state.version,
      clientId: "transform",
      steps: tr.steps.map((step) => JSON.stringify(step.toJSON())),
    });
    if (submitted.status !== "synced") {
      throw appError("CONFLICT", "The session moved while merging", { reason: "OT_MOVED" });
    }
    await ctx.runMutation(components.prosemirrorSync.lib.submitSnapshot, {
      id,
      version: state.version + tr.steps.length,
      content: mergedText,
      pruneSnapshots: true,
    });
    await touchPublishUndo(ctx.sys.db, doc.workspaceId, doc.id, ctx.access.member.id);
  }
  await ensureOtSessionRunning(
    ctx,
    { ...doc, otSession: doc.otSession },
    { extend: true, writer: ctx.access.actor.kind === "member" },
  );
  return { content: mergedJson };
}

/**
 * Runs every 5 s while a session is live (and once more when it ends): reads the authoritative OT
 * state on the server with the shared editor schema and writes it into `bodies` (`rev + 1`, a
 * pointer operation, `docLinks`, and a revision at most every 5 minutes plus one when the session
 * closes). Internal, no guard and no `ctx.auth`: the system acts, like `leases.expire`. It closes
 * the session once `activeUntil` has passed, and also when the OT state cannot be read (a step that
 * cannot be applied), keeping the last body that was written so `saveBody` works again.
 */
export const materializeOt = internalMutation({
  args: { docId: v.string(), otEpoch: v.number() },
  handler: async (ctx, { docId, otEpoch }): Promise<null> => {
    const doc = await ctx.db
      .query("docs")
      .withIndex("by_logical_id", (q) => q.eq("id", docId))
      .first();
    if (doc !== null) {
      emitMeterTag({ ws: doc.workspaceId, act: "system", op: "job" });
    }
    const session = doc?.otSession;
    if (doc === null || session === undefined || session.epoch !== otEpoch) return null;
    if (await isPurging(ctx.db, doc.workspaceId)) return null;
    const now = Date.now();
    // An archived doc takes no more live edits: this run is its last.
    const archived = doc.archivedAt !== undefined;
    const closing = now >= session.activeUntil || archived;
    /** `keepState` leaves the OT state in the component, so edits that could not be written survive. */
    const close = async (keepState = false) => {
      await ctx.db.patch(doc._id, { otSession: undefined });
      if (!keepState) {
        await ctx.scheduler.runAfter(0, internal.docsCollab.pruneOtEpoch, { docId, otEpoch });
      }
    };

    const actor = { kind: "member", id: session.lastEditorId } as const;
    const writer: BodyWriteCtx = {
      db: ctx.db,
      sys: {
        appendOperation: (op) =>
          appendOperationWith(ctx.db, doc.workspaceId, actor, { ...op, source: "app" }),
      },
    };
    let state: OtState;
    try {
      state = await readOtState(ctx, docId, otEpoch);
    } catch (error) {
      console.error("materializeOt: the OT state cannot be read, closing the session", {
        docId,
        otEpoch,
        error: String(error),
      });
      await advanceHeldHead(writer, doc);
      await close(true);
      return null;
    }
    const { version } = state;
    const json = neutralizeMentionLabels(state.doc.toJSON()) as unknown;

    let materializedVersion = session.materializedVersion;
    const contentJson = JSON.stringify(json);
    const tooLarge = new TextEncoder().encode(contentJson).byteLength > MAX_BODY_BYTES_OT;
    if (tooLarge) {
      console.error("materializeOt: the document is over the body size cap, not written", {
        docId,
        otEpoch,
        bytes: new TextEncoder().encode(contentJson).byteLength,
      });
    }
    const existing = await bodyOf(ctx, doc);
    const latest = await latestRevisionOf(ctx, doc);
    const revisionDue = latest === null || now - latest.createdAt >= OT_REVISION_EVERY_MS;
    if (version > materializedVersion && !tooLarge) {
      const recordRevision = closing || revisionDue;
      await commitBody(writer, { workspaceId: doc.workspaceId, actor }, "doc", doc, {
        operationId: newLogicalId(),
        existing,
        contentJson,
        content: json,
        source: "ot_snapshot",
        recordRevision,
        advanceHead: recordRevision,
        rebuildLinks: false,
      });
      materializedVersion = version;
      await reconcileAttachments(ctx, { workspaceId: doc.workspaceId, rootId: docId }, json);
      await refreshLinks(ctx, doc, session.lastEditorId, json);
    } else if (
      (closing || revisionDue) &&
      existing !== null &&
      (latest === null || latest.bodyRev !== existing.rev)
    ) {
      // Keep the revision with the pointer, or every later run logs again: docs/features/docs-bank.md
      await advanceDocHead(writer, doc, existing);
      await recordDocRevision(ctx, { workspaceId: doc.workspaceId, actor }, doc, {
        rev: existing.rev,
        contentJson: existing.contentJson,
        source: "ot_snapshot",
      });
    }
    // Bound the replay cost of the next read: the log past the latest snapshot stays short.
    if (!closing && version - state.snapshotVersion >= OT_COMPACT_EVERY_STEPS) {
      // The replayed document itself, never the neutralized copy: a label of another length
      // would shift the positions of every later step.
      const snapshot = JSON.stringify(state.doc.toJSON());
      // Too large for one document, the write would roll this whole run back: the log is replayed
      // from the older snapshot instead.
      if (new TextEncoder().encode(snapshot).byteLength <= MAX_OT_SNAPSHOT_BYTES) {
        await ctx.runMutation(components.prosemirrorSync.lib.submitSnapshot, {
          id: componentDocId(docId, otEpoch),
          version,
          content: snapshot,
          pruneSnapshots: true,
        });
      }
    }

    const nextOversized: true | undefined = tooLarge ? true : undefined;
    if (closing) {
      if (tooLarge && !archived) {
        // Park instead of clearing `otSession`: clearing `materializeJobId` marks it parked so a
        // later wake schedules one job, and keeping `otSession` lets the next editor reopen the
        // full text instead of stranding it in component storage.
        const { materializeJobId: _cleared, ...rest } = session;
        await ctx.db.patch(doc._id, {
          otSession: { ...rest, materializedVersion, oversized: true },
        });
        return null;
      }
      // Edits the body cannot hold are not deleted with the session: the state stays for recovery.
      await close(tooLarge && version > materializedVersion);
      return null;
    }
    const jobId = await ctx.scheduler.runAfter(
      MATERIALIZE_INTERVAL_MS,
      internal.docsCollab.materializeOt,
      { docId, otEpoch },
    );
    // The row is patched only when something changed: every patch wakes every open `getDoc`.
    if (
      materializedVersion !== session.materializedVersion ||
      nextOversized !== session.oversized ||
      session.materializeJobId === undefined
    ) {
      const { oversized: _prevOversized, ...rest } = session;
      await ctx.db.patch(doc._id, {
        otSession: {
          ...rest,
          materializedVersion,
          materializeJobId: jobId,
          ...(nextOversized === true ? { oversized: true } : {}),
        },
      });
    }
    return null;
  },
});

/**
 * Writes the OT state of a doc into `bodies` now, as the calling member, and ends the session's
 * scheduled work. For a writer that is about to replace the doc's history (a draft `Publish`) or
 * move it to another scope: the OT component state is keyed by the old `otEpoch`, so anything not
 * materialized would be lost. Does nothing when no session is live.
 *
 * Fails cleanly, writing and pruning nothing, when the state cannot be read (`CONFLICT`
 * `OT_UNREADABLE`; `materializeOt` closes such a session on its next run, so a retry works) or is
 * over the body cap (`VALIDATION`), so a rejected flush never costs anyone's edits. `forPublish`
 * skips the revision and the links: the publish deletes the draft's revisions and rebuilds the links.
 * `maxBytes` is the largest text written: a split takes more than the body cap, because it cuts the
 * body down in the same mutation.
 */
export async function flushOtSession(
  ctx: MutationCtxLike,
  docId: string,
  options: { forPublish?: boolean; maxBytes?: number } = {},
): Promise<void> {
  const doc = await loadDoc(ctx, ctx.access, docId);
  const session = doc.otSession;
  if (session === undefined) return;
  let state: OtState;
  try {
    state = await readOtState(ctx, doc.id, session.epoch);
  } catch {
    throw appError("CONFLICT", "The live editing session cannot be read; try again shortly", {
      reason: "OT_UNREADABLE",
    });
  }
  if (state.version > session.materializedVersion) {
    // Steps are not rewritten on submit, so the state can hold a snapshot name a client typed:
    // neutralize it here exactly as `materializeOt` does.
    const json = neutralizeMentionLabels(state.doc.toJSON()) as unknown;
    const contentJson = JSON.stringify(json);
    if (
      new TextEncoder().encode(contentJson).byteLength > (options.maxBytes ?? MAX_BODY_BYTES_OT)
    ) {
      throw appError("VALIDATION", "This document is over the size limit. Make it smaller first.", {
        field: "content",
      });
    }
    await commitBody(
      ctx,
      { workspaceId: ctx.access.workspaceId, actor: ctx.access.actor },
      "doc",
      doc,
      {
        operationId: newLogicalId(),
        existing: await bodyOf(ctx, doc),
        contentJson,
        content: json,
        source: "ot_snapshot",
        // The move or publish that called this writes the doc row from its own copy, with the tags.
        projectInlineTags: false,
        ...(options.forPublish === true ? { recordRevision: false, rebuildLinks: false } : {}),
      },
    );
    // The guarded writer cannot attach another member's pending upload: a system job does.
    await ctx.scheduler.runAfter(0, internal.attachments.reconcileDoc, { docId: doc.id });
  } else {
    await advanceHeldHead(ctx, doc);
  }
  await ctx.scheduler.runAfter(0, internal.docsCollab.pruneOtEpoch, {
    docId: doc.id,
    otEpoch: session.epoch,
  });
}

/**
 * Refreshes `docLinks` as the member who last edited: link targets resolve through that member's
 * policy db, so a link to a row they cannot read stays dangling (the same rule `saveBody` has). If
 * that member cannot be resolved any more, the links keep their last value.
 */
async function refreshLinks(
  ctx: MutationCtx,
  doc: Doc<"docs">,
  memberId: string,
  content: unknown,
): Promise<void> {
  try {
    const member = await ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", memberId))
      .first();
    if (member === null) return;
    const guarded = await buildGuardedCtx(
      ctx,
      { tokenIdentifier: member.userId, email: "", name: null },
      doc.workspaceId,
    );
    await rebuildDocLinks(
      guarded,
      { workspaceId: doc.workspaceId, actor: guarded.access.actor },
      doc,
      content,
    );
  } catch (error) {
    console.error("materializeOt: the links were not refreshed", { error: String(error) });
  }
}

/** After a session closes: its OT state is no longer needed, `bodies.contentJson` is canonical. */
export const pruneOtEpoch = internalMutation({
  args: { docId: v.string(), otEpoch: v.number() },
  handler: async (ctx, { docId, otEpoch }): Promise<null> => {
    await ctx.runMutation(components.prosemirrorSync.lib.deleteDocument, {
      id: componentDocId(docId, otEpoch),
    });
    return null;
  },
});
