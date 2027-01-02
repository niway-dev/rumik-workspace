import type { Command } from "../ctx";
import { usageError } from "../errors";
import { resolveTeam } from "../link";
import { resolveMeta } from "../meta";

const TEAM_OPTION = {
  type: "string",
  placeholder: "KEY",
  description: "Team key (default: the linked team).",
} as const;

const list: Command = {
  path: ["projects", "list"],
  summary: "List the projects --project accepts: the team's and the workspace's.",
  usage: "projects list [--team <KEY>] [--json]",
  example: "rumik projects list --team CORE",
  options: { team: TEAM_OPTION },
  positionals: [],
  async run(ctx) {
    const { team } = await resolveTeam(ctx, "rumik projects list --team CORE");
    const { projects } = await ctx.client().teams.projects(team);
    // `--team` also takes an id; what is printed is always the key.
    const { key } = (await resolveMeta(ctx, team)).team;
    const lines = projects.map(
      (project) => `${project.name}${project.scopeKey === "ws" ? " (workspace)" : ""}`,
    );
    ctx.print(
      { projects },
      lines.length === 0
        ? `No projects yet. Create one with: rumik projects create --team ${key} --name "<name>"`
        : lines.join("\n"),
    );
  },
};

const create: Command = {
  path: ["projects", "create"],
  summary: "Create a project in a team (needs publish); a name that already exists is returned.",
  usage: "projects create [--team <KEY>] --name <name> [--json]",
  example: 'rumik projects create --team CORE --name "Trip Planner"',
  options: {
    team: TEAM_OPTION,
    name: { type: "string", placeholder: "name", description: "The project's name (required)." },
  },
  positionals: [],
  async run(ctx) {
    const example = 'rumik projects create --team CORE --name "Trip Planner"';
    const name = ctx.opts.str("name")?.trim();
    if (name === undefined || name === "") {
      throw usageError(`Missing --name. Example: ${example}`, { field: "name" });
    }
    const { team } = await resolveTeam(ctx, example);
    const workspace = await ctx.workspace();
    const result = await ctx.client().projects.create({ teamKey: team, name });
    const { key } = (await resolveMeta(ctx, team)).team;
    const where = result.scopeKey === "ws" ? "for every team" : `team ${key}`;
    ctx.print(
      {
        workspace,
        projectId: result.projectId,
        name: result.name,
        scopeKey: result.scopeKey,
        created: result.created,
        operationId: result.operationId,
      },
      result.created
        ? `Created project "${result.name}" in ${workspace.slug}, ${where}.`
        : `Project "${result.name}" already exists in ${workspace.slug}, ${where}; nothing was created.`,
    );
  },
};

export const projectCommands: Command[] = [list, create];
