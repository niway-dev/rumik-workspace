import { localError } from "./errors";
import type {
  AgentContext,
  AgentTeamContext,
  LabelRow,
  NamedRow,
  ProjectRow,
  StatusRow,
} from "./types";

const ISSUE_KEY = /^([A-Z]{2,5})-([1-9]\d*)$/;
const DOC_KEY = /^DOC-([1-9]\d*)$/;

/** An issue key such as `CORE-11`, trimmed and upper-cased; anything else is a local `VALIDATION`. */
export function parseIssueKeyArg(input: string, field = "key"): string {
  const key = input.trim().toUpperCase();
  if (!ISSUE_KEY.test(key)) {
    throw localError(
      `"${input}" is not an issue key; expected a prefix and a number such as CORE-11.`,
      {
        field,
        reason: "bad_key",
      },
    );
  }
  return key;
}

/** A document key such as `DOC-3`, trimmed and upper-cased. */
export function parseDocKeyArg(input: string, field = "key"): string {
  const key = input.trim().toUpperCase();
  if (!DOC_KEY.test(key)) {
    throw localError(
      `"${input}" is not a document key; expected DOC- and a number such as DOC-3.`,
      {
        field,
        reason: "bad_key",
      },
    );
  }
  return key;
}

function unknownName(kind: string, input: string, options: string[], field: string, hint?: string) {
  const list = options.length === 0 ? "none" : options.join(", ");
  return localError(`Unknown ${kind} "${input}"${hint ?? ""}. Valid ${kind}s: ${list}.`, {
    field,
    reason: "unknown_name",
    options,
  });
}

/**
 * One row by id (exact) or name (case-insensitive, trimmed). `null` when nothing matches; two rows
 * with the same name are an error that lists their ids, because picking one would be a guess.
 */
function pick<T extends NamedRow>(
  rows: readonly T[],
  input: string,
  kind: string,
  field: string,
): T | null {
  const wanted = input.trim();
  const byId = rows.find((row) => row.id === wanted);
  if (byId !== undefined) return byId;
  const lower = wanted.toLowerCase();
  const matches = rows.filter((row) => row.name.toLowerCase() === lower);
  if (matches.length > 1) {
    throw localError(
      `More than one ${kind} is named "${input}" (ids: ${matches.map((row) => row.id).join(", ")}); use the id.`,
      { field, reason: "ambiguous_name", options: matches.map((row) => row.id) },
    );
  }
  return matches[0] ?? null;
}

/** The team behind `input`, a team key (`RMK`, any case) or a team id. */
export function findTeam(context: AgentContext, input: string): AgentTeamContext | null {
  const wanted = input.trim();
  return (
    context.teams.find((team) => team.teamKey === wanted.toUpperCase() || team.teamId === wanted) ??
    null
  );
}

export function teamOptions(context: AgentContext): string[] {
  return context.teams.map((team) => team.teamKey);
}

export function findStatus(team: AgentTeamContext, input: string): StatusRow | null {
  return pick(team.statuses, input, "status", "status");
}

export function statusOptions(team: AgentTeamContext): string[] {
  return team.statuses.map((row) => row.name);
}

/** Labels of the team and of the workspace; a team label wins over a workspace one of the same name. */
export function labelsOf(context: AgentContext, team: AgentTeamContext): LabelRow[] {
  return [...team.labels, ...context.workspace.labels];
}

export function findLabel(
  context: AgentContext,
  team: AgentTeamContext,
  input: string,
): LabelRow | null {
  return (
    pick(team.labels, input, "label", "labels") ??
    pick(context.workspace.labels, input, "label", "labels")
  );
}

export function projectsOf(context: AgentContext, team: AgentTeamContext): ProjectRow[] {
  return [...team.projects, ...context.workspace.projects];
}

export function findProject(
  context: AgentContext,
  team: AgentTeamContext,
  input: string,
): ProjectRow | null {
  return (
    pick(team.projects, input, "project", "project") ??
    pick(context.workspace.projects, input, "project", "project")
  );
}

export { unknownName };
