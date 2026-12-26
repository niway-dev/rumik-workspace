/**
 * entityKind -> local table. One entry per `ROOT_KINDS` key of the Convex feed, plus the
 * `changesetOp` child entity. The `entityTables matches ROOT_KINDS` test in `convex-api` keeps the
 * two in step.
 */
export const ENTITY_TABLES: Record<string, string> = {
  workspace: "workspaces",
  member: "members",
  team: "teams",
  teamMember: "teamMembers",
  externalIdentity: "externalIdentities",
  status: "statuses",
  label: "labels",
  project: "projects",
  sprint: "sprints",
  issue: "issues",
  changeset: "changesets",
  issueLease: "issueLeases",
  changesetOp: "changesetOps",
  view: "views",
  memberPrefs: "memberPrefs",
  docFolder: "docFolders",
  doc: "docs",
  docGrant: "docGrants",
  note: "notes",
  notification: "notifications",
};

/**
 * Local tables that hold a root's children, outside the feed: they carry the root's scope and are
 * purged with it. Comments are not stored locally.
 */
export const CHILD_TABLES = ["bodies"] as const;

/**
 * The synced table set every client held before the upgrade guard existed. A scope with a cursor
 * and no record of its set is taken to hold exactly these, so the first build that adds a table
 * backfills it. Never edit this list: it is a fact about shipped builds, not about this one.
 */
export const LEGACY_SYNCED_TABLES: readonly string[] = [
  "changesetOps",
  "changesets",
  "externalIdentities",
  "issues",
  "labels",
  "members",
  "projects",
  "statuses",
  "teamMembers",
  "teams",
  "workspaces",
];

/**
 * Local table that holds, per scope, the synced table set the client holds for it: written when a
 * snapshot completes, and adopted or shrunk by the engine's schema check. One row per scope: id and `scopeKey` are the scope key, so `purgeScope` drops it
 * with the scope. It lives in the generic row storage of both stores, so no migration is needed.
 */
export const SYNC_SCHEMA_TABLE = "syncSchema";

/**
 * Local-only table for the engine's own facts, never synced: `lastSyncedAt`, and `docMovePending` while
 * a doc that left one scope may still be on its way to another. Both are in scope `ws`, so `purgeScope("ws")` drops it with the workspace and `store.clear()` on sign-out
 * drops it too. It lives in the generic row storage of both stores, so no migration is needed.
 */
export const SYNC_META_TABLE = "syncMeta";
export const LAST_SYNCED_ID = "lastSyncedAt";
export const DOC_MOVE_PENDING_ID = "docMovePending";

/** The synced table set of this build: sorted, without duplicates. */
export function syncedTables(): string[] {
  return [...new Set(Object.values(ENTITY_TABLES))].sort();
}
