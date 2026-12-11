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
  issue: "issues",
  changeset: "changesets",
  changesetOp: "changesetOps",
};

/**
 * Local tables that hold a root's children, outside the feed: they carry the root's scope and are
 * purged with it. Comments are not stored locally.
 */
export const CHILD_TABLES = ["bodies"] as const;
