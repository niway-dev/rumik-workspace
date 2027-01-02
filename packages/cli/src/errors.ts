import { RumikApiError, localError, type WorkspaceCandidate } from "@rumik/agent-sdk";

/** A bad command line or file: exit code 2, with what to do about it in the message. */
export type ErrorExtra = {
  field?: string;
  reason?: string;
  options?: readonly string[];
  candidates?: readonly WorkspaceCandidate[];
};

export function usageError(message: string, extra: ErrorExtra = {}): RumikApiError {
  return localError(message, { reason: "usage", ...extra });
}

/** Missing or unusable credentials: exit code 3, raised before any request. */
export function authError(message: string, extra: ErrorExtra = {}): RumikApiError {
  return new RumikApiError({ code: "UNAUTHENTICATED", message, status: 0, ...extra });
}

export function checkoutWorkspaceError(message: string): RumikApiError {
  return new RumikApiError({
    code: "FORBIDDEN",
    status: 0,
    reason: "checkout_workspace",
    message,
  });
}

/** Turns anything thrown into the `RumikApiError` the exit code table is written for. */
export function normalizeError(error: unknown): RumikApiError {
  if (error instanceof RumikApiError) return error;
  return new RumikApiError({
    code: "INTERNAL",
    message: `Unexpected error: ${error instanceof Error ? error.message : String(error)}`,
    status: 0,
    cause: error,
  });
}

/** One line telling the caller what to do next, from the error alone. `undefined` when there is none. */
export function hintFor(error: RumikApiError): string | undefined {
  if (error.reason === "unknown_name" && error.field === "project") {
    return "Nothing was written. Tell the person the project does not exist and ask: create it with `rumik projects create --team <KEY> --name <name>`, or go on without a project. Never drop it or put its name in the title instead.";
  }
  switch (error.reason) {
    case "destination_required":
      return "Repeat with --workspace <slug>. If you do not know which one the person means, ask.";
    case "unknown_workspace":
      return "Repeat with a workspace this machine has a key for; `rumik auth status` lists them.";
    case "ambiguous_workspace":
      return "Repeat with --workspace <slug> or --profile <name> to choose one.";
    case "team_elsewhere":
      return "Repeat with --workspace <slug> for one of the candidates. If you do not know which one the person means, ask.";
    case "link_workspace":
      return "This repository belongs to another workspace. Use its own key, and leave the link only if the person named that other workspace.";
    case "key_workspace":
      return "Use the key of that workspace, or name the workspace this key belongs to. Never send a key to another server.";
    case "checkout_workspace":
      return "Use the key of the workspace this checkout belongs to, or run `rumik docs checkout` into a new folder; never push a docs checkout to another workspace.";
    case "no_profile_for_link":
      return "A person must mint a key for that workspace in Settings > Agents, then run `rumik auth login --url <url> --key <key>`.";
  }
  switch (error.code) {
    case "UNAUTHENTICATED":
    case "MEMBER_REVOKED":
      return "Run `rumik doctor` to see which part of the setup fails; mint a key in Settings > Agents and store it with `rumik auth login`.";
    case "FORBIDDEN":
      return error.reason === "scope"
        ? "The key lacks a scope this command needs. `rumik capabilities` lists what it can do and which scope each other action needs."
        : "The key's access does not cover this. `rumik capabilities` lists what it can do; `rumik whoami` lists its teams.";
    case "ACCESS_LOST":
    case "TRIAL_LIMIT_REACHED":
    case "QUOTA_EXCEEDED":
      return "The workspace refused the call; an owner has to change the plan, the quota or the member's access.";
    case "CONFLICT":
      return error.currentRev === undefined
        ? "Someone changed it first. Read it again, merge your change and retry."
        : `Someone changed it first (current revision ${error.currentRev}). Read it again (\`rumik issues diff\` for a session), merge your change and retry.`;
    case "NOT_FOUND":
      return "Check the key (`rumik issues list --team <KEY>`, `rumik docs list`); a key outside this API key's teams also answers not found.";
    case "RATE_LIMITED":
      return error.retryAfterMs === undefined
        ? "The key hit its write limit (60 a minute). Wait and retry; writes carry an operationId, so a retry is safe."
        : `The key hit its write limit. Retry in ${Math.ceil(error.retryAfterMs / 1000)} s; writes carry an operationId, so a retry is safe.`;
    case "NETWORK":
      return "Check the URL (`rumik auth status`) and the connection, then retry.";
    default:
      return undefined;
  }
}
