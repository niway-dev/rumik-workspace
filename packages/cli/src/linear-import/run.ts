import {
  RumikApiError,
  exitCodeFor,
  type AgentTeamContext,
  type KeyScope,
  type RumikClient,
} from "@rumik/agent-sdk";
import type { Repair } from "@rumik/linear-importer/convert";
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
  type Warning,
  type WarningCode,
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

/**
 * `planned` is a dry run; `existing` and `deleted` were written by an earlier run;
 * `created_or_existing` is a server that does not say which of the two it was; `draft` is an issue
 * the key could only stage; `failed` was refused; `not_written` is after a run that stopped at a cap.
 */
export type IssueResult =
  | "planned"
  | "created"
  | "existing"
  | "created_or_existing"
  | "deleted"
  | "draft"
  | "failed"
  | "not_written";

export type IssueOutcome = {
  linear: string;
  url: string;
  title: string;
  result: IssueResult;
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
  warnings: Warning[];
  /** What was changed in the description, with its line in the Linear text. */
  repairs: Repair[];
  error?: { code: string; message: string } & NextStep;
};

export type ReportStep = Warning & { issues: string[] };

export type SummaryRow = { code: WarningCode; count: number; issues: string[] };

export type ImportReport = {
  dryRun: boolean;
  team: string;
  source: "issues" | "team";
  /** The key lacks `publish`: issues become private drafts and comments are not posted. */
  draftsOnly: boolean;
  /** No warning, no failure and nothing left unwritten. */
  lossless: boolean;
  /** Scopes the real run needs and the key does not have. */
  missingScopes: KeyScope[];
  /** Warnings counted by kind. */
  summary: SummaryRow[];
  /** A workspace cap ended the run early. */
  stopped?: { code: string; message: string; at: string; written: number; notWritten: number };
  issues: IssueOutcome[];
  /** Losses that belong to the whole run rather than one issue. */
  warnings: Warning[];
  notes: string[];
  /** Every distinct warning once, with the issues it names. */
  nextSteps: ReportStep[];
};

const REAL_RUN_SCOPES: readonly KeyScope[] = ["read", "drafts:write", "publish"];
const CAP_CODES: ReadonlySet<string> = new Set(["TRIAL_LIMIT_REACHED", "QUOTA_EXCEEDED"]);
// `MAX_DRAFT_DESCRIPTION_BYTES` of the server (`convex/model/children.ts`).
const DRAFT_DESCRIPTION_BYTES = 65_536;

function reported(found: ImportWarning, dryRun: boolean): Warning {
  const { beforeWriteOnly, next, ...warning } = found;
  return next === undefined || (beforeWriteOnly === true && !dryRun)
    ? warning
    : { ...warning, next };
}

