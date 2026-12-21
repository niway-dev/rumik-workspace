import { v } from "convex/values";
import { guardedMutation } from "./lib/guard";
import * as model from "./model/notifications";

// Notifications are private to their recipient: every function here refuses an agent first
// (`requireMemberActor`), and the scope written is always the caller's own `user:` scope.

export const markRead = guardedMutation({
  args: { operationId: v.string(), notificationId: v.string() },
  handler: (ctx, args) => model.markRead(ctx, ctx.access, args),
});

export const markUnread = guardedMutation({
  args: { operationId: v.string(), notificationId: v.string() },
  handler: (ctx, args) => model.markUnread(ctx, ctx.access, args),
});

export const markAllRead = guardedMutation({
  args: { operationId: v.string(), notificationIds: v.optional(v.array(v.string())) },
  handler: (ctx, args) => model.markAllRead(ctx, ctx.access, args),
});

export const archiveNotification = guardedMutation({
  args: { operationId: v.string(), notificationId: v.string() },
  handler: (ctx, args) => model.archiveNotification(ctx, ctx.access, args),
});
