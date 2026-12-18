import type { Ctx } from "./ctx";
import { usageError } from "./errors";
import type { RumikApiError } from "@rumik/agent-sdk";

export const STATUS_CATEGORIES = [
  "backlog",
  "unstarted",
  "started",
  "review",
  "completed",
  "canceled",
] as const;

/** The team keys of the key's context, or `[]` when it cannot be read (the error then has no list). */
export async function validTeams(ctx: Ctx): Promise<string[]> {
  try {
    return (await ctx.client().context()).context.teams.map((team) => team.teamKey);
  } catch {
    return [];
  }
}

/** The status names of one team, or of every team (`CORE: Backlog, ...`) when none is given. */
export async function validStatuses(ctx: Ctx, teamKey?: string): Promise<string[]> {
  try {
    const teams = (await ctx.client().context()).context.teams;
    const wanted =
      teamKey === undefined ? teams : teams.filter((t) => t.teamKey === teamKey.toUpperCase());
    return teamKey !== undefined && wanted.length === 1
      ? (wanted[0]?.statuses.map((s) => s.name) ?? [])
      : wanted.map((t) => `${t.teamKey}: ${t.statuses.map((s) => s.name).join(", ")}`);
  } catch {
    return [];
  }
}

/** A required flag that is missing, with the values it could take when the context can say. */
export async function missingFlag(
  ctx: Ctx,
  flag: "team" | "status",
  example: string,
): Promise<RumikApiError> {
  const options =
    flag === "team" ? await validTeams(ctx) : await validStatuses(ctx, ctx.opts.str("team"));
  const list =
    options.length === 0
      ? ""
      : ` Valid ${flag === "team" ? "teams" : "statuses"}: ${options.join(flag === "team" ? ", " : "; ")}.`;
  return usageError(`Missing --${flag}.${list} Example: ${example}`, {
    field: flag,
    ...(options.length === 0 ? {} : { options }),
  });
}

/** `--team CORE`: the value, or an error that lists the teams the key can use. */
export async function requireTeam(ctx: Ctx, example: string): Promise<string> {
  const team = ctx.opts.str("team");
  if (team === undefined || team.trim() === "") throw await missingFlag(ctx, "team", example);
  return team;
}
