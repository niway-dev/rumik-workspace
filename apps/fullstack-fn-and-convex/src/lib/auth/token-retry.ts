import type { AuthClient } from "@convex-dev/better-auth/react";

const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;
const ATTEMPT_TIMEOUT_MS = 10_000;

type TokenAnswer = { error?: { status?: number } | null } | null | undefined;
type TokenOptions = { fetchOptions?: Record<string, unknown> };

/** The server did not judge the session: no answer, or an answer about the server itself. */
function isTransient(answer: TokenAnswer): boolean {
  const error = answer?.error;
  if (!error) return false;
  const status = error.status ?? 0;
  return status === 0 || status === 408 || status === 429 || status >= 500;
}

/** Waits `ms`, or less when the browser comes back online first. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const target = typeof window === "undefined" ? null : window;
    const done = () => {
      clearTimeout(timer);
      target?.removeEventListener("online", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    target?.addEventListener("online", done);
  });
}

/**
 * The auth client for `ConvexBetterAuthProvider`, whose token request outlives an outage.
 *
 * The provider turns any failed token request into "no token", and Convex answers that by dropping
 * the identity for good: it never asks again while the session id stays the same. One request lost
 * to a laptop waking up would leave the tab unauthenticated until a reload. Here only the server
 * can say the session is over (a 401, or an answer without a token); every other failure is asked
 * again, and until then Convex keeps its socket closed once the old token expires, which the sync
 * engine reports as offline.
 */
export function withTokenRetry(client: AuthClient): AuthClient {
  const token = async (options?: TokenOptions) => {
    const request = {
      ...options,
      fetchOptions: { timeout: ATTEMPT_TIMEOUT_MS, ...options?.fetchOptions },
    };
    for (let attempt = 0; ; attempt += 1) {
      try {
        const answer = await client.convex.token(request);
        if (!isTransient(answer)) return answer;
      } catch {
        // The request never got an answer.
      }
      await pause(Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS));
    }
  };
  return { useSession: client.useSession, getSession: client.getSession, convex: { token } };
}
