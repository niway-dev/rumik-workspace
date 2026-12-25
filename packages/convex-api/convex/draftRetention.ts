import { CLOSED_DRAFT_RETENTION_MS } from "@rumik/domain/docs";
import type { GenericDatabaseReader } from "convex/server";
import { getDocumentSize, v, type Infer, type Value } from "convex/values";
import { internal } from "./_generated/api";
import type { DataModel, Doc } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery } from "./_generated/server";
import { holdsDraftText, withoutDraftText } from "./lib/draftText";

// Deletes what a draft closed 7 days ago still holds
// (docs/specs/2026-12-24-changeset-retention-design.md, "The cleanup job"): its ops, its safety
// versions and the text in its feed entries. The `changesets` and `operations` rows stay.
//
// NOT SCHEDULED. Nothing runs `pruneClosedDrafts` until a cron entry is added; see
// docs/features/docs-bank.md, "Closed draft cleanup", for the steps that come first.

/** One pass stops at whichever it reaches first. A write reads its row again, which also counts. */
const BATCH_BYTES = 4 * 1024 * 1024;
const BATCH_ROWS = 200;

const CLOSED_STATUSES = ["published", "discarded"] as const;
type ClosedStatus = (typeof CLOSED_STATUSES)[number];
type Changeset = Doc<"changesets">;
type Db = GenericDatabaseReader<DataModel>;

type Amount = { rows: number; bytes: number };
export type RetentionTally = {
  changesets: { published: number; discarded: number };
  changesetOps: Amount;
  docDraftVersions: Amount;
  docDraftVersionBodies: Amount;
  /** Rows that stay; `bytes` is what emptying their text frees. */
  feedEntriesEmptied: Amount;
};

const newTally = (): RetentionTally => ({
  changesets: { published: 0, discarded: 0 },
  changesetOps: { rows: 0, bytes: 0 },
  docDraftVersions: { rows: 0, bytes: 0 },
  docDraftVersionBodies: { rows: 0, bytes: 0 },
  feedEntriesEmptied: { rows: 0, bytes: 0 },
});

function addTally(total: RetentionTally, page: RetentionTally): void {
  for (const status of CLOSED_STATUSES) total.changesets[status] += page.changesets[status];
  for (const key of [
    "changesetOps",
    "docDraftVersions",
    "docDraftVersionBodies",
    "feedEntriesEmptied",
  ] as const) {
    total[key].rows += page[key].rows;
    total[key].bytes += page[key].bytes;
  }
}

const sizeOf = (row: object): number => getDocumentSize(row as Record<string, Value>);

function newBudget() {
  let bytes = 0;
  let rows = 0;
  return {
    read(row: object) {
      rows += 1;
      bytes += sizeOf(row);
    },
    reread(row: object) {
      bytes += sizeOf(row);
    },
    spent: () => bytes >= BATCH_BYTES || rows >= BATCH_ROWS,
  };
}
type Budget = ReturnType<typeof newBudget>;

type Removal =
  | { table: "changesetOps"; row: Doc<"changesetOps"> }
  | { table: "docDraftVersions"; row: Doc<"docDraftVersions"> }
  | { table: "docDraftVersionBodies"; row: Doc<"docDraftVersionBodies"> }
  | { table: "operations"; row: Doc<"operations">; patch: Record<string, unknown> };

/** The last op `seq`, version `_creationTime` and feed `rootRev` a walk of one changeset handled. */
const progressValidator = v.object({ seq: v.number(), version: v.number(), rev: v.number() });
type Progress = Infer<typeof progressValidator>;
const START: Progress = { seq: 0, version: 0, rev: 0 };

/**
 * Visits what one closed draft still holds past `from`, one row at a time, until the budget is
 * spent: counts it in `tally` and hands it to `remove`, which the count leaves out. Returns where
 * to go on, or `null` when nothing is left.
 */
