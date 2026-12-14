import { ProsemirrorSync } from "@convex-dev/prosemirror-sync";
import { mergeDocuments } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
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
  OT_COMPACT_EVERY_STEPS,
  OT_REVISION_EVERY_MS,
  requireMember,
  requireOtSession,
  SESSION_GRACE_MS,
  validateSnapshot,
  validateSteps,
} from "./lib/docOt";
import { appError } from "./lib/errors";
import {
  appendOperationWith,
  buildGuardedCtx,
  guardedMutation,
  guardedQuery,
  type Access,
} from "./lib/guard";
import { commitBody } from "./model/children";
import { rebuildDocLinks, recordDocRevision } from "./model/docBodies";
import { loadDoc } from "./model/docs";
import type { ReadCtx, WriteCtx } from "./model/shared";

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

async function bodyOf(
  ctx: { db: MutationCtxLike["db"] | MutationCtx["db"] },
  docId: string,
): Promise<Doc<"bodies"> | null> {
  return await ctx.db
    .query("bodies")
    .withIndex("by_root", (q) => q.eq("rootId", docId))
    .first();
}

type OtState = { doc: Node; version: number; snapshotVersion: number };

/**
 * The authoritative OT document: the latest snapshot plus every step after it. The component
 * returns at most 100 delta rows per `getSteps` call, so this reads until a call comes back empty
 * (`sync.getDoc` stops after one call and would silently drop the rest).
 */
