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