async function walkDetail(
  db: Db,
  changeset: Changeset,
  from: Progress,
  budget: Budget,
  tally: RetentionTally,
  remove?: (removal: Removal) => Promise<void>,
): Promise<Progress | null> {
  const at = { ...from };
  const take = async (removal: Removal) => {
    const amount = removal.table === "operations" ? tally.feedEntriesEmptied : tally[removal.table];
    amount.rows += 1;
    amount.bytes +=
      removal.table === "operations"
        ? sizeOf(removal.row) - sizeOf({ ...removal.row, patch: removal.patch })
        : sizeOf(removal.row);
    await remove?.(removal);
  };

  for await (const row of db
    .query("changesetOps")
    .withIndex("by_changeset_seq", (q) => q.eq("changesetId", changeset.id).gt("seq", at.seq))) {
    budget.read(row);
    await take({ table: "changesetOps", row });
    at.seq = row.seq;
    if (budget.spent()) return at;
  }

  // At most 5 checkpoints and 1 discarded mark, without their texts.
  const versions = await db
    .query("docDraftVersions")
    .withIndex("by_changeset_kind", (q) => q.eq("changesetId", changeset.id))
    .collect();
  for (const version of versions) budget.read(version);
  for (const row of versions.sort((a, b) => a._creationTime - b._creationTime)) {
    if (row._creationTime <= at.version) continue;
    const body = await db
      .query("docDraftVersionBodies")
      .withIndex("by_version", (q) => q.eq("versionId", row.id))
      .first();
    if (body !== null) {
      budget.read(body);
      await take({ table: "docDraftVersionBodies", row: body });
    }
    await take({ table: "docDraftVersions", row });
    at.version = row._creationTime;
    if (budget.spent()) return at;
  }

  // Only `update` entries carry an op. There is one per autosave, so they are never collected.
  for await (const row of db
    .query("operations")
    .withIndex("by_ws_root_kind_rev", (q) =>
      q
        .eq("workspaceId", changeset.workspaceId)
        .eq("rootId", changeset.id)
        .eq("rootKind", "changeset")
        .eq("kind", "update")
        .gt("rootRev", at.rev),
    )) {
    budget.read(row);
    if (row.entityKind === "changesetOp" && holdsDraftText(row.patch)) {
      await take({ table: "operations", row, patch: withoutDraftText(row.patch) });
    }
    at.rev = row.rootRev!;
    if (budget.spent()) return at;
  }
  return null;
}

/** Closed at or before `cutoff` (a closed changeset refuses writes) and not yet cleaned. */
const isPrunable = (changeset: Changeset, cutoff: number) =>
  changeset.status !== "open" &&
  changeset.detailPrunedAt === undefined &&
  changeset.updatedAt <= cutoff;

type After = { status: ClosedStatus; updatedAt: number; creationTime: number };

/** The first prunable changeset past `after`, by status and then closing time. */
async function nextPrunable(db: Db, cutoff: number, after?: After): Promise<Changeset | null> {
  const first = after === undefined ? 0 : CLOSED_STATUSES.indexOf(after.status);
  for (const status of CLOSED_STATUSES.slice(first)) {
    const past = after?.status === status ? after : undefined;
    if (past !== undefined) {
      const tie = await db
        .query("changesets")
        .withIndex("by_pruned_status_updated", (q) =>
          q
            .eq("detailPrunedAt", undefined)
            .eq("status", status)
            .eq("updatedAt", past.updatedAt)
            .gt("_creationTime", past.creationTime),
        )
        .first();
      if (tie !== null) return tie;
    }
    const row = await db
      .query("changesets")
      .withIndex("by_pruned_status_updated", (q) =>
        q
          .eq("detailPrunedAt", undefined)
          .eq("status", status)
          .gt("updatedAt", past?.updatedAt ?? 0)
          .lte("updatedAt", cutoff),
      )
      .first();
    if (row !== null) return row;
  }
  return null;
}

/**
 * One batch of the cleanup, scheduling the next one while there is more. A changeset is marked
 * `detailPrunedAt` only once nothing is left, so a chain that stops is picked up by the next call.
 * `resume` only spares the next pass the feed entries already emptied.
 */
