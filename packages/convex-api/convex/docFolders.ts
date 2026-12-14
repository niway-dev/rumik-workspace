import { v } from "convex/values";
import { guardedMutation, guardedQuery } from "./lib/guard";
import * as model from "./model/docFolders";

const nullableString = v.optional(v.union(v.string(), v.null()));

export const createDocFolder = guardedMutation({
  args: {
    operationId: v.string(),
    folderId: v.string(),
    scopeKey: v.string(),
    parentFolderId: v.optional(v.string()),
    name: v.string(),
  },
  handler: (ctx, args) => model.createDocFolder(ctx, ctx.access, args),
});

export const updateDocFolder = guardedMutation({
  args: {
    operationId: v.string(),
    folderId: v.string(),
    name: v.optional(v.string()),
    parentFolderId: nullableString,
  },
  handler: (ctx, args) => model.updateDocFolder(ctx, ctx.access, args),
});

export const archiveDocFolder = guardedMutation({
  args: { operationId: v.string(), folderId: v.string() },
  handler: (ctx, args) => model.archiveDocFolder(ctx, ctx.access, args),
});

export const listDocFolders = guardedQuery({
  args: { scopeKey: v.string() },
  handler: (ctx, args) => model.listDocFolders(ctx, ctx.access, args),
});
