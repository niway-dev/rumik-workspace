import type { AgentContext, AgentTeamContext, StatusRow } from "@rumik/agent-sdk";
import { stripEmails } from "@rumik/domain/people";
import {
  bodyMarkdown,
  KEPT_AS_CODE,
  LEFT_AS_TEXT,
  toDocument,
  type ProseDoc,
  type Repair,
} from "@rumik/linear-importer/convert";
import type { LinearIssue, LinearReference } from "@rumik/linear-importer/linear";
import { shellQuote, type NextStep } from "../nextStep";

export type WarningCode =
  | "assignee_not_imported"
  | "comment_failed"
  | "description_as_code"
  | "description_block_as_code"
  | "description_over_draft_limit"
  | "description_references_left"
  | "drafts_only"
  | "estimate_dropped"
  | "html_comment_removed"
  | "issue_deleted"
  | "issue_existing"
  | "label_group_dropped"
  | "label_missing"
  | "label_unknown"
  | "parent_dropped"
  | "priority_out_of_range"
  | "project_missing"
  | "scope_missing"
  | "start_date_dropped"
  | "status_defaulted"
  | "status_replaced"
  | "stopped_at_cap"
  | "url_removed";

export type WarningField =
  | "assignee"
  | "comments"
  | "description"
  | "estimate"
  | "issue"
  | "labels"
  | "parent"
  | "priority"
  | "project"
  | "startDate"
  | "status";

/** Every warning is something the import lost or changed: docs/features/cli.md (How it works). */
export type Warning = NextStep & {
  code: WarningCode;
  message: string;
  field: WarningField;
};

export type ImportWarning = Warning & {
  // See docs/features/cli.md (How it works), next steps.
  beforeWriteOnly?: boolean;
};

export function importWarning(
  code: WarningCode,
  field: WarningField,
  message: string,
  extra: { next?: string; guide?: NextStep["guide"]; beforeWriteOnly?: boolean } = {},
): ImportWarning {
  const { next, guide = "import", beforeWriteOnly } = extra;
  return {
    code,
    message,
    field,
    guide,
    ...(next === undefined ? {} : { next }),
    ...(beforeWriteOnly === true ? { beforeWriteOnly } : {}),
  };
}

/** Linear state type to Rumik status category. `triage` has no counterpart and is reported. */
const STATE_CATEGORY: Record<string, StatusRow["category"]> = {
  backlog: "backlog",
  unstarted: "unstarted",
  started: "started",
  completed: "completed",
  canceled: "canceled",
  duplicate: "canceled",
};

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** What one Linear issue becomes in Rumik, and every value that had no counterpart. */
export type MappedIssue = {
  title: string;
  description: ProseDoc;
  repairs: Repair[];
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
 * server's default status. Both fallbacks are reported.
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
  const name = state?.name ?? issue.stateType;
  const category = STATE_CATEGORY[issue.stateType];
  const byCategory =
    category === undefined ? undefined : team.statuses.find((s) => s.category === category);
  const next = { next: `rumik context --team ${team.teamKey}` };
  if (byCategory !== undefined) {
    warnings.push(
      importWarning(
        "status_replaced",
        "status",
        `Linear status "${name}" does not exist in Rumik; "${byCategory.name}" was used`,
        next,
      ),
    );
    return byCategory.name;
  }
  warnings.push(
    importWarning(
      "status_defaulted",
      "status",
      `Linear status "${name}" (${issue.stateType}) has no Rumik counterpart; the team's default status was used`,
      next,
    ),
  );
  return undefined;
}

/** The blocks before the importer's footer; the repair may add definitions after it. */
function beforeFooter(content: ProseDoc): { type?: string }[] {
  const blocks = (content.content ?? []) as { type?: string }[];
  const rule = blocks.findLastIndex(
    (block, index) => block.type === "horizontalRule" && blocks[index + 1]?.type === "paragraph",
  );
  return rule === -1 ? blocks : blocks.slice(0, rule);
}

