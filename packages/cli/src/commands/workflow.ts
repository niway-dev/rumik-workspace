import type {
  WorkflowChange,
  WorkflowDocument,
  WorkflowRuleDocument,
  WorkflowShowResult,
} from "@rumik/agent-sdk";
import { AGENTIC_WORKFLOW } from "@rumik/domain/workflow";
import type { Command, Ctx } from "../ctx";
import { usageError } from "../errors";
import { readTextFile } from "../files";
import { requireTeam } from "../suggest";

type Meta = {
  profile: string | null;
  workspace: {
    id: string;
    name: string;
    slug: string;
    issuePrefix: string;
  };
  team: { id: string | null; key: string; name: string | null };
};

async function resolveMeta(ctx: Ctx, teamInput: string): Promise<Meta> {
  const creds = ctx.creds();
  const who = await ctx.client().whoami();
  const wanted = teamInput.trim().toLowerCase();
  const team = who.teams.find(
    (row) => row.key.toLowerCase() === wanted || row.id === teamInput.trim(),
  );
  return {
    profile: creds.profile,
    workspace: who.workspace,
    team:
      team === undefined
        ? { id: null, key: teamInput.trim().toUpperCase(), name: null }
        : { id: team.id, key: team.key, name: team.name },
  };
}

function metaLines(meta: Meta): string[] {
  return [
    `profile: ${meta.profile ?? "environment"}`,
    `workspace: ${meta.workspace.name} (${meta.workspace.slug})`,
    `team: ${meta.team.key}${meta.team.name === null ? "" : ` (${meta.team.name})`}`,
  ];
}

function ruleText(rule: WorkflowRuleDocument): string {
  const action = rule.moveTo === null ? "no action" : `-> ${rule.moveTo}`;
  const extras = [
    rule.repo === undefined ? null : `repo ${rule.repo}`,
    rule.branch === undefined ? null : `branch ${rule.branch}`,
    rule.allowBackward === true ? "allow backward" : null,
    rule.enabled === false ? "disabled" : null,
  ].filter((part): part is string => part !== null);
  return `${rule.on} ${action}${extras.length === 0 ? "" : ` (${extras.join(", ")})`}`;
}

function renderShow(result: WorkflowShowResult): string {
  const lines = ["Statuses"];
  if (result.statuses.length === 0) lines.push("  none");
  for (const status of result.statuses) {
    lines.push(`  ${status.name} (${status.category})`);
  }
  lines.push("", "Rules");
  if (result.rules.length === 0) lines.push("  none");
  result.rules.forEach((rule, index) => lines.push(`  ${index + 1}. ${ruleText(rule)}`));
  if (result.unlinkedRepoRules.length > 0) {
    lines.push("", "Rules with an unlinked repository (not in the document)");
    for (const rule of result.unlinkedRepoRules) {
      lines.push(`  - ${ruleText(rule)} [${rule.repoLinkId}]`);
    }
  }
  return lines.join("\n");
}

function renderChange(change: WorkflowChange): string {
  switch (change.kind) {
    case "status.create":
      return `create status ${change.name} (${change.category}) at position ${change.position}`;
    case "status.rename":
      return `rename status ${change.from} -> ${change.to}`;
    case "rule.create":
      return `create rule ${ruleText(change.rule)} at position ${change.position}`;
    case "rule.reorder":
      return `move rule ${ruleText(change.rule)} from position ${change.from} to ${change.to}`;
    case "rule.archive":
      return `archive rule ${ruleText(change.rule)} at position ${change.position}`;
  }
}

const show: Command = {
  path: ["workflow", "show"],
  summary: "Show a team's statuses and GitHub rules as a workflow document.",
  usage: "workflow show --team <KEY> [--json]",
  example: "rumik workflow show --team CORE",
  options: {
    team: { type: "string", placeholder: "KEY", description: "Team key (required)." },
  },
  positionals: [],
  async run(ctx) {
    const teamInput = await requireTeam(ctx, "rumik workflow show --team CORE");
    const meta = await resolveMeta(ctx, teamInput);
    const result = await ctx.client().workflow.get({ teamKey: teamInput });
    const value = { ...meta, ...result };
    ctx.print(value, [...metaLines(meta), "", renderShow(result)].join("\n"));
  },
};

async function readDocument(ctx: Ctx, preset: "agentic" | undefined): Promise<WorkflowDocument> {
  const file = ctx.opts.str("file");
  if (preset !== undefined && file !== undefined) {
    throw usageError("Use --preset or --file, not both.", { field: "preset" });
  }
  if (preset === undefined && file === undefined) {
    throw usageError("Pass --preset agentic or --file <path> (- for stdin).", { field: "preset" });
  }
  if (preset !== undefined) return AGENTIC_WORKFLOW;
  const raw = await readTextFile(ctx, file!, "file");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw usageError(`--file: ${file} is not valid JSON.`, { field: "file" });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw usageError("--file: the document must be a JSON object.", { field: "file" });
  }
  return parsed as WorkflowDocument;
}

const apply: Command = {
  path: ["workflow", "apply"],
  summary: "Apply a workflow document (statuses and GitHub rules) to a team.",
  usage:
    "workflow apply --team <KEY> (--preset agentic | --file <path> | --file -) [--dry-run] [--json]",
  example: "rumik workflow apply --team CORE --preset agentic --dry-run",
  options: {
    team: { type: "string", placeholder: "KEY", description: "Team key (required)." },
    preset: {
      type: "string",
      placeholder: "name",
      description: "Built-in workflow document; only agentic is available.",
    },
    file: {
      type: "string",
      placeholder: "path",
      description: "Workflow document JSON file (- reads stdin).",
    },
    "dry-run": {
      type: "boolean",
      description: "Print the changes without writing anything.",
    },
  },
  positionals: [],
  async run(ctx) {
    const teamInput = await requireTeam(ctx, "rumik workflow apply --team CORE --preset agentic");
    const preset = ctx.opts.oneOf("preset", ["agentic"] as const);
    const document = await readDocument(ctx, preset);
    const dryRun = ctx.opts.bool("dry-run");
    const meta = await resolveMeta(ctx, teamInput);
    const result = await ctx.client().workflow.apply({
      teamKey: teamInput,
      document,
      ...(dryRun ? { dryRun: true } : {}),
    });
    const changes = result.changes;
    const lines = [...metaLines(meta), ""];
    if (changes.length === 0) {
      lines.push("No changes.");
    } else {
      lines.push(...changes.map(renderChange));
      if (dryRun) lines.push("", "Dry run: nothing was written.");
    }
    ctx.print({ ...meta, dryRun, changes }, lines.join("\n"));
  },
};

export const workflowCommands: Command[] = [show, apply];
