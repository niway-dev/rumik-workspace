import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import * as model from "./model/issues";
import * as leaseModel from "./model/leases";
import * as moveModel from "./model/moveIssue";

const nullableString = v.optional(v.union(v.string(), v.null()));
const nullableNumber = v.optional(v.union(v.number(), v.null()));

export const createIssue = guardedMutation({
  args: {
    operationId: v.string(),
    issueId: v.string(),
    teamId: v.string(),
    title: v.string(),
    statusId: v.optional(v.string()),
    priority: v.optional(v.number()),
    labelIds: v.optional(v.array(v.string())),
    assigneeMemberId: v.optional(v.string()),
    projectId: v.optional(v.string()),
    /** An open sprint of the team; the New menu prefills the team's current one. */
    sprintId: v.optional(v.string()),
    parentIssueId: v.optional(v.string()),
    estimate: v.optional(v.number()),
    startDate: v.optional(v.string()),
    dueDate: v.optional(v.string()),
    sortKey: v.optional(v.string()),
    specDocId: v.optional(v.string()),
    /** The description as ProseMirror JSON text; written with the issue, in the same mutation. */
    descriptionJson: v.optional(v.string()),
  },
  handler: (ctx, args) => model.createIssue(ctx, ctx.access, args),
});

export const updateIssue = guardedMutation({
  args: {
    operationId: v.string(),
    issueId: v.string(),
    patch: v.object({
      title: v.optional(v.string()),
      statusId: v.optional(v.string()),
      priority: v.optional(v.number()),
      labelIds: v.optional(v.array(v.string())),
      assigneeMemberId: nullableString,
      projectId: nullableString,
      sprintId: nullableString,
      parentIssueId: nullableString,
      estimate: nullableNumber,
      startDate: nullableString,
      dueDate: nullableString,
      sortKey: v.optional(v.string()),
      specDocId: nullableString,
    }),
  },
  handler: (ctx, args) => model.updateIssue(ctx, ctx.access, args),
});

export const archiveIssue = guardedMutation({
  args: { operationId: v.string(), issueId: v.string() },
  handler: (ctx, args) => model.archiveIssue(ctx, ctx.access, args),
});

export const moveIssue = guardedMutation({
  args: { operationId: v.string(), issueId: v.string(), toTeamId: v.string() },
  handler: (ctx, args) => moveModel.moveIssue(ctx, ctx.access, args),
});

/** Force release: an admin, the team lead or the delegating member clears the lease holder. */
export const releaseLease = guardedMutation({
  args: { operationId: v.string(), issueId: v.string() },
  handler: (ctx, args) => leaseModel.releaseLease(ctx, ctx.access, args),
});

export const listTeamIssues = guardedQuery({
  args: { teamId: v.string(), includeArchived: v.optional(v.boolean()) },
  handler: (ctx, args) => model.listTeamIssues(ctx, ctx.access, args),
});

export const getIssueByKey = guardedQuery({
  args: { key: v.string() },
  handler: (ctx, args) => model.getIssueByKey(ctx, ctx.access, args),
});

export const listIssueActivity = guardedQuery({
  args: { issueId: v.string() },
  handler: (ctx, args) => model.listIssueActivity(ctx, ctx.access, args),
});
