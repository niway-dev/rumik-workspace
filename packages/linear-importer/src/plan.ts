import { bodyMarkdown, toDocument, type Repair } from "./convert";
import type { LinearData, LinearIssue } from "./linear";

/** What `linearImport:describeTarget` returns: the Rumik workspace the import writes into. */
export type Target = {
  workspaceId: string;
  issuePrefix: string;
  actingMemberId: string;
  /** Rumik teams the acting member belongs to: an owner or admin writes team items only there. */
  actingTeamIds: string[];
  members: { id: string; email: string; displayName: string; role: string }[];
  teams: { id: string; key: string; name: string }[];
  statuses: { id: string; teamId: string; name: string; category: string }[];
  labels: { id: string; scopeKey: string; name: string }[];
  projects: { id: string; scopeKey: string; name: string }[];
};

export type StatusCategory =
  | "backlog"
  | "unstarted"
  | "started"
  | "review"
  | "completed"
  | "canceled";
export type ProjectState = "planned" | "started" | "paused" | "completed" | "canceled";

/**
 * One object to import. The shape mirrors the `itemValidator` in
 * `packages/convex-api/convex/linearImport.ts`, which rejects anything else at runtime.
 */
export type ImportItem =
  | { kind: "status"; linearId: string; teamId: string; name: string; category: StatusCategory }
  | { kind: "label"; linearId: string; scopeKey: string; name: string; color: string }
  | {
      kind: "project";
      linearId: string;
      scopeKey: string;
      name: string;
      state?: ProjectState;
      leadEmail?: string;
      startDate?: string;
      targetDate?: string;
    }
  | {
      kind: "issue";
      linearId: string;
      teamId: string;
      title: string;
      statusLinearId?: string;
      priority: number;
      labelLinearIds: string[];
      assigneeEmail?: string;
      projectLinearId?: string;
      parentLinearId?: string;
      estimate?: number;
      startDate?: string;
      dueDate?: string;
      /** The ProseMirror document as JSON text (Convex limits value nesting, so it is sent as a string). */
      contentJson: string;
    }
  | {
      kind: "comment";
      linearId: string;
      issueLinearId: string;
      parentLinearId?: string;
      body: string;
      authorName?: string;
      authorEmail?: string;
      createdAt: string;
    };

export type ImportKind = ImportItem["kind"];
export const IMPORT_ORDER: readonly ImportKind[] = [
  "status",
  "label",
  "project",
  "issue",
  "comment",
];

/** A thing the importer could not map. `error` stops a real run; `warning` is reported and the import goes on. */
export type Gap = { level: "error" | "warning"; message: string; count: number };

export type Plan = {
  items: ImportItem[];
  gaps: Gap[];
  /** Linear objects left out on purpose, by reason (not an error). */
  skipped: { reason: string; count: number }[];
  /** What was changed in a description so it could convert. */
  repairs: (Repair & { issue: string })[];
};

export type PlanInput = {
  linear: LinearData;
  target: Target;
  /** Linear team key to Rumik team key. */
  teamMap: Record<string, string>;
  includeClosed: boolean;
};

/** Linear state type to Rumik status category. `triage` has no counterpart and is reported. */
const STATE_CATEGORY: Record<string, StatusCategory> = {
  backlog: "backlog",
  unstarted: "unstarted",
  started: "started",
  completed: "completed",
  canceled: "canceled",
};

/** Linear has a `backlog` project state; Rumik starts a project at `planned`. */
const PROJECT_STATE: Record<string, ProjectState> = {
  backlog: "planned",
  planned: "planned",
  started: "started",
  paused: "paused",
  completed: "completed",
  canceled: "canceled",
};

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const CLOSED = new Set(["completed", "canceled"]);
const sameEmail = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** Parents before their children, otherwise the order given (creation order). */
function parentsFirst(issues: LinearIssue[]): LinearIssue[] {
  const byId = new Map(issues.map((issue) => [issue.id, issue]));
  const seen = new Set<string>();
  const out: LinearIssue[] = [];
  const visit = (issue: LinearIssue) => {
    if (seen.has(issue.id)) return;
    seen.add(issue.id);
    const parent = issue.parentId === null ? undefined : byId.get(issue.parentId);
    if (parent !== undefined) visit(parent);
    out.push(issue);
  };
  issues.forEach(visit);
  return out;
}

/**
 * Pure: turns what Linear returned and what the Rumik workspace holds into the ordered list of
 * objects to import, and every place a value had no counterpart. It writes nothing and calls no
 * network, so `--dry-run` and the real run build the same plan.
 */