function descriptionWarnings(content: ProseDoc, repairs: readonly Repair[]): ImportWarning[] {
  const warnings: ImportWarning[] = [];
  const markdown = { guide: "markdown" as const };
  const failed = repairs.find((repair) => repair.construct === "conversionError");
  const kept = repairs.filter((repair) => repair.action === KEPT_AS_CODE);
  const body = beforeFooter(content);
  const everything =
    body.every((block) => block.type === "codeBlock") && kept.length >= body.length;
  if (failed !== undefined || (kept.length > 0 && everything)) {
    const reason = failed?.reason === undefined ? "" : ` (${failed.reason})`;
    warnings.push(
      importWarning(
        "description_as_code",
        "description",
        `The whole description could not be converted from Markdown and was kept as a code block${reason}`,
        markdown,
      ),
    );
  } else if (kept.length > 0) {
    warnings.push(
      importWarning(
        "description_block_as_code",
        "description",
        "Part of the description could not be converted from Markdown and was kept as a code block",
        markdown,
      ),
    );
  }
  if (repairs.some((repair) => repair.action === LEFT_AS_TEXT)) {
    warnings.push(
      importWarning(
        "description_references_left",
        "description",
        "Some footnotes or reference links were left as written, because writing each one inline would make the description too large",
        markdown,
      ),
    );
  }
  if (repairs.some((repair) => repair.construct.startsWith("url:"))) {
    warnings.push(
      importWarning(
        "url_removed",
        "description",
        "Links or images whose URL is not http, https, mailto or relative were removed from the description; their text stays",
        markdown,
      ),
    );
  }
  if (repairs.some((repair) => repair.construct === "htmlComment")) {
    warnings.push(
      importWarning(
        "html_comment_removed",
        "description",
        "HTML comments were removed from the description",
        markdown,
      ),
    );
  }
  return warnings;
}

/** Maps one Linear issue onto the Rumik team the key can write to. Pure: it calls nothing. */
export function mapIssue(
  issue: LinearIssue,
  reference: LinearReference,
  context: AgentContext,
  team: AgentTeamContext,
): MappedIssue {
  const converted = toDocument(bodyMarkdown(issue));
  const warnings = descriptionWarnings(converted.content, converted.repairs);

  if (issue.assigneeEmail !== null) {
    warnings.push(
      importWarning(
        "assignee_not_imported",
        "assignee",
        "The assignee was not imported (the agent API cannot look up members)",
        { next: "rumik capabilities" },
      ),
    );
  }

  let priority = issue.priority;
  if (!Number.isInteger(priority) || priority < 0 || priority > 4) {
    warnings.push(
      importWarning(
        "priority_out_of_range",
        "priority",
        `Priority ${issue.priority} is outside 0 to 4; 0 (none) was used`,
      ),
    );
    priority = 0;
  }

  let estimate: number | undefined;
  if (issue.estimate !== null) {
    if (Number.isInteger(issue.estimate) && issue.estimate >= 0) estimate = issue.estimate;
    else
      warnings.push(
        importWarning(
          "estimate_dropped",
          "estimate",
          `Estimate ${issue.estimate} is not a whole number; it was dropped`,
        ),
      );
  }
  const dueDate = issue.dueDate ?? undefined;
  // Linear has no planned start on an issue; the day it moved to a started state is the closest value.
  let startDate = issue.startedAt === null ? undefined : issue.startedAt.slice(0, 10);
  if (startDate !== undefined && dueDate !== undefined && startDate > dueDate) {
    warnings.push(
      importWarning(
        "start_date_dropped",
        "startDate",
        "The issue started after its due date; the start date was dropped",
      ),
    );
    startDate = undefined;
  }

  const labelRows = [...team.labels, ...context.workspace.labels];
  const labels: MappedIssue["labels"] = [];
  for (const id of issue.labelIds) {
    const linear = reference.labels.find((l) => l.id === id);
    if (linear === undefined) {
      warnings.push(
        importWarning(
          "label_unknown",
          "labels",
          `Linear did not list the label ${id} of this issue; it was left off`,
        ),
      );
      continue;
    }
    const row = labelRows.find((l) => same(l.name, linear.name));
    if (row === undefined) {
      warnings.push(
        importWarning(
          "label_missing",
          "labels",
          `Label "${linear.name}" does not exist in Rumik; it was left off`,
          { next: "rumik capabilities" },
        ),
      );
      continue;
    }
    if (!labels.some((l) => l.id === row.id)) labels.push({ id: row.id, name: row.name });
    const group = reference.labels.find((l) => l.id === linear.parentId);
    if (group !== undefined) {
      warnings.push(
        importWarning(
          "label_group_dropped",
          "labels",
          `Label "${linear.name}" is in the Linear label group "${group.name}"; the label was kept without its group`,
        ),
      );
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
      warnings.push(
        importWarning(
          "project_missing",
          "project",
          `Project "${linear?.name ?? issue.projectId}" does not exist in Rumik; the project was left empty`,
          {
            ...(quoted === undefined
              ? {}
              : { next: `rumik projects create --team ${team.teamKey} --name=${quoted}` }),
            beforeWriteOnly: true,
          },
        ),
      );
    } else project = row.name;
  }

  const status = mapStatus(issue, reference, team, warnings);
  return {
    title: issue.title,
    description: converted.content,
    repairs: converted.repairs,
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
}): string {
  // Never an email, not even as the name: docs/features/cli.md (How it works), the import.
  const author = stripEmails(comment.authorName ?? "") || "an unknown Linear user";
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
