// Everything a tool returns is Markdown a model can read and quote back: readable keys (`CORE-11`,
// `DOC-3`), names instead of ids, and the revision a later write needs spelled out on its own line.
import type {
  AgentContext,
  CommentView,
  DocDetail,
  DocView,
  IssueActivityEntry,
  IssueDetail,
  IssueView,
  LeaseView,
  RumikApiError,
  WhoAmIWithContext,
} from "@rumik/agent-sdk";

const when = (ms: number) => new Date(ms).toISOString();

/** Id to name lookups from the cached context, so a row reads `Done`, not a UUID. */
export type Names = {
  status(id: string): string;
  labels(ids: readonly string[]): string[];
  project(id: string | undefined): string | undefined;
};

export function namesOf(context: AgentContext | undefined): Names {
  const statuses = new Map<string, string>();
  const labels = new Map<string, string>();
  const projects = new Map<string, string>();
  for (const label of context?.workspace.labels ?? []) labels.set(label.id, label.name);
  for (const project of context?.workspace.projects ?? []) projects.set(project.id, project.name);
  for (const team of context?.teams ?? []) {
    for (const status of team.statuses) statuses.set(status.id, status.name);
    for (const label of team.labels) labels.set(label.id, label.name);
    for (const project of team.projects) projects.set(project.id, project.name);
  }
  return {
    status: (id) => statuses.get(id) ?? id,
    labels: (ids) => ids.map((id) => labels.get(id) ?? id),
    project: (id) => (id === undefined ? undefined : (projects.get(id) ?? id)),
  };
}

export function contextMarkdown(who: WhoAmIWithContext): string {
  const lines = [
    `# Rumik context`,
    ``,
    `- Agent: ${who.agent.name}, acting for ${who.delegator.displayName}`,
    `- Workspace: ${who.workspace.name} (\`${who.workspace.slug}\`)`,
    `- Scopes: ${who.scopes.join(", ") || "none"}`,
    `- Teams: ${who.teams.map((team) => `${team.key} (${team.name})`).join(", ") || "none"}`,
  ];
  if (who.keyExpiresAt !== undefined) lines.push(`- Key expires: ${when(who.keyExpiresAt)}`);
  const { context } = who;
  const names = (rows: readonly { name: string }[]) =>
    rows.map((row) => row.name).join(", ") || "none";
  lines.push(
    ``,
    `## Workspace`,
    `- Labels: ${names(context.workspace.labels)}`,
    `- Projects: ${names(context.workspace.projects)}`,
  );
  for (const team of context.teams) {
    lines.push(
      ``,
      `## Team ${team.teamKey}`,
      `- Statuses: ${team.statuses.map((status) => `${status.name} (${status.category})`).join(", ") || "none"}`,
      `- Labels: ${names(team.labels)}`,
      `- Projects: ${names(team.projects)}`,
    );
  }
  return lines.join("\n");
}

const PRIORITY = ["none", "urgent", "high", "medium", "low"];

function issueFacts(issue: IssueView, names: Names): string[] {
  const labels = names.labels(issue.labelIds);
  const project = names.project(issue.projectId);
  return [
    `- Status: ${names.status(issue.statusId)}`,
    `- Priority: ${PRIORITY[issue.priority] ?? String(issue.priority)}`,
    ...(labels.length === 0 ? [] : [`- Labels: ${labels.join(", ")}`]),
    ...(project === undefined ? [] : [`- Project: ${project}`]),
    `- Revision: ${issue.rev}`,
  ];
}

export function issueListMarkdown(
  issues: readonly IssueView[],
  nextCursor: string | null,
  names: Names,
): string {
  if (issues.length === 0) {
    return nextCursor === null
      ? "No issues match."
      : `No issues matched on this page.\n\nMore issues follow: pass cursor \`${nextCursor}\`.`;
  }
  const rows = issues.map(
    (issue) =>
      `- **${issue.key}** ${issue.title} (${names.status(issue.statusId)}, priority ${PRIORITY[issue.priority] ?? issue.priority})`,
  );
  if (nextCursor !== null) rows.push("", `More issues follow: pass cursor \`${nextCursor}\`.`);
  return rows.join("\n");
}

export function leaseMarkdown(lease: LeaseView | null): string {
  if (lease?.holder === null || lease === null) return "- Lease: none";
  const holder = lease.holder;
  return `- Lease: held by ${holder.agentName ?? "an agent"} until ${when(holder.expiresAt)}${
    holder.runUrl === undefined ? "" : ` (${holder.runUrl})`
  }`;
}

