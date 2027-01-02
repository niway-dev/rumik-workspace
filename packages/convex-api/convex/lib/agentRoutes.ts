import type { FunctionReference, HttpRouter } from "convex/server";
import { internal } from "../_generated/api";
import { httpAction } from "../_generated/server";
import { appError, errorCopy } from "./errors";
import { requireKeyScope } from "../model/access";
import type { AgentReadEnvelope } from "./agentGuard";
import { shouldTouchAgentKey, type Access } from "./guard";
import { emitMeterTag } from "./metering";
import {
  errorResponse,
  okResponse,
  MAX_AGENT_BODY_BYTES,
  MAX_AGENT_DOC_BODY_BYTES,
  parseAgentRequest,
  rateLimitedResponse,
} from "./agentTransport";

export type AgentRouteScope =
  | "any"
  | "read"
  | "drafts:write"
  | "publish"
  | "lease"
  | "workflow:write"
  | "structure:write"
  | "people:import";
export type AgentRouteScopeSpec = AgentRouteScope | readonly Exclude<AgentRouteScope, "any">[];

type QueryRef = FunctionReference<"query", "internal", any, AgentReadEnvelope>;
type MutationRef = FunctionReference<"mutation", "internal">;

/** One argument of a route, as `agent.catalog` shows it. `type` is a short human-readable form. */
export type AgentRouteArg = {
  name: string;
  type: string;
  required: boolean;
  description: string;
};

const required = (name: string, type: string, description: string): AgentRouteArg => ({
  name,
  type,
  required: true,
  description,
});
const optional = (name: string, type: string, description: string): AgentRouteArg => ({
  name,
  type,
  required: false,
  description,
});

const OPERATION_ID = required(
  "operationId",
  "string (UUIDv7)",
  "You generate it; a retry with the same id returns the first result",
);
const BODY_OPERATION_ID =
  "A second UUIDv7, different from operationId, so the body write replays on its own";
const LEASE_TOKEN = required(
  "leaseToken",
  "string (32+ chars)",
  "Secret you generate for the lease; only its hash is stored",
);
const TEAM_KEY = required("teamKey", "string", "Team key such as RMK");
const ISSUE_KEY = required("key", "string", "Issue key such as RMK-12");
const DOC_KEY = required("key", "string", "Document key such as DOC-3");
const PAGE_CURSOR = optional("cursor", "string", "nextCursor of the previous page");
const PAGE_LIMIT = optional("limit", "integer 1-100", "Page size, 50 by default");

export type AgentRouteDef = {
  /** `<noun>.<verb>`: the path is `/agent/v1/<name>`. */
  name: string;
  /** One sentence for `agent.catalog`: what the route does. */
  summary: string;
  /** The arguments the route takes, for `agent.catalog`. The handler's validator stays the authority. */
  args: readonly AgentRouteArg[];
  /** The key scope (or any of several) the route needs (`any`: every valid key). The single source of that fact. */
  scope: AgentRouteScopeSpec;
  /** The request body cap in bytes; 64 KiB when absent (the doc routes carry whole bodies). */
  maxBodyBytes?: number;
  // Keep the name check before the handler: docs/features/linear-importer.md, "Consent".
  personalData?: true;
  /** `<module>:<export>` of the internal handler, the form the AC7 test compares. */
  handlerName: string;
  /** The `model/*` functions the handler calls, as keys of `FUNCTION_CLASSES`; none may be governance. */
  models: readonly string[];
} & ({ kind: "read"; handler: QueryRef } | { kind: "write"; handler: MutationRef });

/**
 * Every `/agent/v1/*` route. `agentRoute` registers each one, `requireRouteScope` reads the scope
 * from here, and `tests/agentRoutes.test.ts` checks the table against `http.getRoutes()`, the
 * function classes and the internal functions stamped `__rumikGuard: "agent"`. The explicit type
 * breaks a cycle: this module is part of the generated `api` type that `internal` comes from.
 */
