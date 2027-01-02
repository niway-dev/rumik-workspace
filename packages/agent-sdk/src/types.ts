import type {
  WorkflowDocument,
  WorkflowRuleDocument,
  WorkflowStatusDocument,
} from "@rumik/domain/workflow";
import type { ProseMirrorDoc } from "./markdown";
import type { KeyScope } from "./routes";

// Response shapes of `/agent/v1/*`. They mirror the server's model types, kept to the fields a client
// relies on; `packages/convex-api/tests/agentSdkContract.test.ts` runs every route and checks the
// answers still carry them. Extra fields the server adds pass through untouched.

export type StatusCategory =
  | "backlog"
  | "unstarted"
  | "started"
  | "review"
  | "completed"
  | "canceled";

export type IssueView = {
  id: string;
  /** `RMK-12`. */
  key: string;
  number: number;
  title: string;
  scopeKey: string;
  statusId: string;
  priority: number;
  labelIds: string[];
  rev: number;
  assigneeMemberId?: string;
  projectId?: string;
  parentIssueId?: string;
  specDocId?: string;
  docIds?: string[];
  archivedAt?: number;
  /** Set while the issue is in the Trash; `archivedAt` is then set too. */
  deletedAt?: number;
  [field: string]: unknown;
};

export type LeaseHolder = {
  agentId?: string;
  agentName?: string;
  expiresAt: number;
  runUrl?: string;
  [field: string]: unknown;
};
export type LeaseView = { id: string; issueId: string; rev: number; holder: LeaseHolder | null };

export type WhoAmI = {
  agent: { id: string; name: string };
  delegator: { id: string; displayName: string };
  workspace: { id: string; name: string; slug: string; issuePrefix: string };
  scopes: KeyScope[];
  personalScope: boolean;
  teams: { id: string; key: string; name: string }[];
  keyExpiresAt?: number;
  context?: AgentContext;
};

export type NamedRow = { id: string; name: string; [field: string]: unknown };
export type StatusRow = NamedRow & { category: StatusCategory };
export type LabelRow = NamedRow & { scopeKey: string };
export type ProjectRow = NamedRow & { scopeKey: string };
/** `created: false` means the team or the workspace already had a project of that name. */
export type ProjectCreateResult = {
  projectId: string;
  name: string;
  scopeKey: string;
  created: boolean;
};

/** `created: false` means the team or the workspace already had a label of that name. */
export type LabelCreateResult = {
  labelId: string;
  name: string;
  color: string;
  scopeKey: string;
  created: boolean;
};

export type TeamCreateResult = { teamId: string; name: string; key: string };

/** Where an imported issue came from. `personExternalId` names one of the call's `people`. */
export type ImportedIssueInput = {
  issueId: string;
  externalId: string;
  identifier: string;
  url: string;
  /** Epoch milliseconds. */
  originalCreatedAt: number;
  personExternalId?: string;
};

/**
 * An unmatched assignee of the source tool. Personal data: send it only after the person agreed to
 * the consent notice (`PEOPLE_IMPORT_NOTICE`), with a key that holds `people:import`.
 */
export type ImportedPersonInput = { externalId: string; name: string; email: string };

export type ImportRecordResult = { recorded: number; people: number };

/** An imported person with issues in the team. Never an email. */
export type ImportedPerson = {
  personId: string;
  name: string;
  issueCount: number;
  /** `issueCount` is a lower bound: this person has more issues than one call counts. */
  moreIssues?: true;
  /** The active member with the same email. */
  member?: { id: string; displayName: string };
};

/**
 * `more: true`: call again with `cursor`. `skipped` issues are archived or in the Trash and stay
 * linked.
 */
export type ImportAssignResult = {
  assigned: number;
  kept: number;
  skipped: number;
  more: boolean;
  cursor?: string;
};

export type ImportForgetResult = { issues: number; people: number; more: boolean };

export type AgentTeamContext = {
  teamKey: string;
  teamId: string;
  statuses: StatusRow[];
  labels: LabelRow[];
  projects: ProjectRow[];
};