function finish(report: ImportReport): ImportReport {
  const found = [
    ...report.warnings.map((warning) => ({ warning, issue: undefined })),
    ...report.issues.flatMap((outcome) =>
      outcome.warnings.map((warning) => ({ warning, issue: outcome.linear })),
    ),
  ];
  for (const { warning, issue } of found) {
    let row = report.summary.find((candidate) => candidate.code === warning.code);
    if (row === undefined) {
      row = { code: warning.code, count: 0, issues: [] };
      report.summary.push(row);
    }
    row.count += 1;
    let step = report.nextSteps.find((candidate) => candidate.message === warning.message);
    if (step === undefined) {
      step = { ...warning, issues: [] };
      report.nextSteps.push(step);
    }
    if (issue === undefined) continue;
    if (!row.issues.includes(issue)) row.issues.push(issue);
    if (!step.issues.includes(issue)) step.issues.push(issue);
  }
  const results = report.issues.map((outcome) => outcome.result);
  if (report.stopped !== undefined) {
    report.stopped.written = results.filter(
      (result) => result === "created" || result === "created_or_existing" || result === "draft",
    ).length;
    report.stopped.notWritten = results.filter((result) => result === "not_written").length;
  }
  if (results.includes("created_or_existing")) {
    report.notes.push(
      'This server does not say which issues were already there, so "created or already there" and "draft" may come from an earlier run.',
    );
  }
  report.lossless = found.length === 0 && report.stopped === undefined && !hasFailures(report);
  return report;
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
        `Linear has no team with key ${source.teamKey}. Linear teams: ${reference.teams.map((t) => t.key).join(", ")}. A Linear personal API key may be limited to some teams: if ${source.teamKey} exists, check the key's team access in Linear (Settings > Security & access) and use a key that includes it.`,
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

// See docs/features/cli.md (How it works): `replayed` and `labels.create` shipped in one release.
async function serverReportsReplays(client: RumikClient): Promise<boolean> {
  try {
    const { routes } = await client.catalog();
    return routes.some((route) => route.name === "labels.create");
  } catch (error) {
    if (error instanceof RumikApiError && error.code === "NOT_FOUND") return false;
    throw error;
  }
}

function runWarnings(missing: readonly KeyScope[]): ImportWarning[] {
  const permissions = { next: "rumik capabilities", guide: "permissions" as const };
  const warnings: ImportWarning[] = [];
  if (missing.includes("drafts:write")) {
    warnings.push(
      importWarning(
        "scope_missing",
        "issue",
        "The key has no drafts:write scope: the real run cannot create any issue. Mint a key with it.",
        permissions,
      ),
    );
  }
  if (missing.includes("publish")) {
    warnings.push(
      importWarning(
        "drafts_only",
        "comments",
        "The key has no publish scope: issues become private drafts and comments are not posted. Mint a key with publish to import for real.",
        permissions,
      ),
    );
  }
  return warnings;
}

function parentWarning(parent: IssueOutcome | undefined, draftsOnly: boolean): ImportWarning {
  const draft =
    parent !== undefined &&
    (parent.result === "draft" ||
      parent.changesetId !== undefined ||
      (draftsOnly && parent.result === "planned"));
  const reason =
    parent?.result === "deleted"
      ? "The parent issue is deleted in Rumik"
      : draft
        ? "The parent issue is only a private draft"
        : "The parent issue is not part of this import";
  return importWarning("parent_dropped", "parent", `${reason}; the sub-issue link was dropped`);
}

/**
 * Reads the Linear issues and writes them into one Rumik team through `/agent/v1` only. Every id the
 * server sees is derived from the Linear ids, so running the same import again replays the writes
 * instead of duplicating issues and comments. One issue failing never stops the others; a workspace
 * cap stops the run, because every later write would fail the same way.
 */
export async function importFromLinear(options: ImportOptions): Promise<ImportReport> {
  const { rt, client, source, dryRun } = options;
  const linear = createLinearClient({
    apiKey: options.apiKey,
    ...(rt.linearFetch === undefined ? {} : { fetch: rt.linearFetch }),
    ...(rt.sleep === undefined ? {} : { sleep: rt.sleep }),
  });
  const { whoami, team } = await teamOf(client, options.team);
  const { reference, issues, missing } = await readingLinear(() => fetchFromLinear(linear, source));
  const reportsReplays = dryRun || (await serverReportsReplays(client));

  const draftsOnly = !whoami.scopes.includes("publish");
  const missingScopes = REAL_RUN_SCOPES.filter((scope) => !whoami.scopes.includes(scope));
  const report: ImportReport = {
    dryRun,
    team: team.teamKey,
    source: source.kind,
    draftsOnly,
    lossless: true,
    missingScopes,
    summary: [],
    issues: [],
    warnings: runWarnings(missingScopes).map((warning) => reported(warning, dryRun)),
    notes: [],
    nextSteps: [],
  };
  for (const identifier of missing) {
    report.issues.push({
      linear: identifier,
      url: "",
      title: "",
      result: "failed",
      comments: { total: 0, posted: 0, failed: 0 },
      warnings: [],
      repairs: [],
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
  const outcomes = new Map<string, IssueOutcome>();

  for (const [index, issue] of ordered.entries()) {
    const mapped = mapIssue(issue, reference, whoami.context, team);
    const found = [...mapped.warnings];
    let parent: LinearIssue | undefined;
    if (issue.parentId !== null) {
      parent = ordered.find((candidate) => candidate.id === issue.parentId);
      if (report.stopped === undefined && (parent === undefined || !available.has(parent.id))) {
        found.push(parentWarning(outcomes.get(issue.parentId), draftsOnly));
        parent = undefined;
      }
    }
    const size = new TextEncoder().encode(JSON.stringify(mapped.description)).length;
    if (draftsOnly && size > DRAFT_DESCRIPTION_BYTES) {
      found.push(
        importWarning(
          "description_over_draft_limit",
          "description",
          "The description is over the 64 KiB limit of a private draft, so the server refuses this issue. Import it with a key that has publish.",
          { next: "rumik capabilities", guide: "permissions" },
        ),
      );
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
      warnings: found.map((warning) => reported(warning, dryRun)),
      repairs: mapped.repairs,
    };
    report.issues.push(outcome);
    outcomes.set(issue.id, outcome);
    if (report.stopped !== undefined) {
      outcome.result = "not_written";
      outcome.comments.skipped = "the run stopped";
      continue;
    }
    if (dryRun) {
      if (draftsOnly) outcome.comments.skipped = "the key has no publish scope";
      else available.add(issue.id);
      continue;
    }
    options.note(`[${index + 1}/${ordered.length}] ${issue.identifier} ${issue.title}`);
    try {
      await writeIssue({ client, team, issue, mapped, parent, outcome, reportsReplays, issueIds });
      // A draft is not an issue yet, so it cannot be a parent.
      if (outcome.key !== undefined && outcome.result !== "deleted") available.add(issue.id);
    } catch (error) {
      if (error instanceof RumikApiError && CAP_CODES.has(error.code)) {
        stop(report, outcome, error);
        continue;
      }
      if (!(error instanceof RumikApiError) || exitCodeFor(error) === 3) {
        const done = report.issues.filter((i) => i.result !== "planned" && i.result !== "failed");
        options.note(
          `Stopped at ${issue.identifier}: ${done.length} issue(s) were already written. Fix the cause and run the same command again; it continues without duplicating them.`,
        );
        throw error;
      }
      outcome.result = "failed";
      outcome.error = errorOf(error);
    }
  }
  return finish(report);
}

function stop(report: ImportReport, outcome: IssueOutcome, error: RumikApiError): void {
  report.stopped = {
    code: error.code,
    message: error.message,
    at: outcome.linear,
    written: 0,
    notWritten: 0,
  };
  if (outcome.result === "planned") {
    outcome.result = "not_written";
    outcome.comments.skipped = "the run stopped";
    return;
  }
  const { posted, total } = outcome.comments;
  outcome.warnings.push(
    reported(
      importWarning(
        "stopped_at_cap",
        "comments",
        `The run stopped after ${posted} of ${total} comment(s) of this issue`,
      ),
      report.dryRun,
    ),
  );
}

type WriteInput = {
  client: RumikClient;
  team: AgentTeamContext;
  issue: LinearIssue;
  mapped: MappedIssue;
  parent: LinearIssue | undefined;
  outcome: IssueOutcome;
  reportsReplays: boolean;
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
  if (created.draft) outcome.changesetId = created.changesetId;
  else {
    outcome.key = created.key;
    outcome.issueId = created.issueId;
  }

  if (created.deleted === true) {
    outcome.result = "deleted";
    outcome.comments.skipped = "the issue is deleted in Rumik";
    outcome.repairs = [];
    outcome.warnings = [
      importWarning(
        "issue_deleted",
        "issue",
        "This issue was imported before and is deleted in Rumik; it was not brought back",
      ),
    ];
    return;
  }
  if (created.replayed === true) {
    outcome.result = "existing";
    outcome.warnings.push(
      importWarning(
        "issue_existing",
        "issue",
        "Already in Rumik: this run did not change or check it, so what an earlier run left out is still missing",
      ),
    );
  } else if (created.draft) {
    outcome.result = "draft";
  } else {
    outcome.result = input.reportsReplays ? "created" : "created_or_existing";
  }
  if (created.draft) {
    outcome.comments.skipped = "the issue is a draft; comments need the publish scope";
    return;
  }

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
      outcome.warnings.push(
        importWarning(
          "comment_failed",
          "comments",
          `A comment could not be posted: ${error.message}`,
        ),
      );
    }
  }
}

/** True when any issue failed or lost a comment: the run is not clean. */
export function hasFailures(report: ImportReport): boolean {
  return report.issues.some((i) => i.result === "failed" || i.comments.failed > 0);
}

// See docs/features/cli.md (Contracts), the import's exit codes.
export function importExitCode(report: ImportReport): 0 | 1 | 3 {
  if (report.stopped !== undefined) return 3;
  if (hasFailures(report)) return 1;
  return report.dryRun || report.lossless ? 0 : 1;
}
