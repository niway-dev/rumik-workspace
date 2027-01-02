import {
  RumikApiError,
  exitCodeFor,
  type AgentTeamContext,
  type RumikClient,
} from "@rumik/agent-sdk";
import {
  LinearApiError,
  createLinearClient,
  fetchIssueByIdentifier,
  fetchLinearReference,
  fetchTeamIssues,
  type LinearClient,
  type LinearIssue,
  type LinearReference,
} from "@rumik/linear-importer/linear";
import { deriveId } from "../checkout/paths";
import { usageError } from "../errors";
import { nextStepFor, type NextStep } from "../nextStep";
import type { Runtime } from "../runtime";
import {
  commentBody,
  importWarning,
  mapIssue,
  parentsFirst,
  type ImportWarning,
  type MappedIssue,
} from "./map";

export type ImportSource =
  | { kind: "issues"; identifiers: string[] }
  | { kind: "team"; teamKey: string; includeClosed: boolean };

export type ImportOptions = {
  rt: Runtime;
  client: RumikClient;
  apiKey: string;
  /** The Rumik team key the issues are written into. */
  team: string;
  source: ImportSource;
  dryRun: boolean;
  note: (message: string) => void;
};

export type CommentTotals = {
  /** Comments Linear holds for the issue (empty ones are not counted). */
  total: number;
  posted: number;
  failed: number;
  /** Why none were posted, when that was on purpose. */
  skipped?: string;
};

export type IssueOutcome = {
  linear: string;
  url: string;
  title: string;
  /** `planned` is a dry run; `draft` is an issue the key could only stage; `failed` wrote nothing. */
  result: "planned" | "created" | "draft" | "failed";
  key?: string;
  issueId?: string;
  changesetId?: string;
  mapped?: {
    status: string | null;
    priority: number;
    labels: string[];
    project: string | null;
    parent: string | null;
  };
  comments: CommentTotals;
  warnings: string[];
  error?: { code: string; message: string } & NextStep;
};

export type ImportReport = {
  dryRun: boolean;
  team: string;
  source: "issues" | "team";
  /** The key lacks `publish`: issues become private drafts and comments are not posted. */
  draftsOnly: boolean;
  issues: IssueOutcome[];
  /** Notes about the whole run rather than one issue. */
  warnings: string[];
  /** Every warning once, with what to do and the issues it names (none: the whole run). */
  nextSteps: ReportStep[];
};

export type ReportStep = NextStep & { warning: string; issues: string[] };

function addStep(report: ImportReport, found: ImportWarning, issue?: string): void {
  const { warning, guide, beforeWriteOnly } = found;
  let row = report.nextSteps.find((step) => step.warning === warning);
  if (row === undefined) {
    const next = beforeWriteOnly === true && !report.dryRun ? undefined : found.next;
    row = { warning, guide, issues: [], ...(next === undefined ? {} : { next }) };
    report.nextSteps.push(row);
  }
  if (issue !== undefined && !row.issues.includes(issue)) row.issues.push(issue);
}

function warnRun(report: ImportReport, found: ImportWarning): void {
  report.warnings.push(found.warning);
  addStep(report, found);
}

function errorOf(error: RumikApiError): NonNullable<IssueOutcome["error"]> {
  const { guide, next } = nextStepFor(error, { path: ["import", "linear"] });
  return {
    code: error.code,
    message: error.message,
    guide,
    ...(next === undefined || error.code === "VALIDATION" ? {} : { next }),
  };
}

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9]*-\d+$/;

/** `NIW2-890` and `niw2-890` both mean the Linear issue NIW2-890. */
export function parseIdentifiers(inputs: string[]): string[] {
  const out: string[] = [];
  for (const input of inputs) {
    if (!IDENTIFIER.test(input.trim())) {
      throw usageError(
        `"${input}" is not a Linear issue identifier. Expected a team key, a dash and a number, such as NIW2-890.`,
        { field: "ISSUE" },
      );
    }
    const identifier = input.trim().toUpperCase();
    if (!out.includes(identifier)) out.push(identifier);
  }
  return out;
}

/** Linear's own failures read as a usage problem (a wrong key, an unknown team), not as a Rumik error. */
async function readingLinear<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof LinearApiError) {
      throw usageError(error.message, { reason: "linear" });
    }
    if (error instanceof RumikApiError) throw error;
    throw new RumikApiError({
      code: "NETWORK",
      message: `Could not reach Linear: ${error instanceof Error ? error.message : String(error)}`,
      status: 0,
      cause: error,
    });
  }
}