/** The issue's documents by key when `issues.get` named them, else by id; the spec comes first. */
function documentFacts(detail: IssueDetail): string[] {
  const { specDocId, docIds = [] } = detail.issue;
  const keys = new Map((detail.docs ?? []).map((doc) => [doc.id, doc.key]));
  const lines: string[] = [];
  if (specDocId !== undefined) {
    const key = keys.get(specDocId);
    lines.push(
      key === undefined
        ? `- Spec document id (read it first): ${specDocId}`
        : `- Spec document (read it first): ${key}`,
    );
  }
  if (docIds.length > 0) {
    lines.push(
      `- Linked documents (attachments): ${docIds.map((id) => keys.get(id) ?? id).join(", ")}`,
    );
  }
  return lines;
}

export function issueMarkdown(
  detail: IssueDetail & { descriptionMarkdown: string | null },
  comments: readonly CommentView[],
  names: Names,
): string {
  const { issue } = detail;
  const lines = [
    `# ${issue.key}: ${issue.title}`,
    ``,
    ...issueFacts(issue, names),
    leaseMarkdown(detail.lease),
    `- Branch: \`${detail.branchName}\``,
    ...documentFacts(detail),
    `- Description revision: ${detail.description?.bodyRev ?? 0} (pass it as \`descriptionBaseRev\` to change the description)`,
    ``,
    `## Description`,
    ``,
    detail.descriptionMarkdown?.trim() || "_No description._",
  ];
  const live = comments.filter((comment) => comment.deletedAt === undefined);
  lines.push(``, `## Comments (${live.length})`);
  for (const comment of live) {
    lines.push(
      ``,
      `**${comment.author.kind} ${comment.author.id}**, ${when(comment.createdAt)}${
        comment.parentCommentId === undefined ? "" : ` (reply to ${comment.parentCommentId})`
      } \`${comment.id}\``,
      ``,
      comment.body,
    );
  }
  return lines.join("\n");
}

export function activityMarkdown(
  key: string,
  entries: readonly IssueActivityEntry[],
  truncated: boolean,
): string {
  if (entries.length === 0) return `No activity on ${key} in that range.`;
  const lines = [`# Activity on ${key} (newest first)`, ``];
  for (const entry of entries) {
    const who =
      entry.onBehalfOf === undefined
        ? entry.actor.name
        : `${entry.actor.name} for ${entry.onBehalfOf.name}`;
    lines.push(
      `- rev ${entry.rev}, ${when(entry.createdAt)}: ${who} ${entry.kind}d \`${JSON.stringify(entry.patch)}\``,
    );
  }
  if (truncated) lines.push(``, `The list is truncated: pass \`sinceRev\` to narrow it.`);
  return lines.join("\n");
}

export function docMarkdown(detail: DocDetail & { markdown: string }): string {
  const doc: DocView = detail.doc;
  return [
    `# ${doc.key}: ${doc.title}`,
    ``,
    `- Status: ${doc.status}`,
    `- Tags: ${doc.tags.join(", ") || "none"}`,
    `- Scope: ${doc.scopeKey}${doc.teamKey === undefined ? "" : ` (team ${doc.teamKey})`}`,
    `- Access: ${doc.access}${doc.live ? ", being edited live" : ""}`,
    ...(doc.editMode === "publish"
      ? ["- Publish mode: your body edits are saved as a proposal for a person to publish"]
      : []),
    `- Body revision: ${detail.bodyRev} (pass it as \`baseBodyRev\` to change the body)`,
    ``,
    `## Body`,
    ``,
    detail.markdown.trim() || "_No body yet._",
  ].join("\n");
}

/** A failure as the tool result a model can act on: the code, what to fix and the valid choices. */
export function errorMarkdown(error: RumikApiError): string {
  const lines = [`**${error.code}**: ${error.message}`];
  if (error.reason !== undefined) lines.push(`- Reason: ${error.reason}`);
  if (error.field !== undefined) lines.push(`- Field: ${error.field}`);
  if (error.currentRev !== undefined) {
    lines.push(`- Current revision: ${error.currentRev} (read the document again, then retry)`);
  }
  if (error.options !== undefined) lines.push(`- Valid values: ${error.options.join(", ")}`);
  if (error.line !== undefined) {
    lines.push(
      `- Unsupported Markdown at line ${error.line}${error.construct === undefined ? "" : `: ${error.construct}`}`,
    );
  }
  if (error.retryAfterMs !== undefined) {
    lines.push(`- Retry after ${Math.ceil(error.retryAfterMs / 1000)} s`);
  }
  return lines.join("\n");
}