export function buildPlan(input: PlanInput): Plan {
  const { linear, target, teamMap, includeClosed } = input;
  const items: ImportItem[] = [];
  const gaps = new Map<string, Gap>();
  const skipped = new Map<string, number>();
  const repairs: Plan["repairs"] = [];
  const gap = (level: Gap["level"], message: string) => {
    const key = `${level}|${message}`;
    const found = gaps.get(key);
    if (found === undefined) gaps.set(key, { level, message, count: 1 });
    else found.count += 1;
  };
  const skip = (reason: string) => skipped.set(reason, (skipped.get(reason) ?? 0) + 1);

  // Teams: only the ones the owner mapped, and only when both sides exist.
  const teams = new Map<string, { linearKey: string; rumikId: string }>();
  if (Object.keys(teamMap).length === 0) {
    gap("error", "No team mapping given: pass --team <LINEAR_KEY>=<RUMIK_KEY> at least once");
  }
  for (const [linearKey, rumikKey] of Object.entries(teamMap)) {
    const linearTeam = linear.teams.find((t) => t.key.toUpperCase() === linearKey.toUpperCase());
    const rumikTeam = target.teams.find((t) => t.key.toUpperCase() === rumikKey.toUpperCase());
    if (linearTeam === undefined) gap("error", `Linear has no team with key ${linearKey}`);
    if (rumikTeam === undefined) {
      gap("error", `The Rumik workspace has no team with key ${rumikKey}; create it first`);
    }
    if (rumikTeam !== undefined && !target.actingTeamIds.includes(rumikTeam.id)) {
      gap(
        "error",
        `The importing member is not in the Rumik team ${rumikKey}; an owner or admin writes team items only in teams they belong to. Add them to the team or pass --as <member email>`,
      );
    }
    if (linearTeam !== undefined && rumikTeam !== undefined) {
      teams.set(linearTeam.id, { linearKey: linearTeam.key, rumikId: rumikTeam.id });
    }
  }
  const rumikTeamOf = (linearTeamId: string) => teams.get(linearTeamId)!.rumikId;

  // Workflow statuses, by Linear state type.
  const statusIds = new Set<string>();
  for (const state of linear.states) {
    const team = teams.get(state.teamId);
    if (team === undefined) continue;
    const category = STATE_CATEGORY[state.type];
    if (category === undefined) {
      gap(
        "warning",
        `Linear state "${state.name}" (type ${state.type}, team ${team.linearKey}) has no Rumik status category; its issues get the team's default status`,
      );
      continue;
    }
    statusIds.add(state.id);
    items.push({
      kind: "status",
      linearId: state.id,
      teamId: team.rumikId,
      name: state.name,
      category,
    });
  }

  // Labels: workspace labels go to the workspace, team labels to the mapped team. Label groups are
  // only containers and cannot be put on an issue.
  const labelIds = new Set<string>();
  for (const label of linear.labels) {
    if (label.isGroup) {
      skip("label groups (containers; their child labels are imported)");
      continue;
    }
    if (label.teamId !== null && !teams.has(label.teamId)) {
      skip("labels of teams that are not mapped");
      continue;
    }
    let color = label.color;
    if (!HEX_COLOR.test(color)) {
      gap("warning", `Label "${label.name}" has no #rrggbb color; #808080 was used`);
      color = "#808080";
    }
    labelIds.add(label.id);
    items.push({
      kind: "label",
      linearId: label.id,
      scopeKey: label.teamId === null ? "ws" : `team:${rumikTeamOf(label.teamId)}`,
      name: label.name,
      color,
    });
  }

  // Projects that touch a mapped team. One mapped team gives a team project, several a workspace one.
  const projectIds = new Set<string>();
  for (const project of linear.projects) {
    const mapped = project.teamIds.filter((id) => teams.has(id));
    if (mapped.length === 0) {
      skip("projects with no mapped team");
      continue;
    }
    const state = PROJECT_STATE[project.state];
    if (state === undefined) {
      gap("warning", `Linear project state "${project.state}" is unknown; "planned" was used`);
    }
    const startDate = project.startDate ?? undefined;
    const targetDate = project.targetDate ?? undefined;
    const reversed = startDate !== undefined && targetDate !== undefined && startDate > targetDate;
    if (reversed)
      gap(
        "warning",
        `Project "${project.name}" starts after its target date; the start was dropped`,
      );
    const lead = project.leadEmail;
    const leadKnown = lead !== null && target.members.some((m) => sameEmail(m.email, lead));
    if (lead !== null && !leadKnown) {
      gap("warning", `Project lead ${lead} is not a Rumik member; the lead is left empty`);
    }
    projectIds.add(project.id);
    items.push({
      kind: "project",
      linearId: project.id,
      scopeKey: mapped.length === 1 ? `team:${rumikTeamOf(mapped[0]!)}` : "ws",
      name: project.name,
      state: state ?? "planned",
      ...(leadKnown ? { leadEmail: lead } : {}),
      ...(startDate !== undefined && !reversed ? { startDate } : {}),
      ...(targetDate === undefined ? {} : { targetDate }),
    });
  }

  // Issues, oldest first, a parent before its children.
  const chosen = linear.issues.filter((issue) => {
    if (!teams.has(issue.teamId)) {
      skip("issues of teams that are not mapped");
      return false;
    }
    if (!includeClosed && CLOSED.has(issue.stateType)) {
      skip("closed issues (pass --include-closed)");
      return false;
    }
    return true;
  });
  const ordered = parentsFirst([...chosen].sort((a, b) => a.createdAt.localeCompare(b.createdAt)));
  const issueIds = new Set(ordered.map((issue) => issue.id));
  for (const issue of ordered) {
    const converted = toDocument(bodyMarkdown(issue));
    for (const repair of converted.repairs) repairs.push({ issue: issue.identifier, ...repair });
    let priority = issue.priority;
    if (!Number.isInteger(priority) || priority < 0 || priority > 4) {
      gap("warning", `Priority ${issue.priority} is outside 0 to 4; 0 (none) was used`);
      priority = 0;
    }
    let estimate: number | undefined;
    if (issue.estimate !== null) {
      if (Number.isInteger(issue.estimate) && issue.estimate >= 0) estimate = issue.estimate;
      else gap("warning", "An estimate is not a whole number; it was dropped");
    }
    const dueDate = issue.dueDate ?? undefined;
    // Linear has no planned start date on an issue; the day it moved to a started state is the closest value.
    let startDate = issue.startedAt === null ? undefined : issue.startedAt.slice(0, 10);
    if (startDate !== undefined && dueDate !== undefined && startDate > dueDate) {
      gap("warning", "An issue started after its due date; the start date was dropped");
      startDate = undefined;
    }
    let statusLinearId: string | undefined;
    if (statusIds.has(issue.stateId)) statusLinearId = issue.stateId;
    else {
      const state = linear.states.find((s) => s.id === issue.stateId);
      gap(
        "warning",
        `Issues in state "${state?.name ?? issue.stateId}" (no Rumik status category) get the team's default status`,
      );
    }
    let assigneeEmail: string | undefined;
    const email = issue.assigneeEmail;
    if (email !== null) {
      if (target.members.some((m) => sameEmail(m.email, email))) assigneeEmail = email;
      else gap("warning", `Assignee ${email} is not a Rumik member; issues are left unassigned`);
    }
    let parentLinearId: string | undefined;
    if (issue.parentId !== null) {
      if (issueIds.has(issue.parentId)) parentLinearId = issue.parentId;
      else gap("warning", "A parent issue is outside the import; the sub-issue link was dropped");
    }
    const keptLabels = issue.labelIds.filter((id) => labelIds.has(id));
    if (keptLabels.length < issue.labelIds.length) {
      gap(
        "warning",
        "An issue carries a label that is not imported (a group or an unmapped team's); it was left off",
      );
    }
    if (issue.projectId !== null && !projectIds.has(issue.projectId)) {
      gap(
        "warning",
        "An issue belongs to a project that is not imported; its project was left empty",
      );
    }
    items.push({
      kind: "issue",
      linearId: issue.id,
      teamId: rumikTeamOf(issue.teamId),
      title: issue.title,
      priority,
      labelLinearIds: keptLabels,
      contentJson: JSON.stringify(converted.content),
      ...(statusLinearId === undefined ? {} : { statusLinearId }),
      ...(assigneeEmail === undefined ? {} : { assigneeEmail }),
      ...(issue.projectId !== null && projectIds.has(issue.projectId)
        ? { projectLinearId: issue.projectId }
        : {}),
      ...(parentLinearId === undefined ? {} : { parentLinearId }),
      ...(estimate === undefined ? {} : { estimate }),
      ...(startDate === undefined ? {} : { startDate }),
      ...(dueDate === undefined ? {} : { dueDate }),
    });
  }

  // Comments, in the order Linear shows them.
  for (const issue of ordered) {
    const sent = new Set<string>();
    for (const comment of issue.comments) {
      if (comment.body.trim() === "") {
        skip("empty comments");
        continue;
      }
      sent.add(comment.id);
      items.push({
        kind: "comment",
        linearId: comment.id,
        issueLinearId: issue.id,
        body: comment.body,
        createdAt: comment.createdAt,
        ...(comment.parentId !== null && sent.has(comment.parentId)
          ? { parentLinearId: comment.parentId }
          : {}),
        ...(comment.authorName === null ? {} : { authorName: comment.authorName }),
        ...(comment.authorEmail === null ? {} : { authorEmail: comment.authorEmail }),
      });
    }
  }

  return {
    items,
    gaps: [...gaps.values()],
    skipped: [...skipped].map(([reason, count]) => ({ reason, count })),
    repairs,
  };
}

export function countByKind(items: ImportItem[]): Record<ImportKind, number> {
  const counts: Record<ImportKind, number> = {
    status: 0,
    label: 0,
    project: 0,
    issue: 0,
    comment: 0,
  };
  for (const item of items) counts[item.kind] += 1;
  return counts;
}