export const AGENT_ROUTES: readonly AgentRouteDef[] = [
  {
    name: "agent.whoami",
    summary:
      "Who the key is: agent, delegator, workspace, scopes and teams; optionally every team's statuses, labels and projects in one call.",
    args: [
      optional(
        "includeContext",
        "boolean",
        "true adds context (statuses, labels, projects per team); needs the read scope",
      ),
    ],
    kind: "read",
    scope: "any",
    handler: internal.agentApi.whoami,
    handlerName: "agentApi:whoami",
    models: ["model/access:requireKeyScope", "model/agentTracker:listContextForAgent"],
  },
  {
    name: "agent.catalog",
    summary:
      "Every route with its summary, arguments, body cap and whether this key's scopes can call it.",
    args: [],
    kind: "read",
    scope: "any",
    handler: internal.agentApi.catalog,
    handlerName: "agentApi:catalog",
    models: [],
  },
  {
    name: "issues.list",
    summary: "A page of a team's live issues in sort-key order.",
    args: [
      TEAM_KEY,
      optional(
        "statusId",
        "string",
        "Only issues whose status has this id; not with statusCategory",
      ),
      optional(
        "statusCategory",
        "backlog | unstarted | started | review | completed | canceled",
        "Only issues whose status is in this category",
      ),
      optional("text", "string (1-200)", "Title contains this text, or the issue key equals it"),
      PAGE_CURSOR,
      PAGE_LIMIT,
    ],
    kind: "read",
    scope: "read",
    handler: internal.agentApi.issuesList,
    handlerName: "agentApi:issuesList",
    models: [
      "model/access:requireKeyScope",
      "model/agentTracker:requireTeamByKey",
      "model/agentIssues:listTeamIssuesPage",
    ],
  },
  {
    name: "issues.get",
    summary:
      "One issue with its lease holder, description (ProseMirror JSON with bodyRev), branch name and the keys of its documents: specDocId is the one to read first, docIds are attachments.",
    args: [ISSUE_KEY],
    kind: "read",
    scope: "read",
    handler: internal.agentApi.issuesGet,
    handlerName: "agentApi:issuesGet",
    models: ["model/access:requireKeyScope", "model/agentIssues:getIssueForAgent"],
  },
  {
    name: "issues.activity",
    summary:
      "The history of one issue, newest revision first: who changed which fields, with the revision of each change.",
    args: [
      ISSUE_KEY,
      optional("sinceRev", "integer >= 0", "Only operations with rev greater than this"),
      optional("limit", "integer 1-200", "Most entries to return, 50 by default"),
    ],
    kind: "read",
    scope: "read",
    handler: internal.agentApi.issuesActivity,
    handlerName: "agentApi:issuesActivity",
    models: ["model/access:requireKeyScope", "model/agentTracker:listActivityForAgent"],
  },
  {
    name: "attachments.get",
    summary:
      "One attachment (image, video or PDF) by id: its type, size, file name and a signed URL for the bytes, valid for 1 to 2 hours.",
    args: [required("attachmentId", "string (UUIDv7)", "The id in an attachment:<id> link")],
    kind: "read",
    scope: "read",
    handler: internal.agentApi.attachmentsGet,
    handlerName: "agentApi:attachmentsGet",
    models: ["model/access:requireKeyScope", "model/agentAttachments:getAttachmentForAgent"],
  },
  {
    name: "issues.start",
    summary:
      "Claims the issue's lease, assigns the delegator if nobody is, moves it to started and returns its branch name.",
    args: [
      ISSUE_KEY,
      OPERATION_ID,
      LEASE_TOKEN,
      optional("ttlMinutes", "integer 1-60", "Lease length, 15 by default"),
      optional("runUrl", "string (https URL)", "Link to the agent run, shown on the lease chip"),
      optional(
        "typeOverride",
        "string",
        "Branch type prefix instead of the one derived from labels",
      ),
      optional(
        "ifStatusId",
        "string",
        "Only start when the issue is still in this status; otherwise CONFLICT with reason status",
      ),
    ],
    kind: "write",
    scope: "lease",
    handler: internal.agentApi.issuesStart,
    handlerName: "agentApi:issuesStart",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentIssues:startIssue",
    ],
  },
  {
    name: "issues.create",
    summary:
      "Creates a live issue with the publish scope, else a private draft in the delegator's scope. A retry answers replayed: true, and deleted: true when that issue is gone.",
    args: [
      OPERATION_ID,
      required("issueId", "string (UUIDv7)", "Id of the new issue; you generate it"),
      TEAM_KEY,
      required("title", "string", "Issue title"),
      optional("statusId", "string", "Defaults to the team's default status"),
      optional("priority", "integer 0-4", "0 is no priority"),
      optional("labelIds", "string[]", "Label ids of the team or the workspace"),
      optional("assigneeMemberId", "string", "Member id"),
      optional("projectId", "string", "Project id"),
      optional("parentIssueId", "string", "Parent issue id"),
      optional("estimate", "integer >= 0", "Estimate"),
      optional("startDate", "string (YYYY-MM-DD)", "Start date"),
      optional("dueDate", "string (YYYY-MM-DD)", "Due date"),
      optional("sortKey", "string", "Position among the team's issues"),
      optional(
        "specDocId",
        "string",
        "Id of the document that specifies the issue; not with specDocKey",
      ),
      optional("specDocKey", "string", "Key of that document such as DOC-3; not with specDocId"),
      optional(
        "docIds",
        "string[]",
        "Ids of the other linked documents (attachments; the spec is the one to read first), in order, at most 20; not with docKeys",
      ),
      optional("docKeys", "string[]", "Keys of those documents such as DOC-4; not with docIds"),
      optional(
        "descriptionJson",
        "string (ProseMirror JSON text)",
        "The description, written with the issue; a draft holds at most 64 KiB and no uploaded image",
      ),
    ],
    kind: "write",
    scope: "drafts:write",
    maxBodyBytes: MAX_AGENT_DOC_BODY_BYTES,
    handler: internal.agentApi.issuesCreate,
    handlerName: "agentApi:issuesCreate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentIssues:createIssueForAgent",
    ],
  },
  {
    name: "drafts.create",
    summary:
      "Appends one create or update operation (an issue or a document body) to an agent-made changeset, creating it on first use.",
    args: [
      OPERATION_ID,
      required("changesetId", "string (UUIDv7)", "Id of the changeset; you generate it"),
      optional("name", "string", "Changeset name, used when it is created"),
      required(
        "op",
        "object",
        "{ opType: create | update, targetKind: issue | doc, targetId, targetScopeKey, baseRev?, unknownBase?, patch }; a doc update patch holds contentJson and optionally baseContentJson (JSON text)",
      ),
    ],
    kind: "write",
    scope: "drafts:write",
    handler: internal.agentApi.draftsCreate,
    handlerName: "agentApi:draftsCreate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentIssues:appendAgentDraftOp",
    ],
  },
  {
    name: "drafts.publish",
    summary: "Publishes a changeset this agent created.",
    args: [OPERATION_ID, required("changesetId", "string (UUIDv7)", "The changeset to publish")],
    kind: "write",
    scope: "publish",
    handler: internal.agentApi.draftsPublish,
    handlerName: "agentApi:draftsPublish",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentIssues:publishAgentDraft",
    ],
  },
  {
    name: "leases.renew",
    summary: "Extends the lease this agent holds on an issue.",
    args: [
      ISSUE_KEY,
      OPERATION_ID,
      LEASE_TOKEN,
      optional("ttlMinutes", "integer 1-60", "New time to live from now, 15 by default"),
      optional("runUrl", "string (https URL)", "Link to the agent run"),
    ],
    kind: "write",
    scope: "lease",
    handler: internal.agentApi.leasesRenew,
    handlerName: "agentApi:leasesRenew",
    models: [
      "model/access:requireKeyScope",
      "model/issues:getIssueByKey",
      "model/shared:requireLogicalId",
      "model/leases:renewLease",
    ],
  },
  {
    name: "leases.release",
    summary: "Releases the lease this agent holds on an issue.",
    args: [ISSUE_KEY, OPERATION_ID, LEASE_TOKEN],
    kind: "write",
    scope: "lease",
    handler: internal.agentApi.leasesRelease,
    handlerName: "agentApi:leasesRelease",
    models: [
      "model/access:requireKeyScope",
      "model/issues:getIssueByKey",
      "model/shared:requireLogicalId",
      "model/leases:releaseAgentLease",
    ],
  },
  {
    name: "comments.list",
    summary: "The comments of an issue, oldest first.",
    args: [ISSUE_KEY],
    kind: "read",
    scope: "read",
    handler: internal.agentApi.commentsList,
    handlerName: "agentApi:commentsList",
    models: ["model/access:requireKeyScope", "model/agentTracker:listCommentsForAgent"],
  },
  {
    name: "comments.create",
    summary: "Adds a plain-text comment authored by the agent on behalf of its delegator.",
    args: [
      ISSUE_KEY,
      OPERATION_ID,
      required("body", "string", "Comment text"),
      optional("parentCommentId", "string", "Id of the comment this replies to"),
    ],
    kind: "write",
    scope: "publish",
    handler: internal.agentApi.commentsCreate,
    handlerName: "agentApi:commentsCreate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentTracker:createCommentForAgent",
    ],
  },
  {
    name: "issues.update",
    summary:
      "Changes issue fields and/or the description in one atomic call; null clears an optional field.",
    args: [
      ISSUE_KEY,
      OPERATION_ID,
      optional(
        "patch",
        "object",
        "{ title?, statusId?, priority?, labelIds?, projectId? | null, assigneeMemberId? | null, parentIssueId? | null, startDate? | null, dueDate? | null, specDocId? | null, specDocKey? | null, docIds?, docKeys? }; specDocId and specDocKey are mutually exclusive, and so are docIds and docKeys; docIds or docKeys replace the whole list of attachments (the spec is the document to read first) and [] clears it",
      ),
      optional(
        "body",
        "object",
        `{ operationId, baseRev, content }: the description as ProseMirror JSON read at baseRev. operationId: ${BODY_OPERATION_ID}`,
      ),
    ],
    kind: "write",
    scope: "publish",
    maxBodyBytes: MAX_AGENT_DOC_BODY_BYTES,
    handler: internal.agentApi.issuesUpdate,
    handlerName: "agentApi:issuesUpdate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentTracker:updateIssueForAgent",
    ],
  },
  {
    name: "statuses.list",
    summary: "The statuses of a team.",
    args: [TEAM_KEY],
    kind: "read",
    scope: "read",
    handler: internal.agentApi.statusesList,
    handlerName: "agentApi:statusesList",
    models: ["model/access:requireKeyScope", "model/agentTracker:listStatusesForAgent"],
  },
  {
    name: "labels.list",
    summary: "The labels of a team and of the workspace.",
    args: [TEAM_KEY],
    kind: "read",
    scope: "read",
    handler: internal.agentApi.labelsList,
    handlerName: "agentApi:labelsList",
    models: ["model/access:requireKeyScope", "model/agentTracker:listLabelsForAgent"],
  },
  {
    name: "labels.create",
    summary:
      "Creates a label in a team; returns the existing one (created: false) when the team or the workspace already has that name.",
    args: [
      OPERATION_ID,
      TEAM_KEY,
      required("name", "string", "The label's name"),
      optional("color", "string (#rrggbb)", "#808080 by default"),
    ],
    kind: "write",
    scope: "structure:write",
    handler: internal.agentApi.labelsCreate,
    handlerName: "agentApi:labelsCreate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentTracker:createLabelForAgent",
    ],
  },
  {
    name: "teams.create",
    summary:
      "Creates a team led by the delegator, who must be an owner or admin; a key limited to some teams cannot.",
    args: [
      OPERATION_ID,
      required("name", "string", "The team's name"),
      required("key", "string", "Team key such as RMK: uppercase, unused in the workspace"),
    ],
    kind: "write",
    scope: "structure:write",
    handler: internal.agentApi.teamsCreate,
    handlerName: "agentApi:teamsCreate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentTracker:createTeamForAgent",
    ],
  },
  {
    name: "import.record",
    summary:
      "Keeps where imported issues came from and, with people:import and an owner or admin behind the key, the name and email of their unmatched assignees. A retry is safe.",
    args: [
      OPERATION_ID,
      TEAM_KEY,
      required("importSource", '"linear"', "The tool the issues come from"),
      required(
        "issues",
        "array (1-50)",
        "[{ issueId, externalId, identifier, url, originalCreatedAt, personExternalId? }]",
      ),
      optional(
        "people",
        "array (1-50)",
        "[{ externalId, name, email }], each named by a personExternalId; needs people:import. Show the consent notice and ask first",
      ),
    ],
    kind: "write",
    scope: "publish",
    personalData: true,
    handler: internal.agentApi.importRecord,
    handlerName: "agentApi:importRecord",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentImport:recordImport",
    ],
  },
  {
    name: "import.people",
    summary:
      "The unmatched people of a team's imported issues: name, issue count and the member with the same email. Never an email. Owner or admin.",
    args: [
      TEAM_KEY,
      optional("cursor", "string", "The cursor of the previous answer, for the next batch"),
    ],
    kind: "read",
    scope: "people:import",
    handler: internal.agentApi.importPeople,
    handlerName: "agentApi:importPeople",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentImport:listImportedPeople",
    ],
  },
  {
    name: "import.assign",
    summary:
      "Assigns one imported person's issues of a team to a member, where nobody is assigned. Needs publish too. Owner or admin.",
    args: [
      required(
        "operationId",
        "string (UUIDv7)",
        "You generate it; a retry is safe and does not repeat what the first call did",
      ),
      TEAM_KEY,
      required("personId", "string", "personId from import.people"),
      required("memberId", "string", "The member who gets the issues"),
      optional("cursor", "string", "The cursor of the previous answer, for the next batch"),
    ],
    kind: "write",
    scope: "people:import",
    handler: internal.agentApi.importAssign,
    handlerName: "agentApi:importAssign",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentImport:assignImportedPerson",
    ],
  },
  {
    name: "import.forget",
    summary:
      "Unlinks the imported people from a team's issues (one person, or all); a person with no issue left is deleted. Owner or admin.",
    args: [
      required("operationId", "string (UUIDv7)", "You generate it; a retry is safe"),
      TEAM_KEY,
      optional("personId", "string", "Only this person; all of the team's without it"),
    ],
    kind: "write",
    scope: "publish",
    handler: internal.agentApi.importForget,
    handlerName: "agentApi:importForget",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentImport:forgetImportedPeople",
    ],
  },
  {
    name: "projects.list",
    summary: "The projects of a team and of the workspace.",
    args: [TEAM_KEY],
    kind: "read",
    scope: "read",
    handler: internal.agentApi.projectsList,
    handlerName: "agentApi:projectsList",
    models: ["model/access:requireKeyScope", "model/agentTracker:listProjectsForAgent"],
  },
  {
    name: "projects.create",
    summary:
      "Creates a project in a team; returns the existing one (created: false) when the team or the workspace already has that name.",
    args: [OPERATION_ID, TEAM_KEY, required("name", "string", "The project's name")],
    kind: "write",
    scope: "publish",
    handler: internal.agentApi.projectsCreate,
    handlerName: "agentApi:projectsCreate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentTracker:createProjectForAgent",
    ],
  },
  {
    name: "workflow.get",
    summary:
      "A team's statuses and GitHub rules as a workflow document, plus rules whose repository was unlinked.",
    args: [TEAM_KEY],
    kind: "read",
    scope: "read",
    handler: internal.agentApi.workflowGet,
    handlerName: "agentApi:workflowGet",
    models: ["model/access:requireKeyScope", "model/workflow:getWorkflow"],
  },
  {
    name: "workflow.apply",
    summary:
      "Applies a workflow document (statuses and GitHub rules) to a team; dryRun reports the changes without writing.",
    args: [
      TEAM_KEY,
      required(
        "document",
        "object",
        "{ statuses?: [{ name, category, renameFrom? }], rules?: [{ on, moveTo, repo?, branch?, allowBackward?, enabled? }] }",
      ),
      optional("dryRun", "boolean", "Report the changes without writing anything"),
    ],
    kind: "write",
    scope: "workflow:write",
    handler: internal.agentApi.workflowApply,
    handlerName: "agentApi:workflowApply",
    models: ["model/access:requireKeyScope", "model/workflow:applyWorkflow"],
  },
  {
    name: "docs.list",
    summary: "A page of the documents the key can read, in DOC-<number> order.",
    args: [
      PAGE_CURSOR,
      PAGE_LIMIT,
      optional("teamKey", "string", "Only this team's documents; not with scopeKey"),
      optional(
        "scopeKey",
        "string",
        "Only this scope (ws, team:<id> or user:<id>); not with teamKey",
      ),
    ],
    kind: "read",
    scope: "read",
    handler: internal.agentApi.docsList,
    handlerName: "agentApi:docsList",
    models: [
      "model/access:requireKeyScope",
      "model/agentDocs:resolveDocScope",
      "model/agentDocs:listDocsForAgent",
    ],
  },
  {
    name: "docs.get",
    summary: "One document: metadata, body as ProseMirror JSON with bodyRev, and readable links.",
    args: [DOC_KEY],
    kind: "read",
    scope: "read",
    handler: internal.agentApi.docsGet,
    handlerName: "agentApi:docsGet",
    models: ["model/access:requireKeyScope", "model/agentDocs:getDocForAgent"],
  },
  {
    name: "docs.create",
    summary:
      "Creates a live team document with the publish scope and a team target, else a private draft the agent owns; never ws.",
    args: [
      OPERATION_ID,
      required("docId", "string (UUIDv7)", "Id of the new document; you generate it"),
      required("title", "string", "Document title"),
      optional("teamKey", "string", "Team to create in; not with scopeKey"),
      optional("scopeKey", "string", "Scope to create in (team:<id>); not with teamKey"),
      optional("folderId", "string", "Folder of a live document; a draft has none"),
      optional("icon", "string", "Icon"),
      optional("tags", "string[]", "Tags"),
      optional("status", "draft | in_review | published | deprecated", "Document status"),
      optional(
        "body",
        "object",
        `{ operationId, content }: the body as ProseMirror JSON. operationId: ${BODY_OPERATION_ID}`,
      ),
    ],
    kind: "write",
    scope: "drafts:write",
    maxBodyBytes: MAX_AGENT_DOC_BODY_BYTES,
    handler: internal.agentApi.docsCreate,
    handlerName: "agentApi:docsCreate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentDocs:resolveDocScope",
      "model/agentDocs:createDocForAgent",
    ],
  },
  {
    name: "docs.update",
    summary:
      "Changes a document's properties and/or body; a body over a live editing session is merged.",
    args: [
      DOC_KEY,
      OPERATION_ID,
      optional("patch", "object", "{ title?, icon? | null, status?, tags? }"),
      optional(
        "body",
        "object",
        `{ operationId, baseBodyRev, content, baseContent? }: the body as ProseMirror JSON read at baseBodyRev. operationId: ${BODY_OPERATION_ID}`,
      ),
    ],
    kind: "write",
    scope: ["drafts:write", "publish"],
    maxBodyBytes: MAX_AGENT_DOC_BODY_BYTES,
    handler: internal.agentApi.docsUpdate,
    handlerName: "agentApi:docsUpdate",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentDocs:updateDocForAgent",
    ],
  },
  {
    name: "docs.publish",
    summary: "Publishes a draft this agent created to a team the key writes; never ws.",
    args: [
      DOC_KEY,
      OPERATION_ID,
      optional(
        "teamKey",
        "string",
        "Team to publish to; send exactly one of teamKey and toScopeKey",
      ),
      optional(
        "toScopeKey",
        "string",
        "Scope to publish to (team:<id>); send exactly one of teamKey and toScopeKey",
      ),
      optional("folderId", "string", "Folder of the team to put the document in"),
    ],
    kind: "write",
    scope: "publish",
    handler: internal.agentApi.docsPublish,
    handlerName: "agentApi:docsPublish",
    models: [
      "model/access:requireKeyScope",
      "model/shared:requireLogicalId",
      "model/agentDocs:requireDocByKey",
      "model/agentDocs:resolveDocScope",
      "model/docs:publishAgentDoc",
    ],
  },
];

