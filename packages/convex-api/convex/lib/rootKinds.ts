import type { Doc, TableNames } from "../_generated/dataModel";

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
  issue: { table: "issues" },
  changeset: { table: "changesets" }, // changesetOps ride as entityKind "changesetOp"
  // invitations and teamJoinRequests are serverOnly: never synced, so no root kind
} as const satisfies Record<string, { table: TableNames }>;

export type RootKind = keyof typeof ROOT_KINDS;

/** The tables `bootstrapScope` reads for each scope kind, in page order. */
export const BOOTSTRAP_TABLES = {
  ws: ["workspaces", "members", "teams", "externalIdentities", "labels", "projects"],
  team: ["teamMembers", "statuses", "labels", "projects", "issues"],
  user: ["changesets", "changesetOps"],
} as const satisfies Record<string, readonly TableNames[]>;

export function isRootKind(value: string): value is RootKind {
  return Object.keys(ROOT_KINDS).includes(value);
}

type Lease = NonNullable<Doc<"issues">["lease"]>;

/**
 * The logical fields of a row (or of a partial patch) as a client may see them: no `_id`,
 * `_creationTime` or `lease.tokenHash`; for `members` also no `email` and no `userId` (member
 * privacy holds on the feed, admins read emails through `listMembers`). `externalIdentities` stay
 * whole. Used for bootstrap rows, `fetchRoot`, the `enter` operation of a scope move and, as a
 * last defense, for every operation patch the feed serves.
 */
export function toLogicalRow(table: string, row: Record<string, unknown>) {
  const { _id, _creationTime, lease, ...rest } = row;
  const out: Record<string, unknown> = rest;
  if (table === "members") {
    delete out.email;
    delete out.userId;
  }
  if (lease !== undefined && lease !== null) {
    const { tokenHash: _tokenHash, ...publicLease } = lease as Lease;
    out.lease = publicLease;
  } else if (lease === null) {
    out.lease = null; // an explicit clear still has to reach the client
  }
  return out;
}
