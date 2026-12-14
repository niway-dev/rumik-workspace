import { ProsemirrorSync } from "@convex-dev/prosemirror-sync";
import { editorSchema } from "@rumik/markdown/schema";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import {
  componentDocId,
  MATERIALIZE_DELAY_MS,
  requireOtSession,
  requireSpikeEnabled,
  SESSION_GRACE_MS,
  spikeDocKey,
} from "./lib/docOtSpike";
import { guardedMutation, guardedQuery } from "./lib/guard";

// Layer 7.0 spike of the Layer 7.4 collaboration surface. The five guarded functions below are the
// whole client-facing API of `components.prosemirrorSync.lib`: the client passes `workspaceId`
// (added by the guard), `docId` and the `otEpoch` it entered with; the component's own document id
// is derived on the server. `submitSteps` also extends the session and reschedules
// `materializeOt`, so nothing depends on a client staying alive.

const sync = new ProsemirrorSync(components.prosemirrorSync);
const epochArgs = { docId: v.string(), otEpoch: v.number() };

export const getSnapshot = guardedQuery({
  args: { ...epochArgs, version: v.optional(v.number()) },
  handler: async (ctx, { docId, otEpoch, version }) => {
    requireSpikeEnabled(ctx.access);
    const docKey = spikeDocKey(ctx.access, docId);
    await requireOtSession(ctx, docKey, otEpoch);
    return await ctx.runQuery(components.prosemirrorSync.lib.getSnapshot, {
      id: componentDocId(docKey, otEpoch),
      ...(version === undefined ? {} : { version }),
    });
  },
});

export const latestVersion = guardedQuery({
  args: epochArgs,
  handler: async (ctx, { docId, otEpoch }) => {
    requireSpikeEnabled(ctx.access);
    const docKey = spikeDocKey(ctx.access, docId);
    await requireOtSession(ctx, docKey, otEpoch);
    return await ctx.runQuery(components.prosemirrorSync.lib.latestVersion, {
      id: componentDocId(docKey, otEpoch),
    });
  },
});

export const getSteps = guardedQuery({
  args: { ...epochArgs, version: v.number() },
  handler: async (ctx, { docId, otEpoch, version }) => {
    requireSpikeEnabled(ctx.access);
    const docKey = spikeDocKey(ctx.access, docId);
    await requireOtSession(ctx, docKey, otEpoch);
    return await ctx.runQuery(components.prosemirrorSync.lib.getSteps, {
      id: componentDocId(docKey, otEpoch),
      version,
    });
  },
});

export const submitSnapshot = guardedMutation({
  args: { ...epochArgs, version: v.number(), content: v.string() },
  handler: async (ctx, { docId, otEpoch, version, content }) => {
    requireSpikeEnabled(ctx.access);
    const docKey = spikeDocKey(ctx.access, docId);
    await requireOtSession(ctx, docKey, otEpoch);
    return await ctx.runMutation(components.prosemirrorSync.lib.submitSnapshot, {
      id: componentDocId(docKey, otEpoch),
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
    requireSpikeEnabled(ctx.access);
    const docKey = spikeDocKey(ctx.access, docId);
    const row = await requireOtSession(ctx, docKey, otEpoch);
    const result = await ctx.runMutation(components.prosemirrorSync.lib.submitSteps, {
      id: componentDocId(docKey, otEpoch),
      version,
      clientId,
      steps,
    });
    if (result.status !== "synced") return result;
    if (row.otSession.jobId !== undefined) await ctx.scheduler.cancel(row.otSession.jobId);
    const now = Date.now();
    const jobId = await ctx.scheduler.runAfter(
      MATERIALIZE_DELAY_MS,
      internal.docsCollab.materializeOt,
      {
        workspaceId: ctx.access.workspaceId,
        docKey,
        otEpoch,
      },
    );
    await ctx.sys.db.patch(row._id, {
      otSession: { ...row.otSession, activeUntil: now + SESSION_GRACE_MS, jobId },
    });
    return result;
  },
});

/**
 * 5 s after the last step: read the authoritative OT state on the server with the shared editor
 * schema, write `contentJson` (`rev + 1`), and close the session once its grace window has passed.
 * Internal, no guard and no `ctx.auth`: the system is the actor, like `leases.expire`.
 */
export const materializeOt = internalMutation({
  args: { workspaceId: v.string(), docKey: v.string(), otEpoch: v.number() },
  handler: async (ctx, { workspaceId, docKey, otEpoch }): Promise<null> => {
    const row = await ctx.db
      .query("docOtSpike")
      .withIndex("by_doc", (q) => q.eq("workspaceId", workspaceId).eq("docKey", docKey))
      .first();
    if (row === null || row.otSession === undefined || row.otEpoch !== otEpoch) return null;
    const now = Date.now();
    const { version, doc } = await sync.getDoc(ctx, componentDocId(docKey, otEpoch), editorSchema);
    const changed = version > row.materializedVersion;
    const closing = now >= row.otSession.activeUntil;
    if (closing) {
      await ctx.db.patch(row._id, {
        ...(changed
          ? {
              contentJson: JSON.stringify(doc.toJSON()),
              rev: row.rev + 1,
              materializedVersion: version,
            }
          : {}),
        otSession: undefined,
        updatedAt: now,
      });
      return null;
    }
    // Still inside the grace window: write what is there and check again when it ends.
    const jobId = await ctx.scheduler.runAt(
      row.otSession.activeUntil,
      internal.docsCollab.materializeOt,
      {
        workspaceId,
        docKey,
        otEpoch,
      },
    );
    await ctx.db.patch(row._id, {
      ...(changed
        ? {
            contentJson: JSON.stringify(doc.toJSON()),
            rev: row.rev + 1,
            materializedVersion: version,
          }
        : {}),
      otSession: { ...row.otSession, jobId },
      updatedAt: now,
    });
    return null;
  },
});
