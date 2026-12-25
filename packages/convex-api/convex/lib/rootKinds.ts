import type { TableNames } from "../_generated/dataModel";

/** rootKind -> table. Every synced root lives in one of these tables. */
export const ROOT_KINDS = {
  workspace: { table: "workspaces" }, // scope `ws`; has `scopeKey` and `workspaceId` (= its id) like every root
  member: { table: "members" },
  team: { table: "teams" },
  teamMember: { table: "teamMembers" },
  externalIdentity: { table: "externalIdentities" },
  status: { table: "statuses" },
  label: { table: "labels" },
  project: { table: "projects" },
  sprint: { table: "sprints" }, // `team:` scope; the server numbers it and checks overlap
  issue: { table: "issues" },
  changeset: { table: "changesets" }, // changesetOps ride as entityKind "changesetOp"
  issueLease: { table: "issueLeases" }, // sibling of its issue, in the issue's team scope
  view: { table: "views" }, // `user:` scope (private) or `team:` scope (shared with the team)
  memberPrefs: { table: "memberPrefs" }, // one row per member, `user:` scope, id = member id
  docFolder: { table: "docFolders" }, // `ws`, `team:` or `user:` scope
  doc: { table: "docs" }, // a leaf of a folder; its body is a `bodies` child (`rootKind: "doc"`)
  note: { table: "notes" }, // `user:` scope, member only; its body is a `noteBodies` row off the feed
  notification: { table: "notifications" }, // `user:<recipientMemberId>` scope, member only
  docGrant: { table: "docGrants" }, // scope `team:<grantee>`: the shell a granted doc paints; online-only body
  // invitations and teamJoinRequests are serverOnly: never synced, so no root kind. `agents` keep
  // their `user:` scope key but are not synced yet (layer 8a), so they are no root kind either.
} as const satisfies Record<string, { table: TableNames }>;

export type RootKind = keyof typeof ROOT_KINDS;

/** The tables `bootstrapScope` reads for each scope kind, in page order. */
export const BOOTSTRAP_TABLES = {
  ws: [
    "workspaces",
    "members",
    "teams",
    "teamMembers",
    "externalIdentities",
    "labels",
    "projects",
    "docFolders",
    "docs",
  ],
  team: [
    "statuses",
    "labels",
    "projects",
    "sprints",
    "issues",
    "issueLeases",
    "views",
    "docFolders",
    "docs",
    "docGrants",
  ],
  user: [
    "changesets",
    "changesetOps",
    "views",
    "memberPrefs",
    "docFolders",
    "docs",
    "notes",
    "notifications",
  ],
} as const satisfies Record<string, readonly TableNames[]>;

export function isRootKind(value: string): value is RootKind {
  return Object.keys(ROOT_KINDS).includes(value);
}

/** Server-only fields of an `issueLeases` row: they never leave the server, not even in a patch. */
const ISSUE_LEASE_SERVER_FIELDS = ["tokenHash", "expireJobId"] as const;

/** The cleanup's bookkeeping on a closed changeset (`draftRetention.ts`): server only. */
const CHANGESET_SERVER_FIELDS = ["detailPrunedAt", "publishedRefs"] as const;

/**
 * The logical fields of a row (or of a partial patch) as a client may see them: no `_id` or
 * `_creationTime`; for `changesets` no `detailPrunedAt` and no `publishedRefs`; for `members` also no `email` and no `userId` (member privacy holds on the feed,
 * admins read emails through `listMembers`); for `issueLeases` no `tokenHash` and no `expireJobId`; for `docs` only `otSession.{ epoch, baseBodyRev, activeUntil, oversized? }` (no job id, materialized version or last editor).
 * `externalIdentities` stay whole. Used for bootstrap rows, `fetchRoot`, the `enter` operation of a
 * scope move and, as a last defense, for every operation patch the feed serves.
 */
export function toLogicalRow(table: string, row: Record<string, unknown>) {
  const { _id, _creationTime, ...out } = row;
  if (table === "members") {
    delete out.email;
    delete out.userId;
  }
  if (table === "issueLeases") {
    for (const field of ISSUE_LEASE_SERVER_FIELDS) delete out[field];
  }
  if (table === "changesets") {
    for (const field of CHANGESET_SERVER_FIELDS) delete out[field];
  }
  if (table === "docs" && typeof out.otSession === "object" && out.otSession !== null) {
    // `DocView` declares `{ epoch, baseBodyRev, activeUntil, oversized? }`: the server's bookkeeping stays home.
    const {
      materializeJobId: _job,
      materializedVersion: _version,
      lastEditorId: _editor,
      ...otSession
    } = out.otSession as Record<string, unknown>;
    out.otSession = otSession;
  }
  return out;
}
