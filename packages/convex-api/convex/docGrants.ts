import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import * as model from "./model/docGrants";
import { docGrantRoleValidator } from "./lib/validators";

export const grantToTeam = guardedMutation({
  args: {
    operationId: v.string(),
    grantId: v.string(),
    docId: v.string(),
    granteeTeamId: v.string(),
    role: docGrantRoleValidator,
  },
  handler: (ctx, args) => model.grantToTeam(ctx, ctx.access, args),
});

export const revokeDocGrant = guardedMutation({
  args: { docId: v.string(), granteeTeamId: v.string() },
  handler: (ctx, args) => model.revokeDocGrant(ctx, ctx.access, args),
});

export const listDocGrants = guardedQuery({
  args: { docId: v.string() },
  handler: (ctx, args) => model.listDocGrants(ctx, ctx.access, args),
});

export const listSharedOut = guardedQuery({
  args: { teamId: v.string() },
  handler: (ctx, args) => model.listSharedOut(ctx, ctx.access, args),
});
