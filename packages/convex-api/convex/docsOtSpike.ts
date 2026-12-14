import { ProsemirrorSync } from "@convex-dev/prosemirror-sync";
import { editorSchema } from "@rumik/markdown/schema";
import { Node } from "@tiptap/pm/model";
import { Transform } from "@tiptap/pm/transform";
import { v } from "convex/values";
import { components, internal } from "./_generated/api";
import {
  componentDocId,
  loadSpikeRow,
  MATERIALIZE_DELAY_MS,
  requireSpikeEnabled,
  SESSION_GRACE_MS,
  spikeDocKey,
} from "./lib/docOtSpike";
import { appError } from "./lib/errors";
import { guardedMutation, guardedQuery } from "./lib/guard";
import { spikeMergeBlocks, type PmBlock } from "./lib/spikeBlockMerge";

// Layer 7.0 spike: the server-owned solo <-> OT handover and the three-way `transform` of Layer 7.4,
// on a throwaway `docOtSpike` row. Replaced by `docs` + `bodies:saveBody` in 7.1 and 7.4.

const sync = new ProsemirrorSync(components.prosemirrorSync);
const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

export const getSpikeDoc = guardedQuery({
  args: { docId: v.string() },
  handler: async (ctx, { docId }) => {
    requireSpikeEnabled(ctx.access);
    const row = await loadSpikeRow(ctx, spikeDocKey(ctx.access, docId));
    if (row === null) return null;
    return {
      contentJson: row.contentJson,
      rev: row.rev,
      otEpoch: row.otEpoch,
      otActive: row.otSession !== undefined,
      materializedVersion: row.materializedVersion,
    };
  },
});

export const seedSpikeDoc = guardedMutation({
  args: { docId: v.string(), contentJson: v.optional(v.string()) },
  handler: async (ctx, { docId, contentJson }) => {
    requireSpikeEnabled(ctx.access);
    const docKey = spikeDocKey(ctx.access, docId);
    if ((await loadSpikeRow(ctx, docKey)) !== null) throw appError("CONFLICT", "Already seeded");
    await ctx.sys.db.insert("docOtSpike", {
      workspaceId: ctx.access.workspaceId,
      docKey,
      contentJson: contentJson ?? JSON.stringify(EMPTY_DOC),
      rev: 1,
      materializedVersion: 0,
      otEpoch: 0,
      updatedAt: Date.now(),
    });
    return { rev: 1 };
  },
});

/** The solo tier: `baseRev` optimistic lock, refused while an OT session owns the document. */
export const spikeSaveBody = guardedMutation({
  args: { docId: v.string(), baseRev: v.number(), contentJson: v.string() },
  handler: async (ctx, { docId, baseRev, contentJson }) => {
    requireSpikeEnabled(ctx.access);
    const row = await loadSpikeRow(ctx, spikeDocKey(ctx.access, docId));
    if (row === null) throw appError("NOT_FOUND", "Document not found");
    if (row.otSession !== undefined) {
      throw appError("CONFLICT", "An OT session owns this document", {
        reason: "OT_ACTIVE",
        otEpoch: row.otEpoch,
        baseBodyRev: row.otSession.baseBodyRev,
      });
    }
    if (row.rev !== baseRev) {
      throw appError("CONFLICT", "Stale baseRev", { reason: "STALE_REV", rev: row.rev });
    }
    await ctx.sys.db.patch(row._id, { contentJson, rev: row.rev + 1, updatedAt: Date.now() });
    return { rev: row.rev + 1 };
  },
});

/** Idempotent: a second editor joining a live session gets the same `{ otEpoch, baseBodyRev }`. */
export const enterOt = guardedMutation({
  args: { docId: v.string() },
  handler: async (ctx, { docId }) => {
    requireSpikeEnabled(ctx.access);
    const docKey = spikeDocKey(ctx.access, docId);
    const row = await loadSpikeRow(ctx, docKey);
    if (row === null) throw appError("NOT_FOUND", "Document not found");
    if (row.otSession !== undefined) {
      return { otEpoch: row.otEpoch, baseBodyRev: row.otSession.baseBodyRev };
    }
    const otEpoch = row.otEpoch + 1;
    // The component's first snapshot is version 1 (`ProsemirrorSync.create`), not 0.
    await sync.create(ctx, componentDocId(docKey, otEpoch), JSON.parse(row.contentJson));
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
      otEpoch,
      materializedVersion: 1,
      otSession: {
        baseBodyRev: row.rev,
        activeUntil: Date.now() + SESSION_GRACE_MS,
        jobId,
      },
    });
    return { otEpoch, baseBodyRev: row.rev };
  },
});

const blocksOf = (json: string): PmBlock[] =>
  ((JSON.parse(json) as { content?: PmBlock[] }).content ?? []) as PmBlock[];

/**
 * A draft `Publish` or an agent write against a live OT session: three-way merge
 * `(base, incoming, current OT doc)`, then apply `current -> merged` through
 * `prosemirrorSync.transform` in this one mutation. A conflict returns `CONFLICT` and writes nothing.
 * The replacement step is coarse (whole content); 7.4 diffs by block.
 */
export const spikeMergeIncoming = guardedMutation({
  args: { docId: v.string(), baseJson: v.string(), incomingJson: v.string() },
  handler: async (ctx, { docId, baseJson, incomingJson }) => {
    requireSpikeEnabled(ctx.access);
    const docKey = spikeDocKey(ctx.access, docId);
    const row = await loadSpikeRow(ctx, docKey);
    if (row === null) throw appError("NOT_FOUND", "Document not found");
    if (row.otSession === undefined)
      throw appError("CONFLICT", "No OT session", { reason: "OT_INACTIVE" });
    let conflicts: number[] = [];
    const merged = await sync.transform(
      ctx,
      componentDocId(docKey, row.otEpoch),
      editorSchema,
      (current) => {
        const result = spikeMergeBlocks(
          blocksOf(baseJson),
          blocksOf(incomingJson),
          blocksOf(JSON.stringify(current.toJSON())),
        );
        if (result.status === "conflict") {
          conflicts = result.indexes;
          return null;
        }
        const next = Node.fromJSON(editorSchema, { type: "doc", content: result.blocks });
        if (next.eq(current)) return null;
        const tr = new Transform(current);
        tr.replaceWith(0, current.content.size, next.content);
        return tr;
      },
    );
    if (conflicts.length > 0) {
      throw appError("CONFLICT", "Merge conflict", { reason: "MERGE_CONFLICT", blocks: conflicts });
    }
    return { contentJson: JSON.stringify(merged.toJSON()) };
  },
});
