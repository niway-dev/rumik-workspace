import type { Ctx } from "./ctx";
import { identityOf } from "./link";

export type Meta = {
  profile: string | null;
  workspace: {
    id: string;
    name: string;
    slug: string;
    issuePrefix: string;
  };
  team: { id: string | null; key: string; name: string | null };
};

export async function resolveMeta(ctx: Ctx, teamInput: string): Promise<Meta> {
  const creds = ctx.creds();
  const who = await identityOf(ctx);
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

export function metaLines(meta: Meta): string[] {
  return [
    `profile: ${meta.profile ?? "environment"}`,
    `workspace: ${meta.workspace.name} (${meta.workspace.slug})`,
    `team: ${meta.team.key}${meta.team.name === null ? "" : ` (${meta.team.name})`}`,
  ];
}
