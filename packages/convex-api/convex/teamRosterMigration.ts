import { scopeKey } from "@rumik/domain/scope";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { appendOperationWith } from "./lib/guard";
import { toLogicalRow } from "./lib/rootKinds";
import { findActiveWorkspace } from "./lib/workspaceState";

/**
 * The one-shot move of every `teamMembers` row from `team:<teamId>` to `ws`, so that a team's roster
 * is readable by the whole workspace (the workspace and team pages design, decision 2). Internal
 * only: an operator runs it right after deploying the writers that already write in `ws`:
 *
 *   convex run teamRosterMigration:moveTeamMembersToWs
 *
 * It is safe to run again and to run while the app is in use: a row already in `ws` is skipped.
 */

const BATCH_SIZE = 50;

/**
 * Moves one row, in one transaction, as `moveDoc` moves a doc between scopes: raise `rev`, patch
 * `scopeKey`, then append an `exit` in the old scope and an `enter` in `ws` that carries the full
 * logical row (`archivedAt` included). Both operations have a fixed id, so a retry that somehow
 * reached the append would be refused instead of duplicating the move. No body: a roster row has
 * none, so there is no pointer. `updatedAt` stays: the move is not an edit.
 */
export const moveTeamMemberToWs = internalMutation({
  args: { rowId: v.string() },
  handler: async (ctx, args): Promise<"moved" | "skipped"> => {
    const row = await ctx.db
      .query("teamMembers")
      .withIndex("by_logical_id", (q) => q.eq("id", args.rowId))
      .first();
    if (row === null || row.scopeKey === scopeKey.ws()) return "skipped";
    if ((await findActiveWorkspace(ctx.db, row.workspaceId)) === null) return "skipped";

    const fromScope = row.scopeKey as ReturnType<typeof scopeKey.team>;
    const rev = row.rev + 1;
    await ctx.db.patch(row._id, { scopeKey: scopeKey.ws(), rev });
    const after = { ...row, scopeKey: scopeKey.ws(), rev };

    const actor = { kind: "system", id: "system" } as const;
    const common = {
      source: "system" as const,
      rootKind: "teamMember" as const,
      rootId: row.id,
      rootRev: rev,
      entityKind: "teamMember",
      entityId: row.id,
      fromScopeKey: fromScope,
    };
    await appendOperationWith(ctx.db, row.workspaceId, actor, {
      ...common,
      operationId: `roster-to-ws:${row.id}:exit`,
      kind: "exit",
      scopeKey: fromScope,
      patch: {},
    });
    await appendOperationWith(ctx.db, row.workspaceId, actor, {
      ...common,
      operationId: `roster-to-ws:${row.id}:enter`,
      kind: "enter",
      scopeKey: scopeKey.ws(),
      patch: toLogicalRow("teamMembers", after),
    });
    return "moved";
  },
});

/**
 * Schedules `moveTeamMemberToWs` for every row not yet in `ws`, a page at a time, then schedules
 * itself for the next page. Each row is its own transaction.
 */
export const moveTeamMembersToWs = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args): Promise<{ scheduled: number }> => {
    const page = await ctx.db
      .query("teamMembers")
      .filter((q) => q.neq(q.field("scopeKey"), scopeKey.ws()))
      .paginate({ numItems: BATCH_SIZE, cursor: args.cursor ?? null });
    for (const row of page.page) {
      await ctx.scheduler.runAfter(0, internal.teamRosterMigration.moveTeamMemberToWs, {
        rowId: row.id,
      });
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.teamRosterMigration.moveTeamMembersToWs, {
        cursor: page.continueCursor,
      });
    }
    return { scheduled: page.page.length };
  },
});
