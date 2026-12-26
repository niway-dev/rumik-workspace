import type { OutboxItem } from "@rumik/domain/repositories";
import { ENTITY_TABLES } from "./entity-tables";

/**
 * Every mutation a caller queues through `engine.write`, one per `fn` the callers pass today
 * (packages/sync-react, and the web and desktop issue screens). Typing `write` with it, and
 * `deriveTargets` with an exhaustive switch over it, makes a new queued mutation fail to compile
 * until it says which rows its refusal must repair.
 */
export type OutboxFn =
  | "issues:createIssue"
  | "issues:updateIssue"
  | "issues:archiveIssue"
  | "issues:updateIssues"
  | "issues:archiveIssues"
  | "issues:deleteIssues"
  | "issues:restoreIssues"
  | "views:createView"
  | "views:updateView"
  | "views:moveView"
  | "views:archiveView"
  | "notes:createNote"
  | "notes:updateNote"
  | "notes:archiveNote"
  | "memberPrefs:updateMemberPrefs"
  | "notifications:markRead"
  | "notifications:markUnread"
  | "notifications:archiveNotification"
  | "notifications:markAllRead"
  | "changesets:createChangeset"
  | "changesets:appendChangesetOp";

/** A record keyed by every `OutboxFn`: a union member added without an entry fails to compile. */
const KNOWN: Record<OutboxFn, true> = {
  "issues:createIssue": true,
  "issues:updateIssue": true,
  "issues:archiveIssue": true,
  "issues:updateIssues": true,
  "issues:archiveIssues": true,
  "issues:deleteIssues": true,
  "issues:restoreIssues": true,
  "views:createView": true,
  "views:updateView": true,
  "views:moveView": true,
  "views:archiveView": true,
  "notes:createNote": true,
  "notes:updateNote": true,
  "notes:archiveNote": true,
  "memberPrefs:updateMemberPrefs": true,
  "notifications:markRead": true,
  "notifications:markUnread": true,
  "notifications:archiveNotification": true,
  "notifications:markAllRead": true,
  "changesets:createChangeset": true,
  "changesets:appendChangesetOp": true,
};

export const OUTBOX_FNS = Object.keys(KNOWN) as OutboxFn[];

/** Outbox items outlive the build that queued them, so a stored `fn` is a string until checked. */
export function isOutboxFn(fn: string): fn is OutboxFn {
  return Object.hasOwn(KNOWN, fn);
}

/** A root row the server owns: read it back and write it over the optimistic one. */
export type RootTarget = { kind: "root"; rootKind: string; table: string; id: string };

/** What a refused write leaves behind, and how to undo it. */
export type RepairTarget =
  | RootTarget
  /** A child row with no root to read: delete it while it is still the optimistic one. */
  | { kind: "deleteLocal"; table: string; id: string };

function root(rootKind: string, id: unknown): RepairTarget[] {
  const table = ENTITY_TABLES[rootKind];
  if (table === undefined || typeof id !== "string" || id === "") return [];
  return [{ kind: "root", rootKind, table, id }];
}

/**
 * The rows the optimistic write of `item` touched, from its own arguments. An id that is missing
 * or not a string yields no target, and so does a `fn` an older build queued: the item is still
 * rejected, only without a repair.
 */
export function deriveTargets(
  item: Pick<OutboxItem, "fn" | "args" | "scopeKey" | "operationId">,
): RepairTarget[] {
  const { fn, args } = item;
  if (!isOutboxFn(fn)) return [];
  switch (fn) {
    case "issues:createIssue":
    case "issues:updateIssue":
    case "issues:archiveIssue":
      return root("issue", args.issueId);
    case "issues:updateIssues":
    case "issues:archiveIssues":
    case "issues:deleteIssues":
    case "issues:restoreIssues":
      return Array.isArray(args.issueIds) ? args.issueIds.flatMap((id) => root("issue", id)) : [];
    case "views:createView":
    case "views:updateView":
    case "views:moveView":
    case "views:archiveView":
      return root("view", args.viewId);
    case "notes:createNote":
    case "notes:updateNote":
    case "notes:archiveNote":
      return root("note", args.noteId);
    case "memberPrefs:updateMemberPrefs":
      // The row is the member's own: its id is the member id in the `user:` scope key.
      return item.scopeKey.startsWith("user:")
        ? root("memberPrefs", item.scopeKey.slice("user:".length))
        : [];
    case "notifications:markRead":
    case "notifications:markUnread":
    case "notifications:archiveNotification":
      return root("notification", args.notificationId);
    case "notifications:markAllRead":
      return Array.isArray(args.notificationIds)
        ? args.notificationIds.flatMap((id) => root("notification", id))
        : [];
    case "changesets:createChangeset":
      return root("changeset", args.changesetId);
    case "changesets:appendChangesetOp":
      // The optimistic op row is named after the operation, and no `fetchRoot` returns a child.
      return [
        {
          kind: "deleteLocal",
          table: ENTITY_TABLES.changesetOp ?? "changesetOps",
          id: item.operationId,
        },
      ];
    default:
      return fn satisfies never;
  }
}