async function readOtState(
  ctx: Pick<MutationCtx, "runQuery">,
  docId: string,
  otEpoch: number,
): Promise<OtState> {
  const id = componentDocId(docId, otEpoch);
  const snapshot = await ctx.runQuery(components.prosemirrorSync.lib.getSnapshot, { id });
  if (snapshot.content === null) throw new Error("The OT document has no snapshot");
  const transform = new Transform(editorSchema.nodeFromJSON(JSON.parse(snapshot.content)));
  let version = snapshot.version;
  for (;;) {
    const page = await ctx.runQuery(components.prosemirrorSync.lib.getSteps, { id, version });
    if (page.steps.length === 0) break;
    for (const step of page.steps) transform.step(Step.fromJSON(editorSchema, JSON.parse(step)));
    version = page.version;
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

export { extendSession as extendOtSession };

/**
 * Idempotent: the first editor of a doc seeds the OT state from the stored body and opens the
 * session; a second one gets the same `{ otEpoch, baseBodyRev }`. While the session is open
 * `saveBody` answers `OT_ACTIVE`.
 */
export const enterOt = guardedMutation({
  args: { docId: v.string() },
  handler: async (ctx, { docId }) => {
    const doc = await requireEditableDoc(ctx, docId);
    if (doc.otSession !== undefined) {
      await extendSession(ctx, { ...doc, otSession: doc.otSession });
      return { otEpoch: doc.otSession.epoch, baseBodyRev: doc.otSession.baseBodyRev };
    }
    const body = await bodyOf(ctx, doc.id);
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

export const submitSnapshot = guardedMutation({
  args: { ...epochArgs, version: v.number(), content: v.string() },
  handler: async (ctx, { docId, otEpoch, version, content }) => {
    const doc = await requireEditableDoc(ctx, docId);
    requireOtSession(doc, otEpoch);
    validateSnapshot(content);
    // A snapshot is a compaction of the log: at a version the log has reached, never ahead of it.
    await requireStepVersion(ctx, doc.id, otEpoch, version, 2);
    return await ctx.runMutation(components.prosemirrorSync.lib.submitSnapshot, {
      id: componentDocId(doc.id, otEpoch),
      version,
      content,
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
    if (result.status === "synced") await extendSession(ctx, live);
    return result;
  },
});

/**
 * An incoming whole-body write (a resolved offline merge, a draft `Publish`, an agent's `docs.update`) against
 * an OT session: three-way merge `(base, incoming, current OT doc)`, then `current -> merged`
 * applied through `prosemirrorSync.transform` in this one mutation, as the smallest block
 * replacement so editors' unconfirmed steps rebase over it. A conflict writes nothing.
 * `baseBodyRev` is the body revision the incoming content started from: the current body or a kept
 * `docRevisions` row.
 */
export const mergeIncoming = guardedMutation({
  args: {
    docId: v.string(),
    baseBodyRev: v.number(),
    content: v.any(),
    /** The text the caller merged against, used only when `baseBodyRev` is no longer kept. */
    baseContent: v.optional(v.any()),
  },
  handler: async (ctx, { docId, baseBodyRev, content, baseContent }) => {
    const doc = await requireEditableDoc(ctx, docId);
    return await mergeIntoOtSession(ctx, doc, {
      baseBodyRev,
      content,
      ...(baseContent === undefined ? {} : { baseContent }),
    });
  },
});

/**
 * The body of `mergeIncoming`, for a caller that has already proved write access to `doc`: a member
 * (`mergeIncoming`) or an agent (`agentDocs.updateDocForAgent`, Decision 12). Three-way merges
 * `(base, incoming, current OT doc)` and applies `current -> merged` through `sync.transform` in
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
  const body = await bodyOf(ctx, doc.id);
  let baseContent: unknown;
  if (body !== null && body.rev === baseBodyRev) baseContent = JSON.parse(body.contentJson);
  else if (baseBodyRev === 0) baseContent = EMPTY_DOC;
  else {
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
    if (payload !== null) baseContent = JSON.parse(payload.contentJson);
    else if (suppliedBase !== undefined) {
      // `bodies.rev` moves every 5 s while people type and only some revisions are kept: the
      // caller's own copy of the base is as good (the caller may write anything it can edit).
      baseContent = suppliedBase;
    } else {
      throw appError("CONFLICT", "The base revision is no longer kept", {
        reason: "BASE_UNAVAILABLE",
        currentRev: body?.rev ?? 0,
      });
    }
  }
  let incoming: Node;
  try {
    incoming = Node.fromJSON(editorSchema, content);
    incoming.check();
  } catch {
    throw appError("VALIDATION", "The content is not a valid document", { field: "content" });
  }
  if (new TextEncoder().encode(JSON.stringify(incoming.toJSON())).byteLength > MAX_BODY_BYTES_OT) {
    throw appError("VALIDATION", "The document is too large", { field: "content" });
  }
  let conflicts = 0;
  const merged = await sync.transform(
    ctx,
    componentDocId(doc.id, doc.otSession.epoch),
    editorSchema,
    (current) => {
      const result = mergeDocuments(baseContent, incoming.toJSON(), current.toJSON());
      if (result.status === "conflict") {
        conflicts = result.result.conflictCount;
        return null;
      }
      return docDiffTransform(current, Node.fromJSON(editorSchema, result.content));
    },
  );
  if (conflicts > 0) {
    throw appError("CONFLICT", "The changes overlap", { reason: "MERGE_CONFLICT", conflicts });
  }
  const mergedJson = merged.toJSON() as unknown;
  // Throwing rolls the whole mutation back, so an oversized merge is never written.
  if (new TextEncoder().encode(JSON.stringify(mergedJson)).byteLength > MAX_BODY_BYTES_OT) {
    throw appError("VALIDATION", "The merged document is too large", { field: "content" });
  }
  await extendSession(
    ctx,
    { ...doc, otSession: doc.otSession },
    { writer: ctx.access.actor.kind === "member" },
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
    const session = doc?.otSession;
    if (doc === null || session === undefined || session.epoch !== otEpoch) return null;
    const now = Date.now();
    // An archived doc takes no more live edits: this run is its last.
    const closing = now >= session.activeUntil || doc.archivedAt !== undefined;
    /** `keepState` leaves the OT state in the component, so edits that could not be written survive. */
    const close = async (keepState = false) => {
      await ctx.db.patch(doc._id, { otSession: undefined });
      if (!keepState) {
        await ctx.scheduler.runAfter(0, internal.docsCollab.pruneOtEpoch, { docId, otEpoch });
      }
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
      await close(true);
      return null;
    }
    const { version } = state;
    const json = state.doc.toJSON() as unknown;

    let materializedVersion = session.materializedVersion;
    const contentJson = JSON.stringify(json);
    const tooLarge = new TextEncoder().encode(contentJson).byteLength > MAX_BODY_BYTES_OT;
    if (tooLarge) {
      console.error("materializeOt: the document is over the body size cap, not written", {
        docId,
        otEpoch,
        bytes: contentJson.length,
      });
    }
    const existing = await bodyOf(ctx, docId);
    const actor = { kind: "member", id: session.lastEditorId } as const;
    const latest = await ctx.db
      .query("docRevisions")
      .withIndex("by_root_epoch_rev", (q) => q.eq("rootId", docId))
      .order("desc")
      .first();
    if (version > materializedVersion && !tooLarge) {
      const recordRevision =
        closing || latest === null || now - latest.createdAt >= OT_REVISION_EVERY_MS;
      await commitBody(
        {
          db: ctx.db,
          sys: {
            appendOperation: (op) =>
              appendOperationWith(ctx.db, doc.workspaceId, actor, { ...op, source: "app" }),
          },
        },
        { workspaceId: doc.workspaceId, actor },
        "doc",
        doc,
        {
          operationId: crypto.randomUUID(),
          existing,
          contentJson,
          content: json,
          source: "ot_snapshot",
          recordRevision,
          rebuildLinks: false,
        },
      );
      materializedVersion = version;
      await refreshLinks(ctx, doc, session.lastEditorId, json);
    } else if (
      closing &&
      existing !== null &&
      (latest === null || latest.bodyRev !== existing.rev)
    ) {
      // Everything was materialized on earlier runs without a revision: the session's end keeps one.
      await recordDocRevision(ctx, { workspaceId: doc.workspaceId, actor }, doc, {
        rev: existing.rev,
        contentJson: existing.contentJson,
        source: "ot_snapshot",
      });
    }
    // Bound the replay cost of the next read: the log past the latest snapshot stays short.
    if (!closing && version - state.snapshotVersion >= OT_COMPACT_EVERY_STEPS) {
      await ctx.runMutation(components.prosemirrorSync.lib.submitSnapshot, {
        id: componentDocId(docId, otEpoch),
        version,
        content: contentJson,
        pruneSnapshots: true,
      });
    }

    if (closing) {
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
    if (materializedVersion !== session.materializedVersion) {
      await ctx.db.patch(doc._id, {
        otSession: { ...session, materializedVersion, materializeJobId: jobId },
      });
    }
    return null;
  },
});

/**
 * Writes the OT state of a doc into `bodies` now, as the calling member, and ends the session's
 * scheduled work. For a writer that is about to replace the doc's history (a draft `Publish`): the
 * OT component state is keyed by the old `otEpoch`, so anything not materialized would be lost.
 * Does nothing when no session is live.
 */
export async function flushOtSession(ctx: MutationCtxLike, docId: string): Promise<void> {
  const doc = await loadDoc(ctx, ctx.access, docId);
  const session = doc.otSession;
  if (session === undefined) return;
  const state = await readOtState(ctx, doc.id, session.epoch);
  if (state.version > session.materializedVersion) {
    const json = state.doc.toJSON() as unknown;
    await commitBody(
      ctx,
      { workspaceId: ctx.access.workspaceId, actor: ctx.access.actor },
      "doc",
      doc,
      {
        operationId: newLogicalId(),
        existing: await bodyOf(ctx, doc.id),
        contentJson: JSON.stringify(json),
        content: json,
        source: "ot_snapshot",
      },
    );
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
