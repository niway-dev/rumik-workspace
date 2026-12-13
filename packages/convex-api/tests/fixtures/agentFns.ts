import { v } from "convex/values";
import { agentMutation, agentQuery } from "../../convex/lib/agentGuard";

// Mounted by `agentAccess.test.ts` as the module `agentFixture`; outside `convex/` so it never ships.

export const whoQuery = agentQuery({
  args: { note: v.optional(v.string()) },
  handler: async (ctx, args) => ({
    argKeys: Object.keys(args).sort(),
    actor: ctx.access.actor,
    onBehalfOf: ctx.access.onBehalfOf ?? null,
    source: ctx.access.source ?? null,
    dbHasInsert: "insert" in ctx.db,
    sysKeys: Object.keys(ctx.sys).sort(),
  }),
});

export const whoMutation = agentMutation({
  args: {},
  handler: async (ctx) => {
    const { seq } = await ctx.sys.appendOperation({
      kind: "create",
      scopeKey: `user:${ctx.access.member.id}`,
      rootKind: "member",
      rootId: ctx.access.member.id,
      rootRev: 1,
      entityKind: "member",
      entityId: ctx.access.member.id,
      patch: {},
    });
    return { seq, dbHasInsert: "insert" in ctx.db };
  },
});
