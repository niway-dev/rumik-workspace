import { RumikApiError, localError } from "@rumik/agent-sdk";

/** A bad command line or file: exit code 2, with what to do about it in the message. */
export function usageError(
  message: string,
  extra: { field?: string; reason?: string; options?: readonly string[] } = {},
): RumikApiError {
  return localError(message, { reason: "usage", ...extra });
}

/** Missing or unusable credentials: exit code 3, raised before any request. */
export function authError(message: string): RumikApiError {
  return new RumikApiError({ code: "UNAUTHENTICATED", message, status: 0 });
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
  switch (error.code) {
    case "UNAUTHENTICATED":
    case "MEMBER_REVOKED":
      return "Run `rumik doctor` to see which part of the setup fails; mint a key in Settings > Agents and store it with `rumik auth login`.";
    case "FORBIDDEN":
      return error.reason === "scope"
        ? "The key lacks a scope this command needs. `rumik whoami` lists its scopes and `rumik guide` shows which command needs which."
        : "The key's access does not cover this. `rumik whoami` lists its scopes and teams.";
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
