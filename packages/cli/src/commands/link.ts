import { writeFileSync } from "node:fs";
import {
  AGENTS_FILE,
  agentsFileFor,
  hasAgentsBlock,
  prepareAgentsBlock,
  type AgentsFileResult,
} from "../agentsMd";
import type { Command } from "../ctx";
import { usageError } from "../errors";
import { isSymlink } from "../private";
import {
  LINK_FILE,
  findLink,
  identityOf,
  linkTarget,
  type FoundLink,
  type RepoLink,
} from "../link";
import { missingFlag } from "../suggest";

function describe({ path, link }: FoundLink): string {
  return [
    `workspace: ${link.workspace}`,
    `team:      ${link.team}`,
    `project:   ${link.project ?? "none"}`,
    `queue:     ${link.queue ?? "none"}`,
    `file:      ${path}`,
  ].join("\n");
}

const EXAMPLE = 'rumik link --team CORE --queue "Ready for Agent work"';

const OFFER = `Add --agents-md to also write a short block in ${AGENTS_FILE} that points agents at \`rumik guide\`.`;

const offer = (linkPath: string): string[] =>
  hasAgentsBlock(agentsFileFor(linkPath)) ? [] : [OFFER];

const agentsLine = (result: AgentsFileResult) =>
  `${AGENTS_FILE}: ${result.status} (${result.path})`;

const link: Command = {
  path: ["link"],
  summary: `Point this repository at a team (${LINK_FILE}), so commands need no --team; no flags shows the link.`,
  usage: "link [--team <KEY>] [--project <name>] [--queue <status>] [--agents-md] [--json]",
  example: EXAMPLE,
  options: {
    team: {
      type: "string",
      placeholder: "KEY",
      description: "The team; not needed when the key covers only one.",
    },
    project: {
      type: "string",
      placeholder: "name",
      description: 'Default project of `issues create` ("" clears it).',
    },
    queue: {
      type: "string",
      placeholder: "status",
      description: 'Default status of `issues next` ("" clears it).',
    },
    "agents-md": {
      type: "boolean",
      description: "Also write the managed rumik block in the repository's AGENTS.md.",
    },
  },
  positionals: [],
  async run(ctx) {
    const path = linkTarget(ctx.rt);
    if (isSymlink(path)) {
      throw usageError(`${path} is a symbolic link; remove it and run \`rumik link\` again.`);
    }
    const teamFlag = ctx.opts.str("team");
    const projectFlag = ctx.opts.str("project");
    const queueFlag = ctx.opts.str("queue");
    const current = findLink(ctx.rt);
    const agentsMd = ctx.opts.bool("agents-md");
    if (
      current !== null &&
      teamFlag === undefined &&
      projectFlag === undefined &&
      queueFlag === undefined
    ) {
      const workspace = await ctx.workspace();
      if (workspace.id === current.link.workspaceId) {
        const result = agentsMd ? prepareAgentsBlock(agentsFileFor(current.path))() : undefined;
        ctx.print(
          { ...current, ...(result === undefined ? {} : { agentsMd: result }) },
          [
            describe(current),
            ...(result === undefined ? offer(current.path) : [agentsLine(result)]),
          ].join("\n"),
        );
        return;
      }
    }

    const client = ctx.client();
    const who = await identityOf(ctx, { refresh: true });
    const { teams } = who;
    const sameWorkspace = current !== null && current.link.workspaceId === who.workspace.id;
    const wanted =
      teamFlag ??
      (sameWorkspace ? current?.link.team : undefined) ??
      (teams.length === 1 ? teams[0]?.key : undefined);
    if (wanted === undefined || wanted.trim() === "") {
      throw await missingFlag(ctx, "team", EXAMPLE);
    }
    const team = teams.find((row) => row.key.toUpperCase() === wanted.trim().toUpperCase())?.key;
    if (team === undefined) {
      const options = teams.map((row) => row.key);
      throw usageError(
        `This key does not cover team "${wanted}". Valid teams: ${options.join(", ") || "none"}.`,
        { field: "teamKey", reason: "unknown_name", options },
      );
    }
    const kept =
      sameWorkspace && current !== null && current.link.team === team ? current.link : undefined;
    const project = projectFlag ?? kept?.project ?? "";
    const queue = queueFlag ?? kept?.queue ?? "";

    const next: RepoLink = {
      workspace: who.workspace.slug,
      workspaceId: who.workspace.id,
      team,
    };
    if (project.trim() !== "") next.project = (await client.resolveProject(team, project)).name;
    if (queue.trim() !== "") {
      const status = await client.resolveStatus(team, queue);
      if (status.category !== "backlog" && status.category !== "unstarted") {
        throw usageError(
          `--queue "${status.name}" is a ${status.category} status; \`issues next --start\` only takes issues from a backlog or unstarted status.`,
          { field: "queue", reason: "queue_category" },
        );
      }
      next.queue = status.name;
    }
    const workspace = await ctx.workspace();
    const writeAgentsBlock = agentsMd ? prepareAgentsBlock(agentsFileFor(path)) : undefined;
    writeFileSync(path, `${JSON.stringify(next, null, 2)}\n`);
    const result = writeAgentsBlock?.();
    const written: FoundLink = { path, link: next };
    ctx.print(
      {
        ...written,
        workspace: { id: workspace.id, slug: workspace.slug },
        ...(result === undefined ? {} : { agentsMd: result }),
      },
      [
        describe(written),
        `Commit ${LINK_FILE}: it holds no secret, and everyone in this repository then skips --team.`,
        ...(result === undefined ? offer(path) : [agentsLine(result)]),
      ].join("\n"),
    );
  },
};

export const linkCommands: Command[] = [link];