/** Whether a key holding `scopes` may call `route` (`any`: every valid key; a list: any one of them). */
export function routeCallable(
  route: Pick<AgentRouteDef, "scope">,
  scopes: readonly string[],
): boolean {
  if (route.scope === "any") return true;
  if (typeof route.scope === "string") return scopes.includes(route.scope);
  return route.scope.some((scope) => scopes.includes(scope));
}

export type AgentCatalogRoute = {
  name: string;
  path: string;
  kind: "read" | "write";
  scope: AgentRouteScopeSpec;
  summary: string;
  args: readonly AgentRouteArg[];
  maxBodyBytes: number;
  /** `true` when the asking key's scopes admit the route. */
  callable: boolean;
};

/**
 * `agent.catalog`: the route table as data, built from `AGENT_ROUTES` itself so the catalog cannot
 * drift from what is registered. Nothing in it depends on the workspace.
 */
export function describeAgentRoutes(scopes: readonly string[]): AgentCatalogRoute[] {
  return AGENT_ROUTES.map((route) => ({
    name: route.name,
    path: `/agent/v1/${route.name}`,
    kind: route.kind,
    scope: route.scope,
    summary: route.summary,
    args: route.args,
    maxBodyBytes: route.maxBodyBytes ?? MAX_AGENT_BODY_BYTES,
    callable: routeCallable(route, scopes),
  }));
}

