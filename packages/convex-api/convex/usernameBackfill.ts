import { scopeKey } from "@rumik/domain/scope";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { appendOperationWith } from "./lib/guard";
import { freeUsername } from "./lib/usernames";
import { findActiveWorkspace } from "./lib/workspaceState";

// See docs/features/workspace-and-teams.md

const BATCH_SIZE = 50;

// Keep one member per transaction: docs/features/workspace-and-teams.md
export const fillUsername = internalMutation({
  args: { memberId: v.string() },
  handler: async (ctx, args): Promise<"filled" | "skipped"> => {
    const member = await ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", args.memberId))
      .first();
    if (member === null || member.username !== undefined || member.status === "removed") {
      return "skipped";
    }
    if ((await findActiveWorkspace(ctx.db, member.workspaceId)) === null) return "skipped";

    const username = await freeUsername(ctx.db, member.workspaceId, member.displayName);
    const rev = member.rev + 1;
    await ctx.db.patch(member._id, { username, rev, updatedAt: Date.now() });
    await appendOperationWith(
      ctx.db,
      member.workspaceId,
      { kind: "system", id: "system" },
      {
        operationId: `username-backfill:${member.id}`,
        source: "system",
        kind: "update",
        scopeKey: scopeKey.ws(),
        rootKind: "member",
        rootId: member.id,
        rootRev: rev,
        entityKind: "member",
        entityId: member.id,
        patch: { username },
      },
    );
    return "filled";
  },
});

export const fillUsernames = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, args): Promise<{ scheduled: number }> => {
    const page = await ctx.db
      .query("members")
      .paginate({ numItems: BATCH_SIZE, cursor: args.cursor ?? null });
    const missing = page.page.filter(
      (member) => member.username === undefined && member.status !== "removed",
    );
    for (const member of missing) {
      await ctx.scheduler.runAfter(0, internal.usernameBackfill.fillUsername, {
        memberId: member.id,
      });
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.usernameBackfill.fillUsernames, {
        cursor: page.continueCursor,
      });
    }
    return { scheduled: missing.length };
  },
});
