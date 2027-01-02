import type { Command, Ctx } from "../ctx";
import { usageError } from "../errors";
import { table, truncate } from "../format";
import {
  importExitCode,
  importFromLinear,
  parseIdentifiers,
  type ImportReport,
  type ImportSource,
  type IssueOutcome,
  type IssueResult,
} from "../linear-import/run";
import { requireTeam } from "../suggest";

function sourceOf(ctx: Ctx): ImportSource {
  const fromTeam = ctx.opts.str("from-team");
  const includeClosed = ctx.opts.bool("include-closed");
  if (fromTeam !== undefined && ctx.args.length > 0) {
    throw usageError("Give Linear issue identifiers or --from-team, not both.", {
      field: "from-team",
    });
  }
  if (fromTeam !== undefined) {
    if (fromTeam.trim() === "")
      throw usageError("--from-team needs a Linear team key.", { field: "from-team" });
    return { kind: "team", teamKey: fromTeam.trim(), includeClosed };
  }
  if (ctx.args.length === 0) {
    throw usageError(
      "Name what to import: Linear issue identifiers (rumik import linear NIW2-890 --team CORE) or a whole team (--from-team ENG --team CORE).",
      { field: "ISSUE" },
    );
  }
  if (includeClosed) {
    throw usageError(
      "--include-closed only applies to --from-team; named issues are imported whatever their state.",
      {
        field: "include-closed",
      },
    );
  }
  return { kind: "issues", identifiers: parseIdentifiers(ctx.args) };
}

const EXAMPLE = "rumik import linear NIW2-890 NIW2-891 --team CORE";

const importLinear: Command = {
  path: ["import", "linear"],
  summary:
    "Copy Linear issues and their comments into a Rumik team (reads Linear, writes /agent/v1).",
  usage:
    "import linear (<ISSUE>... | --from-team <KEY> [--include-closed]) --team <KEY> [--dry-run] [--json]",
  example: EXAMPLE,
  options: {
    team: {
      type: "string",
      placeholder: "KEY",
      description: "The Rumik team that receives the issues (required).",
    },
    "from-team": {
      type: "string",
      placeholder: "KEY",
      description: "Import every open issue of this Linear team.",
    },
    "include-closed": {
      type: "boolean",
      description: "With --from-team, also import completed and canceled issues.",
    },
    "dry-run": {
      type: "boolean",
      description: "Read Linear and print what would be written; write nothing.",
    },
  },
  positionals: ["ISSUE..."],
  async run(ctx) {
    const source = sourceOf(ctx);
    const team = await requireTeam(ctx, EXAMPLE);
    const apiKey = ctx.rt.env.LINEAR_API_KEY?.trim();
    if (apiKey === undefined || apiKey === "") {
      throw usageError(
        "LINEAR_API_KEY is not set. Create a personal API key in Linear (Settings > Security & access) and export it: LINEAR_API_KEY=lin_api_... rumik import linear ...",
        { field: "LINEAR_API_KEY" },
      );
    }
    const workspace = await ctx.workspace();
    const report = await importFromLinear({
      rt: ctx.rt,
      client: ctx.client(),
      apiKey,
      team,
      source,
      dryRun: ctx.opts.bool("dry-run"),
      note: ctx.note,
    });
    ctx.print(
      { ...report, workspace: { id: workspace.id, slug: workspace.slug } },
      render(report, workspace.slug),
    );
    return importExitCode(report);
  },
};

const resultCell = (outcome: IssueOutcome): string => {
  const draft = `draft ${outcome.changesetId ?? ""}`.trim();
  switch (outcome.result) {
    case "created":
      return outcome.key ?? "created";
    case "existing":
      return outcome.key === undefined ? `existing ${draft}` : `${outcome.key} (existing)`;
    case "created_or_existing":
      return `${outcome.key ?? ""} (created or already there)`.trim();
    case "deleted":
      return "deleted in Rumik";
    case "draft":
      return draft;
    case "planned":
      return "would create";
    case "failed":
      return "FAILED";
    case "not_written":
      return "not written";
  }
};

function commentsCell(outcome: IssueOutcome): string {
  const { total, posted, failed, skipped } = outcome.comments;
  if (outcome.result === "planned")
    return `${total} comment(s)${skipped === undefined ? "" : ` (not posted: ${skipped})`}`;
  if (skipped !== undefined) return `${total} comment(s) not posted`;
  return `${posted}/${total} comment(s)${failed > 0 ? `, ${failed} failed` : ""}`;
}