/**
 * The first statement of a route handler: the table's scope for `name`, checked on the key. An
 * unknown name is `INTERNAL`; `tests/agentRoutes.test.ts` runs every route's scope check.
 */
export function requireRouteScope(access: Access, name: string): void {
  const def = AGENT_ROUTES.find((route) => route.name === name);
  if (def === undefined) throw appError("INTERNAL", `Unknown agent route ${name}`);
  if (def.scope === "any") return;
  if (typeof def.scope === "string") {
    requireKeyScope(access, def.scope);
    return;
  }
  const matched = def.scope.find((scope) => access.agentKey?.scopes.includes(scope));
  requireKeyScope(access, matched ?? def.scope[0]!);
}

const SAFE_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function requireArgumentNames(def: AgentRouteDef, body: Record<string, unknown>): void {
  const unknown = Object.keys(body).find((name) => !def.args.some((arg) => arg.name === name));
  if (unknown !== undefined) {
    const field = SAFE_NAME.test(unknown) ? unknown : undefined;
    const message =
      field === undefined ? "An unknown argument was sent." : `Unknown argument "${field}".`;
    throw appError("VALIDATION", message, {
      reason: "unknown_field",
      ...(field === undefined ? {} : { field }),
    });
  }
  const missing = def.args.find((arg) => arg.required && body[arg.name] === undefined);
  if (missing !== undefined) {
    throw appError("VALIDATION", `Missing required argument "${missing.name}".`, {
      reason: "missing_field",
      field: missing.name,
    });
  }
}

