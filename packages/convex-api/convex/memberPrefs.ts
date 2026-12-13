import { v } from "convex/values";
import { guardedMutation } from "./lib/guard";
import * as model from "./model/memberPrefs";

export const updateMemberPrefs = guardedMutation({
  args: {
    operationId: v.string(),
    autoStartOnBranchCopy: v.optional(v.boolean()),
    timezone: v.optional(v.union(v.string(), v.null())),
    weekStartsOn: v.optional(v.union(v.number(), v.null())),
    pins: v.optional(v.array(v.any())),
    defaultViewsByTeam: v.optional(v.record(v.string(), v.any())),
    ifUnset: v.optional(v.boolean()),
  },
  handler: (ctx, args) => model.updateMemberPrefs(ctx, ctx.access, args),
});
