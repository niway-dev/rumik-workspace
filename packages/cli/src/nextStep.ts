import type { RumikApiError } from "@rumik/agent-sdk";
import { hintFor } from "./errors";
import type { GuideTopic } from "./guides";

/** What to do next: the topic that explains it and, when there is one, the command to run. */
export type NextStep = { guide: GuideTopic; next?: string };

const GROUP_TOPICS: Record<string, GuideTopic> = {
  issues: "issues",
  comments: "issues",
  leases: "issues",
  drafts: "issues",
  projects: "issues",
  link: "issues",
  context: "issues",
  docs: "docs",
  import: "import",
  workflow: "workflow",
  auth: "permissions",
  whoami: "permissions",
  doctor: "permissions",
  capabilities: "permissions",
  skill: "permissions",
};

const DESTINATION_REASONS = new Set([
  "destination_required",
  "unknown_workspace",
  "ambiguous_workspace",
  "team_elsewhere",
  "link_workspace",
  "key_workspace",
  "checkout_workspace",
  "no_profile_for_link",
]);

/** A value put inside a suggested command: names come from other systems, so always quoted. */
export function shellQuote(value: string): string | undefined {
  // Keep this refusal: docs/features/cli.md (How it works), a name must not become a second command.
  if (/\p{Cc}/u.test(value)) return undefined;
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export type CommandContext = {
  /** The words of the command that failed, `["issues", "get"]`; empty for an unknown command. */
  path: readonly string[];
  /** The first positional argument, when it looks like an issue or document key. */
  key?: string;
};

const step = (guide: GuideTopic, next?: string): NextStep =>
  next === undefined ? { guide } : { guide, next };

export function nextStepFor(error: RumikApiError, command: CommandContext): NextStep {
  const group = command.path[0];
  const topic = (group === undefined ? undefined : GROUP_TOPICS[group]) ?? "errors";
  if (error.line !== undefined || error.construct !== undefined) return step("markdown");
  if (error.reason !== undefined && DESTINATION_REASONS.has(error.reason)) {
    return step("errors", "rumik auth status");
  }
  if (error.reason === "linear" || error.field === "LINEAR_API_KEY") return step("import");
  switch (error.code) {
    case "UNAUTHENTICATED":
    case "MEMBER_REVOKED":
      return step("permissions", "rumik doctor");
    case "FORBIDDEN":
      return error.reason === "PUBLISH_MODE"
        ? step("docs")
        : step("permissions", "rumik capabilities");
    case "ACCESS_LOST":
    case "TRIAL_LIMIT_REACHED":
    case "QUOTA_EXCEEDED":
      return step("permissions");
    case "CONFLICT":
      if (command.key !== undefined && group === "docs") {
        return step("docs", `rumik docs get ${command.key} --md`);
      }
      if (command.key !== undefined && topic === "issues") {
        return step("issues", `rumik issues diff ${command.key}`);
      }
      return step(topic);
    case "NOT_FOUND":
      if (group === "import") return step("import");
      if (group === "docs") return step("docs", "rumik docs list");
      return step(topic, "rumik context");
    case "RATE_LIMITED":
      return step("errors");
    case "NETWORK":
    case "INTERNAL":
      return step("errors", "rumik doctor");
    case "VALIDATION":
      if (group === "guide") return step("errors", "rumik guide");
      if (error.reason === "unknown_name") {
        return step(
          topic,
          error.field === "project" ? "rumik projects list" : "rumik context --json",
        );
      }
      if (error.field === "team" || error.field === "status") {
        return step(topic, "rumik context --json");
      }
      if (command.path.length === 0) return step("errors", "rumik --help");
      return step(topic, `rumik ${command.path.join(" ")} --help`);
    default:
      return step("errors");
  }
}

/** An error as `--json` prints it: the SDK's fields plus `hint`, `next` and `guide`. */
export function describeError(
  error: RumikApiError,
  command: CommandContext,
): Record<string, unknown> & NextStep {
  const hint = hintFor(error);
  return {
    ...error.toJSON(),
    ...(hint === undefined ? {} : { hint }),
    ...nextStepFor(error, command),
  };
}