type Fetched = {
  reference: LinearReference;
  issues: LinearIssue[];
  /** Identifiers Linear has no issue for. */
  missing: string[];
};

async function fetchFromLinear(linear: LinearClient, source: ImportSource): Promise<Fetched> {
  const reference = await fetchLinearReference(linear);
  if (source.kind === "team") {
    const team = reference.teams.find((t) => t.key.toUpperCase() === source.teamKey.toUpperCase());
    if (team === undefined) {
      throw usageError(
        `Linear has no team with key ${source.teamKey}. Linear teams: ${reference.teams.map((t) => t.key).join(", ")}.`,
        { field: "from-team", options: reference.teams.map((t) => t.key) },
      );
    }
    const issues = await fetchTeamIssues(linear, team.id, { includeClosed: source.includeClosed });
    return { reference, issues, missing: [] };
  }
  const issues: LinearIssue[] = [];
  const missing: string[] = [];
  for (const identifier of source.identifiers) {
    const issue = await fetchIssueByIdentifier(linear, identifier);
    if (issue === null) missing.push(identifier);
    else issues.push(issue);
  }
  return { reference, issues, missing };
}

const teamOf = async (client: RumikClient, key: string) => {
  const whoami = await client.context();
  const team = whoami.context.teams.find((t) => t.teamKey.toUpperCase() === key.toUpperCase());
  if (team === undefined) {
    const options = whoami.context.teams.map((t) => t.teamKey);
    throw usageError(
      `The key has no team ${key}.${options.length === 0 ? "" : ` Valid teams: ${options.join(", ")}.`}`,
      { field: "teamKey", reason: "unknown_name", options },
    );
  }
  return { whoami, team };
};

const emptyComments = (issue: LinearIssue): CommentTotals => ({
  total: issue.comments.filter((c) => c.body.trim() !== "").length,
  posted: 0,
  failed: 0,
});

/**
 * Reads the Linear issues and writes them into one Rumik team through `/agent/v1` only. Every id the
 * server sees is derived from the Linear ids, so running the same import again replays the writes
 * instead of duplicating issues and comments. One issue failing never stops the others.
 */
export async function importFromLinear(options: ImportOptions): Promise<ImportReport> {
  const { rt, client, source } = options;
  const linear = createLinearClient({
    apiKey: options.apiKey,
    ...(rt.linearFetch === undefined ? {} : { fetch: rt.linearFetch }),
    ...(rt.sleep === undefined ? {} : { sleep: rt.sleep }),
  });
  const { whoami, team } = await teamOf(client, options.team);
  const { reference, issues, missing } = await readingLinear(() => fetchFromLinear(linear, source));

  const draftsOnly = !whoami.scopes.includes("publish");
  const report: ImportReport = {
    dryRun: options.dryRun,
    team: team.teamKey,
    source: source.kind,
    draftsOnly,
    issues: [],
    warnings: [],
    nextSteps: [],
  };
  if (draftsOnly && !options.dryRun) {
    warnRun(
      report,
      importWarning(
        "The key has no publish scope: issues are staged as private drafts and comments are not posted. Mint a key with publish to import for real.",
        "rumik capabilities",
        "permissions",
      ),
    );
  }
  if (issues.some((i) => i.assigneeEmail !== null)) {
    warnRun(
      report,
      importWarning(
        "Assignees are not imported (the agent API cannot look up members).",
        "rumik capabilities",
      ),
    );
  }
  for (const identifier of missing) {
    report.issues.push({
      linear: identifier,
      url: "",
      title: "",
      result: "failed",
      comments: { total: 0, posted: 0, failed: 0 },
      warnings: [],
      error: { code: "NOT_FOUND", message: `Linear has no issue ${identifier}.`, guide: "import" },
    });
  }

  const ordered = parentsFirst(issues);
  const issueIds = new Map<string, string>();
  const idOf = (issue: LinearIssue) =>
    deriveId("linear-import", "issue", whoami.workspace.id, team.teamId, issue.id);
  for (const issue of ordered) issueIds.set(issue.id, idOf(issue));
  /** Issues that exist in Rumik (or would, in a dry run): only those can be a parent. */
  const available = new Set<string>();

  for (const [index, issue] of ordered.entries()) {
    const mapped = mapIssue(issue, reference, whoami.context, team);
    const found = [...mapped.warnings];
    let parent: LinearIssue | undefined;
    if (issue.parentId !== null) {
      parent = ordered.find((candidate) => candidate.id === issue.parentId);
      if (parent === undefined || !available.has(parent.id)) {
        found.push(
          importWarning(
            "The parent issue is not part of this import; the sub-issue link was dropped",
          ),
        );
        parent = undefined;
      }
    }
    const outcome: IssueOutcome = {
      linear: issue.identifier,
      url: issue.url,
      title: issue.title,
      result: "planned",
      issueId: idOf(issue),
      mapped: {
        status: mapped.status ?? null,
        priority: mapped.priority,
        labels: mapped.labels.map((l) => l.name),
        project: mapped.project ?? null,
        parent: parent?.identifier ?? null,
      },
      comments: emptyComments(issue),
      warnings: found.map((row) => row.warning),
    };
    report.issues.push(outcome);
    for (const row of found) addStep(report, row, issue.identifier);
    if (options.dryRun) {
      if (draftsOnly) outcome.comments.skipped = "the key has no publish scope";
      else available.add(issue.id);
      continue;
    }
    options.note(`[${index + 1}/${ordered.length}] ${issue.identifier} ${issue.title}`);
    try {
      await writeIssue({ client, team, issue, mapped, parent, outcome, draftsOnly, issueIds });
      for (const warning of outcome.warnings.slice(found.length)) {
        addStep(report, importWarning(warning), issue.identifier);
      }
      // A draft is not an issue yet, so it cannot be a parent.
      if (outcome.result === "created") available.add(issue.id);
    } catch (error) {
      if (!(error instanceof RumikApiError) || exitCodeFor(error) === 3) {
        const done = report.issues.filter((i) => i.result === "created" || i.result === "draft");
        options.note(
          `Stopped at ${issue.identifier}: ${done.length} issue(s) were already written. Fix the cause and run the same command again; it continues without duplicating them.`,
        );
        throw error;
      }
      outcome.result = "failed";
      outcome.error = errorOf(error);
    }
  }
  return report;
}

