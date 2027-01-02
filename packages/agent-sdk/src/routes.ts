/**
 * The `/agent/v1` route table as the SDK knows it: kind, key scope and the arguments each route
 * takes (`true` when required). It mirrors `AGENT_ROUTES` in `packages/convex-api`, and
 * `packages/convex-api/tests/agentSdkContract.test.ts` fails when the two differ, so a route added
 * on the server cannot be forgotten here. Runtime discovery stays with `agent.catalog`.
 */
export type KeyScope =
  | "read"
  | "drafts:write"
  | "publish"
  | "lease"
  | "workflow:write"
  | "structure:write"
  | "people:import";
export type RouteScope = "any" | KeyScope | readonly KeyScope[];
export type RouteSpec = {
  kind: "read" | "write";
  scope: RouteScope;
  args: Readonly<Record<string, boolean>>;
};

const OPERATION_ID = { operationId: true } as const;

export const ROUTES = {
  "agent.whoami": { kind: "read", scope: "any", args: { includeContext: false } },
  "agent.catalog": { kind: "read", scope: "any", args: {} },
  "issues.list": {
    kind: "read",
    scope: "read",
    args: {
      teamKey: true,
      statusId: false,
      statusCategory: false,
      text: false,
      cursor: false,
      limit: false,
    },
  },
  "issues.get": { kind: "read", scope: "read", args: { key: true } },
  "issues.activity": {
    kind: "read",
    scope: "read",
    args: { key: true, sinceRev: false, limit: false },
  },
  "attachments.get": { kind: "read", scope: "read", args: { attachmentId: true } },
  "issues.start": {
    kind: "write",
    scope: "lease",
    args: {
      key: true,
      ...OPERATION_ID,
      leaseToken: true,
      ttlMinutes: false,
      runUrl: false,
      typeOverride: false,
      ifStatusId: false,
    },
  },
  "issues.create": {
    kind: "write",
    scope: "drafts:write",
    args: {
      ...OPERATION_ID,
      issueId: true,
      teamKey: true,
      title: true,
      statusId: false,
      priority: false,
      labelIds: false,
      assigneeMemberId: false,
      projectId: false,
      parentIssueId: false,
      estimate: false,
      startDate: false,
      dueDate: false,
      sortKey: false,
      specDocId: false,
      specDocKey: false,
      docIds: false,
      docKeys: false,
      descriptionJson: false,
    },
  },
  "drafts.create": {
    kind: "write",
    scope: "drafts:write",
    args: { ...OPERATION_ID, changesetId: true, name: false, op: true },
  },
  "drafts.publish": {
    kind: "write",
    scope: "publish",
    args: { ...OPERATION_ID, changesetId: true },
  },
  "leases.renew": {
    kind: "write",
    scope: "lease",
    args: { key: true, ...OPERATION_ID, leaseToken: true, ttlMinutes: false, runUrl: false },
  },
  "leases.release": {
    kind: "write",
    scope: "lease",
    args: { key: true, ...OPERATION_ID, leaseToken: true },
  },
  "comments.list": { kind: "read", scope: "read", args: { key: true } },
  "comments.create": {
    kind: "write",
    scope: "publish",
    args: { key: true, ...OPERATION_ID, body: true, parentCommentId: false },
  },
  "issues.update": {
    kind: "write",
    scope: "publish",
    args: { key: true, ...OPERATION_ID, patch: false, body: false },
  },
  "statuses.list": { kind: "read", scope: "read", args: { teamKey: true } },
  "labels.list": { kind: "read", scope: "read", args: { teamKey: true } },
  "projects.list": { kind: "read", scope: "read", args: { teamKey: true } },
  "projects.create": {
    kind: "write",
    scope: "publish",
    args: { ...OPERATION_ID, teamKey: true, name: true },
  },
  "labels.create": {
    kind: "write",
    scope: "structure:write",
    args: { ...OPERATION_ID, teamKey: true, name: true, color: false },
  },
  "teams.create": {
    kind: "write",
    scope: "structure:write",
    args: { ...OPERATION_ID, name: true, key: true },
  },
  "import.record": {
    kind: "write",
    scope: "publish",
    args: { ...OPERATION_ID, teamKey: true, importSource: true, issues: true, people: false },
  },
  "import.people": {
    kind: "read",
    scope: "people:import",
    args: { teamKey: true, cursor: false },
  },
  "import.assign": {
    kind: "write",
    scope: "people:import",
    args: { ...OPERATION_ID, teamKey: true, personId: true, memberId: true, cursor: false },
  },
  "import.forget": {
    kind: "write",
    scope: "publish",
    args: { ...OPERATION_ID, teamKey: true, personId: false },
  },
  "workflow.get": { kind: "read", scope: "read", args: { teamKey: true } },
  "workflow.apply": {
    kind: "write",
    scope: "workflow:write",
    args: { teamKey: true, document: true, dryRun: false },
  },
  "docs.list": {
    kind: "read",
    scope: "read",
    args: { cursor: false, limit: false, teamKey: false, scopeKey: false },
  },
  "docs.get": { kind: "read", scope: "read", args: { key: true } },
  "docs.create": {
    kind: "write",
    scope: "drafts:write",
    args: {
      ...OPERATION_ID,
      docId: true,
      title: true,
      teamKey: false,
      scopeKey: false,
      folderId: false,
      icon: false,
      tags: false,
      status: false,
      body: false,
    },
  },
  "docs.update": {
    kind: "write",
    scope: ["drafts:write", "publish"],
    args: { key: true, ...OPERATION_ID, patch: false, body: false },
  },
  "docs.publish": {
    kind: "write",
    scope: "publish",
    args: {
      key: true,
      ...OPERATION_ID,
      teamKey: false,
      toScopeKey: false,
      folderId: false,
    },
  },
} as const satisfies Record<string, RouteSpec>;

export type RouteName = keyof typeof ROUTES;
