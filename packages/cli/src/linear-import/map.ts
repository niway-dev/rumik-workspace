import type { AgentContext, AgentTeamContext, StatusRow } from "@rumik/agent-sdk";
import {
  bodyMarkdown,
  KEPT_AS_CODE,
  LEFT_AS_TEXT,
  toDocument,
  type ProseDoc,
} from "@rumik/linear-importer/convert";
import type { LinearIssue, LinearReference } from "@rumik/linear-importer/linear";
import { shellQuote, type NextStep } from "../nextStep";

export type ImportWarning = NextStep & {
  warning: string;
  // See docs/features/cli.md (How it works), next steps.
  beforeWriteOnly?: boolean;
};

export const importWarning = (
  warning: string,
  next?: string,
  guide: NextStep["guide"] = "import",
): ImportWarning => (next === undefined ? { warning, guide } : { warning, guide, next });

/** Linear state type to Rumik status category. `triage` has no counterpart and is reported. */
const STATE_CATEGORY: Record<string, StatusRow["category"]> = {
  backlog: "backlog",
  unstarted: "unstarted",
  started: "started",
  completed: "completed",
  canceled: "canceled",
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What one Linear issue becomes in Rumik, and every value that had no counterpart. */
export type MappedIssue = {
  title: string;
  description: ProseDoc;
  status?: string;
  priority: number;
  labels: { id: string; name: string }[];
  project?: string;
  estimate?: number;
  startDate?: string;
  dueDate?: string;
  warnings: ImportWarning[];
};

/**
 * The status of a Linear issue in the Rumik team: the status with the same name when there is one,
 * else the first status of the category the Linear state type stands for. Nothing found means the
 * server's default status, and a warning says so.
 */
function mapStatus(
  issue: LinearIssue,
  reference: LinearReference,
  team: AgentTeamContext,
  warnings: ImportWarning[],
): string | undefined {
  const state = reference.states.find((s) => s.id === issue.stateId);
  const byName =
    state === undefined ? undefined : team.statuses.find((s) => same(s.name, state.name));
  if (byName !== undefined) return byName.name;
  const category = STATE_CATEGORY[issue.stateType];
  const byCategory =
    category === undefined ? undefined : team.statuses.find((s) => s.category === category);
  if (byCategory !== undefined) return byCategory.name;
  warnings.push(
    importWarning(
      `Linear state "${state?.name ?? issue.stateType}" has no Rumik status; the team's default status was used`,
      `rumik context --team ${team.teamKey}`,
    ),
  );
  return undefined;
}

/** Maps one Linear issue onto the Rumik team the key can write to. Pure: it calls nothing. */
export function mapIssue(
  issue: LinearIssue,
  reference: LinearReference,
  context: AgentContext,
  team: AgentTeamContext,
): MappedIssue {
  const warnings: ImportWarning[] = [];

  const converted = toDocument(bodyMarkdown(issue));
  if (converted.repairs.some((repair) => repair.action === KEPT_AS_CODE)) {
    warnings.push(
      importWarning(
        "Part of the description could not be converted from Markdown and was kept as a code block",
        undefined,
        "markdown",
      ),
    );
  }
  if (converted.repairs.some((repair) => repair.action === LEFT_AS_TEXT)) {
    warnings.push(
      importWarning(
        "Some footnotes or reference links were left as written, because writing each one inline would make the description too large",
        undefined,
        "markdown",
      ),
    );
  }
  if (converted.repairs.some((repair) => repair.construct.startsWith("url:"))) {
    warnings.push(
      importWarning(
        "Links or images whose URL is not http, https, mailto or relative were removed from the description; their text stays",
        undefined,
        "markdown",
      ),
    );
  }
  if (converted.repairs.some((repair) => repair.construct === "htmlComment")) {
    warnings.push(
      importWarning("HTML comments were removed from the description", undefined, "markdown"),
    );
  }

  let priority = issue.priority;
  if (!Number.isInteger(priority) || priority < 0 || priority > 4) {
    warnings.push(importWarning(`Priority ${issue.priority} is outside 0 to 4; 0 (none) was used`));
    priority = 0;
  }

  let estimate: number | undefined;
  if (issue.estimate !== null) {
    if (Number.isInteger(issue.estimate) && issue.estimate >= 0) estimate = issue.estimate;
    else
      warnings.push(
        importWarning(`Estimate ${issue.estimate} is not a whole number; it was dropped`),
      );
  }
  const dueDate = issue.dueDate ?? undefined;
  // Linear has no planned start on an issue; the day it moved to a started state is the closest value.
  let startDate = issue.startedAt === null ? undefined : issue.startedAt.slice(0, 10);
  if (startDate !== undefined && dueDate !== undefined && startDate > dueDate) {
    warnings.push(
      importWarning("The issue started after its due date; the start date was dropped"),
    );
    startDate = undefined;
  }

  const labelRows = [...team.labels, ...context.workspace.labels];
  const labels: MappedIssue["labels"] = [];
  for (const id of issue.labelIds) {
    const linear = reference.labels.find((l) => l.id === id);
    if (linear === undefined) continue;
    const row = labelRows.find((l) => same(l.name, linear.name));
    if (row === undefined) {
      warnings.push(
        importWarning(
          `Label "${linear.name}" does not exist in Rumik; it was left off`,
          "rumik capabilities",
        ),
      );
    } else if (!labels.some((l) => l.id === row.id)) {
      labels.push({ id: row.id, name: row.name });
    }
  }

  let project: string | undefined;
  if (issue.projectId !== null) {
    const linear = reference.projects.find((p) => p.id === issue.projectId);
    const row =
      linear === undefined
        ? undefined
        : [...team.projects, ...context.workspace.projects].find((p) => same(p.name, linear.name));
    if (row === undefined) {
      const quoted = linear === undefined ? undefined : shellQuote(linear.name);
      warnings.push({
        ...importWarning(
          `Project "${linear?.name ?? issue.projectId}" does not exist in Rumik; the project was left empty`,
          quoted === undefined
            ? undefined
            : `rumik projects create --team ${team.teamKey} --name=${quoted}`,
        ),
        beforeWriteOnly: true,
      });
    } else project = row.name;
  }

  const status = mapStatus(issue, reference, team, warnings);
  return {
    title: issue.title,
    description: converted.content,
    priority,
    labels,
    warnings,
    ...(status === undefined ? {} : { status }),
    ...(project === undefined ? {} : { project }),
    ...(estimate === undefined ? {} : { estimate }),
    ...(startDate === undefined ? {} : { startDate }),
    ...(dueDate === undefined ? {} : { dueDate }),
  };
}

/** `2026-01-11 09:00 UTC`: the moment a comment was written, in a form that never depends on the reader's zone. */
function utc(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

/** The comment text Rumik receives: who wrote it and when in Linear, then the Linear body unchanged. */
export function commentBody(comment: {
  body: string;
  createdAt: string;
  authorName: string | null;
  authorEmail: string | null;
}): string {
  const author = comment.authorName ?? comment.authorEmail ?? "an unknown Linear user";
  return `_Originally posted by ${author} on ${utc(comment.createdAt)}_\n\n${comment.body.trim()}`;
}

/** Oldest first, a parent before its children, so a sub-issue can point at an issue that exists. */
export function parentsFirst(issues: LinearIssue[]): LinearIssue[] {
  const sorted = [...issues].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const byId = new Map(sorted.map((issue) => [issue.id, issue]));
  const seen = new Set<string>();
  const out: LinearIssue[] = [];
  const visit = (issue: LinearIssue) => {
    if (seen.has(issue.id)) return;
    seen.add(issue.id);
    const parent = issue.parentId === null ? undefined : byId.get(issue.parentId);
    if (parent !== undefined) visit(parent);
    out.push(issue);
  };
  sorted.forEach(visit);
  return out;
}
