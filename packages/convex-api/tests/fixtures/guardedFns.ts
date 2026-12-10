import { v } from "convex/values";
import {
  guardedMutation,
  guardedQuery,
  identityMutation,
  identityQuery,
} from "../../convex/lib/guard";

// Registered through the real wrappers and mounted by the tests as the module `guardFixture`
// (see `newFixtureTest` in `guard.test.ts`). It lives outside `convex/` so it never ships and the
// 07b coverage test never sees it.

export const wsQuery = guardedQuery({
  args: { note: v.optional(v.string()) },
  handler: async (ctx, args) => ({
    argKeys: Object.keys(args).sort(),
    workspaceId: ctx.access.workspaceId,
    memberId: ctx.access.member.id,
    dbHasInsert: "insert" in ctx.db,
    ctxKeys: Object.keys(ctx).sort(),
    sysKeys: Object.keys(ctx.sys).sort(),
  }),
});

export const wsMutation = guardedMutation({
  args: { note: v.optional(v.string()) },
  handler: async (ctx, args) => ({
    argKeys: Object.keys(args).sort(),
    dbHasInsert: "insert" in ctx.db,
    sysKeys: Object.keys(ctx.sys).sort(),
    // Through the wrapped db a plain member may not write `teams`: the denial reaches the caller.
    teamCount: (await ctx.db.query("teams").collect()).length,
  }),
});

export const idQuery = identityQuery({
  args: {},
  handler: async (ctx) => ({
    identity: ctx.identity,
    // The raw db: a table the guarded ctx would deny.
    invitations: (await ctx.db.query("invitations").collect()).length,
  }),
});

export const idMutation = identityMutation({
  args: {},
  handler: async (ctx) => ({ email: ctx.identity.email, dbHasInsert: "insert" in ctx.db }),
});
