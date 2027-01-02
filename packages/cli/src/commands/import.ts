import type { Command, Ctx } from "../ctx";
import { usageError } from "../errors";
import { table, truncate } from "../format";
import {
  hasFailures,
  importFromLinear,
  parseIdentifiers,
  type ImportReport,
  type ImportSource,
  type IssueOutcome,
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
    return hasFailures(report) ? 1 : 0;
  },
};

const resultCell = (outcome: IssueOutcome): string => {
  switch (outcome.result) {
    case "created":
      return outcome.key ?? "created";
    case "draft":
      return `draft ${outcome.changesetId ?? ""}`.trim();
    case "planned":
      return "would create";
    case "failed":
      return "FAILED";
  }
};

function commentsCell(outcome: IssueOutcome): string {
  const { total, posted, failed, skipped } = outcome.comments;
  if (outcome.result === "planned")
    return `${total} comment(s)${skipped === undefined ? "" : ` (not posted: ${skipped})`}`;
  if (skipped !== undefined) return `${total} comment(s) not posted`;
  return `${posted}/${total} comment(s)${failed > 0 ? `, ${failed} failed` : ""}`;
}

function nextLines(report: ImportReport): string[] {
  const commands = new Map<string, Set<string>>();
  const guides = new Set<string>();
  const failures = report.issues.flatMap((outcome) =>
    outcome.error === undefined ? [] : [{ ...outcome.error, issues: [outcome.linear] }],
  );
  for (const row of [...report.nextSteps, ...failures]) {
    guides.add(row.guide);
    if (row.next === undefined) continue;
    const issues = commands.get(row.next) ?? new Set<string>();
    for (const issue of row.issues) issues.add(issue);
    commands.set(row.next, issues);
  }
  if (guides.size === 0) return [];
  return [
    ...[...commands].map(
      ([next, issues]) =>
        `next: ${next}${issues.size === 0 ? "" : `   (${truncate([...issues].join(", "), 60)})`}`,
    ),
    ...[...guides].map((guide) => `guide: rumik guide ${guide}`),
  ];
}

function render(report: ImportReport, workspaceSlug: string): string {
  const count = (result: IssueOutcome["result"]) =>
    report.issues.filter((i) => i.result === result).length;
  const parts = (["created", "draft", "planned", "failed"] as const)
    .map((result) => [count(result), result] as const)
    .filter(([n]) => n > 0)
    .map(([n, result]) => `${n} ${result === "planned" ? "to create" : result}`);
  const lines = [
    `${report.dryRun ? "Dry run, nothing written. " : ""}Linear to ${report.team}: ${report.issues.length} issue(s)${parts.length === 0 ? "" : ` (${parts.join(", ")})`}. Workspace: ${workspaceSlug}.`,
  ];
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
  for (const outcome of report.issues) {
    for (const warning of outcome.warnings) lines.push(`  ${outcome.linear}: ${warning}`);
    if (outcome.error !== undefined)
      lines.push(`  ${outcome.linear}: ${outcome.error.code}: ${outcome.error.message}`);
  }
  for (const warning of report.warnings) lines.push(`Note: ${warning}`);
  lines.push(...nextLines(report));
  if (report.dryRun)
    lines.push(
      "Run the same command without --dry-run to write it. Running it twice does not duplicate anything.",
    );
  return lines.join("\n");
}

export const importCommands: Command[] = [importLinear];