/**
 * Registers `POST /agent/v1/<name>`. The action authorizes nothing and never touches the platform
 * auth context: it checks the request's shape, hashes the key, debits a write (its own mutation, so
 * the debit commits even when the write fails) and calls the internal handler with the hash.
 */
export function agentRoute(http: HttpRouter, def: AgentRouteDef): void {
  http.route({
    path: `/agent/v1/${def.name}`,
    method: "POST",
    handler: httpAction(async (ctx, request) => {
      const parsed = await parseAgentRequest(
        request,
        def.maxBodyBytes === undefined ? {} : { maxBodyBytes: def.maxBodyBytes },
      );
      if (!parsed.ok) return parsed.response;
      const { keyHash, source, body } = parsed;
      const args = { ...body, keyHash, source };
      try {
        if (def.kind === "write") {
          const debit = await ctx.runMutation(internal.agentAuth.debitWrite, { keyHash });
          emitMeterTag({ ws: debit.workspaceId, act: "agent", op: "http" });
          if (!debit.ok) {
            if (debit.hardCap) throw appError("QUOTA_EXCEEDED", errorCopy("QUOTA_EXCEEDED", ""));
            return rateLimitedResponse(debit.retryAfterMs, debit.reason);
          }
          if (def.personalData === true) requireArgumentNames(def, body);
          return okResponse(await ctx.runMutation(def.handler, args));
        }
        const result = await ctx.runQuery(def.handler, args);
        emitMeterTag({ ws: result._agentMeta.ws, act: "agent", op: "http" });
        if (shouldTouchAgentKey(result._agentMeta.lastUsedAt, Date.now())) {
          try {
            await ctx.runMutation(internal.agentAuth.touchKey, { keyHash });
          } catch {
            // `lastUsedAt` is bookkeeping: a failed touch must not fail a read that succeeded.
          }
        }
        return okResponse(result.data);
      } catch (error) {
        return errorResponse(error);
      }
    }),
  });
}