export const pruneClosedDrafts = internalMutation({
  args: { resume: v.optional(v.object({ changesetId: v.id("changesets"), rev: v.number() })) },
  handler: async (ctx, args): Promise<RetentionTally & { more: boolean }> => {
    const now = Date.now();
    const cutoff = now - CLOSED_DRAFT_RETENTION_MS;
    const budget = newBudget();
    const tally = newTally();
    let resume = args.resume;
    let next: typeof resume;
    let more = false;

    for (;;) {
      if (budget.spent()) {
        more = true;
        break;
      }
      let changeset: Changeset | null = null;
      let from = START;
      if (resume !== undefined) {
        const row = await ctx.db.get(resume.changesetId);
        if (row !== null && isPrunable(row, cutoff)) {
          changeset = row;
          from = { ...START, rev: resume.rev };
        }
        resume = undefined;
      }
      changeset ??= await nextPrunable(ctx.db, cutoff);
      if (changeset === null) break;
      budget.read(changeset);

      // A retried publish answers from these once the ops are gone, so they are saved in the same
      // transaction that deletes them.
      const refs: NonNullable<Changeset["publishedRefs"]> = [];
      const published = changeset.status === "published";
      const left = await walkDetail(ctx.db, changeset, from, budget, tally, async (removal) => {
        budget.reread(removal.row);
        if (removal.table === "operations") {
          await ctx.db.patch(removal.row._id, { patch: removal.patch });
          return;
        }
        if (published && removal.table === "changesetOps") {
          const { seq, targetKind, targetId } = removal.row;
          refs.push({ seq, targetKind, targetId });
        }
        await ctx.db.delete(removal.row._id);
      });

      if (refs.length > 0 || left === null) {
        budget.reread(changeset);
        // `updatedAt` and `rev` stay: this is not a change any device has to see.
        await ctx.db.patch(changeset._id, {
          ...(refs.length === 0
            ? {}
            : { publishedRefs: [...(changeset.publishedRefs ?? []), ...refs] }),
          ...(left === null ? { detailPrunedAt: now } : {}),
        });
      }
      if (left !== null) {
        next = { changesetId: changeset._id, rev: left.rev };
        more = true;
        break;
      }
      tally.changesets[changeset.status as ClosedStatus] += 1;
    }

    if (more) {
      await ctx.scheduler.runAfter(
        0,
        internal.draftRetention.pruneClosedDrafts,
        next === undefined ? {} : { resume: next },
      );
    }
    return { ...tally, more };
  },
});

const cursorValidator = v.object({
  status: v.union(v.literal("published"), v.literal("discarded")),
  updatedAt: v.number(),
  creationTime: v.number(),
  changesetId: v.id("changesets"),
  /** Set while the changeset above is only partly counted. */
  progress: v.optional(progressValidator),
});
type Cursor = Infer<typeof cursorValidator>;
type CountPage = { tally: RetentionTally; next: Cursor | null };

/** One page of what `pruneClosedDrafts` would delete for drafts closed at or before `cutoff`. */
export const countPrunableDraftsPage = internalQuery({
  args: { cutoff: v.number(), cursor: v.union(cursorValidator, v.null()) },
  handler: async (ctx, { cutoff, cursor }): Promise<CountPage> => {
    const budget = newBudget();
    const tally = newTally();
    let position = cursor;
    for (;;) {
      if (budget.spent()) return { tally, next: position };
      let changeset: Changeset | null;
      let from = START;
      if (position?.progress !== undefined) {
        const { progress, ...done } = position;
        changeset = await ctx.db.get(position.changesetId);
        from = progress;
        if (changeset === null || !isPrunable(changeset, cutoff)) {
          position = done;
          continue;
        }
      } else {
        changeset = await nextPrunable(ctx.db, cutoff, position ?? undefined);
      }
      if (changeset === null) return { tally, next: null };
      budget.read(changeset);
      const left = await walkDetail(ctx.db, changeset, from, budget, tally);
      const status = changeset.status as ClosedStatus;
      position = {
        status,
        updatedAt: changeset.updatedAt,
        creationTime: changeset._creationTime,
        changesetId: changeset._id,
        ...(left === null ? {} : { progress: left }),
      };
      if (left !== null) return { tally, next: position };
      tally.changesets[status] += 1;
    }
  },
});

/**
 * The read-only count an owner runs before enabling the cleanup: every page of
 * `countPrunableDraftsPage` added up. It writes nothing.
 */
export const countPrunableDrafts = internalAction({
  args: {},
  handler: async (ctx): Promise<RetentionTally & { closedBefore: string }> => {
    const cutoff = Date.now() - CLOSED_DRAFT_RETENTION_MS;
    const total = newTally();
    let cursor: Cursor | null = null;
    do {
      const page: CountPage = await ctx.runQuery(internal.draftRetention.countPrunableDraftsPage, {
        cutoff,
        cursor,
      });
      addTally(total, page.tally);
      cursor = page.next;
    } while (cursor !== null);
    return { closedBefore: new Date(cutoff).toISOString(), ...total };
  },
});