const named = (issues: readonly string[]) =>
  issues.length === 0 ? "" : ` (${truncate(issues.join(", "), 60)})`;

function lossLines(report: ImportReport): string[] {
  if (report.lossless) return [report.dryRun ? "Nothing would be lost." : "Nothing was lost."];
  if (report.summary.length === 0) return ["Not lossless: see the failures below."];
  const tense = report.dryRun ? "would be" : report.stopped ? "was or will be" : "was";
  return [
    `Not lossless. What ${tense} lost or changed, by kind:`,
    ...report.summary.flatMap((row) => [
      `  ${row.code}: ${row.count}`,
      ...report.nextSteps
        .filter((step) => step.code === row.code)
        .map(
          (step) => `    ${Math.max(step.issues.length, 1)}x ${step.message}${named(step.issues)}`,
        ),
    ]),
  ];
}

function detailLines(outcome: IssueOutcome): string[] {
  const line = (text: string) => `  ${outcome.linear}: ${text}`;
  return [
    ...outcome.warnings.map((warning) => line(warning.message)),
    ...outcome.repairs.map((repair) => {
      const reason = repair.reason === undefined ? "" : ` (${repair.reason})`;
      return line(`repair at line ${repair.line}, ${repair.construct}: ${repair.action}${reason}`);
    }),
    ...(outcome.error === undefined
      ? []
      : [line(`${outcome.error.code}: ${outcome.error.message}`)]),
  ];
}

// Keep each command alone on its line: docs/features/cli.md (How it works), next steps.
function nextLines(report: ImportReport): string[] {
  const rows = [
    ...report.nextSteps,
    ...report.issues.flatMap((outcome) => (outcome.error === undefined ? [] : [outcome.error])),
  ];
  const commands = new Set(rows.flatMap((row) => (row.next === undefined ? [] : [row.next])));
  const guides = new Set(rows.map((row) => row.guide));
  return [
    ...[...commands].map((next) => `next: ${next}`),
    ...[...guides].map((guide) => `guide: rumik guide ${guide}`),
  ];
}

const RESULT_WORDS: Record<IssueResult, string> = {
  created: "created",
  existing: "already there",
  created_or_existing: "created or already there",
  deleted: "deleted in Rumik",
  draft: "draft",
  planned: "to create",
  failed: "failed",
  not_written: "not written",
};

function render(report: ImportReport, workspaceSlug: string): string {
  const parts = (Object.keys(RESULT_WORDS) as IssueResult[]).flatMap((result) => {
    const count = report.issues.filter((i) => i.result === result).length;
    return count === 0 ? [] : [`${count} ${RESULT_WORDS[result]}`];
  });
  const lines = [
    `${report.dryRun ? "Dry run, nothing written. " : ""}Linear to ${report.team}: ${report.issues.length} issue(s)${parts.length === 0 ? "" : ` (${parts.join(", ")})`}. Workspace: ${workspaceSlug}.`,
  ];
  if (report.stopped !== undefined) {
    const { code, message, at, written, notWritten } = report.stopped;
    lines.push(
      `STOPPED at ${at}: ${code}: ${message}`,
      `${written} issue(s) written, ${notWritten} not written. Once a person has freed room or raised the limit, run the same command again; it continues without duplicating.`,
    );
  }
  if (report.dryRun && report.missingScopes.length > 0) {
    lines.push(`Scopes the real run needs and this key lacks: ${report.missingScopes.join(", ")}.`);
  }
  lines.push(...lossLines(report));
  if (report.issues.length > 0) {
    lines.push(
      table(
        report.issues.map((outcome) => [
          `  ${outcome.linear}`,
          resultCell(outcome),
          truncate(outcome.title, 48),
          commentsCell(outcome),
        ]),
      ),
    );
  }
  for (const outcome of report.issues) lines.push(...detailLines(outcome));
  for (const note of report.notes) lines.push(`Note: ${note}`);
  lines.push(...nextLines(report));
  if (report.dryRun)
    lines.push(
      "Run the same command without --dry-run to write it. Running it twice does not duplicate anything, and does not change an issue that is already there.",
    );
  return lines.join("\n");
}

export const importCommands: Command[] = [importLinear];