type WriteInput = {
  client: RumikClient;
  team: AgentTeamContext;
  issue: LinearIssue;
  mapped: MappedIssue;
  parent: LinearIssue | undefined;
  outcome: IssueOutcome;
  draftsOnly: boolean;
  issueIds: Map<string, string>;
};

async function writeIssue(input: WriteInput): Promise<void> {
  const { client, team, issue, mapped, parent, outcome, issueIds } = input;
  const issueId = issueIds.get(issue.id)!;
  const created = await client.issues.create({
    teamKey: team.teamKey,
    title: mapped.title,
    issueId,
    operationId: deriveId("linear-import", "issue-op", issueId),
    descriptionContent: mapped.description,
    priority: mapped.priority,
    ...(mapped.status === undefined ? {} : { status: mapped.status }),
    ...(mapped.labels.length === 0 ? {} : { labels: mapped.labels.map((l) => l.id) }),
    ...(mapped.project === undefined ? {} : { project: mapped.project }),
    ...(mapped.estimate === undefined ? {} : { estimate: mapped.estimate }),
    ...(mapped.startDate === undefined ? {} : { startDate: mapped.startDate }),
    ...(mapped.dueDate === undefined ? {} : { dueDate: mapped.dueDate }),
    ...(parent === undefined ? {} : { parentIssueId: issueIds.get(parent.id)! }),
  });
  if (created.draft) {
    outcome.result = "draft";
    outcome.changesetId = created.changesetId;
    outcome.comments.skipped = "the issue is a draft; comments need the publish scope";
    return;
  }
  outcome.result = "created";
  outcome.key = created.key;
  outcome.issueId = created.issueId;

  // Comments, in the order Linear shows them; a reply points at the Rumik comment its parent became.
  const posted = new Map<string, string>();
  for (const comment of issue.comments) {
    if (comment.body.trim() === "") continue;
    try {
      const parentCommentId = comment.parentId === null ? undefined : posted.get(comment.parentId);
      const result = await client.comments.create(created.key, {
        body: commentBody(comment),
        operationId: deriveId("linear-import", "comment-op", created.issueId, comment.id),
        ...(parentCommentId === undefined ? {} : { parentCommentId }),
      });
      posted.set(comment.id, result.commentId);
      outcome.comments.posted += 1;
    } catch (error) {
      if (!(error instanceof RumikApiError) || exitCodeFor(error) === 3) throw error;
      outcome.comments.failed += 1;
      outcome.warnings.push(`A comment could not be posted: ${error.message}`);
    }
  }
}

/** True when any issue failed or lost a comment: the run is not clean. */
export function hasFailures(report: ImportReport): boolean {
  return report.issues.some((i) => i.result === "failed" || i.comments.failed > 0);
}