export type AgentContext = {
  workspace: { labels: LabelRow[]; projects: ProjectRow[] };
  teams: AgentTeamContext[];
};

export type CatalogRoute = {
  name: string;
  path: string;
  kind: "read" | "write";
  scope: "any" | KeyScope | KeyScope[];
  summary: string;
  args: { name: string; type: string; required: boolean; description: string }[];
  maxBodyBytes: number;
  callable: boolean;
};

export type IssuePage = { issues: IssueView[]; nextCursor: string | null };

export type IssueDetail = {
  issue: IssueView;
  lease: LeaseView | null;
  description: { doc: ProseMirrorDoc; bodyRev: number } | null;
  branchName: string;
  docs?: LinkedDoc[];
};

export type LinkedDoc = { id: string; key: string };

export type IssueActivityEntry = {
  seq: number;
  rev: number;
  kind: "create" | "update" | "archive" | "move";
  actor: { kind: string; id: string; name: string };
  onBehalfOf?: { kind: string; id: string; name: string };
  patch: Record<string, unknown>;
  createdAt: number;
};
export type IssueActivity = { activity: IssueActivityEntry[]; truncated: boolean };

/** `attachments.get`: the file's facts and a signed URL, valid until `expiresAt` (1 to 2 hours). */
export type AttachmentView = {
  id: string;
  rootKind: "issue" | "doc";
  rootId: string;
  state: "attached" | "orphaned";
  contentType: string;
  size: number;
  fileName?: string;
  url: string;
  expiresAt: number;
};

export type StartedIssue = { issue: IssueView; branchName: string; lease: LeaseView };

export type CommentView = {
  id: string;
  rootId: string;
  parentCommentId?: string;
  body: string;
  author: { kind: string; id: string };
  createdAt: number;
  editedAt?: number;
  deletedAt?: number;
};

export type DocView = {
  id: string;
  /** `DOC-3`. */
  key: string;
  number: number;
  title: string;
  scopeKey: string;
  rev: number;
  status: string;
  tags: string[];
  access: string;
  live: boolean;
  /** Set when the body only changes when a person publishes it; absent means live. */
  editMode?: "publish";
  teamKey?: string;
  icon?: string;
  [field: string]: unknown;
};
export type DocPage = { docs: DocView[]; nextCursor: string | null };
export type DocLink = {
  targetKind: "issue" | "doc" | "ghost";
  targetKey: string;
  targetId?: string;
  label?: string;
};
export type DocDetail = {
  doc: DocView;
  bodyRev: number;
  content: ProseMirrorDoc | null;
  links: DocLink[];
};

export type { WorkflowDocument, WorkflowRuleDocument, WorkflowStatusDocument };

export type WorkflowUnlinkedRule = WorkflowRuleDocument & { repoLinkId: string };

export type WorkflowShowResult = {
  statuses: WorkflowStatusDocument[];
  rules: WorkflowRuleDocument[];
  unlinkedRepoRules: WorkflowUnlinkedRule[];
};

export type WorkflowChange =
  | { kind: "status.create"; name: string; category: StatusCategory; position: number }
  | { kind: "status.rename"; from: string; to: string }
  | { kind: "rule.create"; rule: WorkflowRuleDocument; position: number }
  | { kind: "rule.reorder"; rule: WorkflowRuleDocument; from: number; to: number }
  | { kind: "rule.archive"; rule: WorkflowRuleDocument; position: number };

export type WorkflowApplyResult = { changes: WorkflowChange[] };

export type DocCreateResult = {
  draft: boolean;
  docId: string;
  number: number;
  key: string;
  bodyRev?: number;
};
export type DocUpdateResult = {
  rev: number;
  bodyRev?: number;
  /** The body was merged into a live editing session, and `bodyRev` is absent. */
  merged?: boolean;
  /**
   * The merged body of that session, which `docs.get` shows only after it materializes. Absent for
   * a key without the `read` scope and from servers older than this field.
   */
  content?: ProseMirrorDoc;
};
