import { useEffect, useState } from "react";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@rumik/convex-api/convex/_generated/api";

/** Waits between the automatic retries after a failed probe. After the last one, it stops. */
export const GOOGLE_PROBE_RETRY_MS = [2_000, 5_000, 15_000, 30_000] as const;
/** A probe that has not answered by then counts as failed, so a stalled request cannot block retries. */
export const GOOGLE_PROBE_TIMEOUT_MS = 10_000;
/** Focus and network events re-probe, but never more often than this. */
export const GOOGLE_PROBE_MIN_GAP_MS = 30_000;

/**
 * Whether the server at `deploymentUrl` can complete Google sign-in (`GOOGLE_CLIENT_ID` and
 * `GOOGLE_CLIENT_SECRET` set on its Convex deployment), read from the public query
 * `auth:getAuthProviders`. One HTTP call per server, not the live socket: these screens are for
 * signed-out people, and the socket stays paused until a session exists.
 *
 * `false` until the server answers, and while it cannot be reached, so the email form is never
 * hidden or delayed and a button that would always fail never shows. A failed probe is retried
 * a few times with backoff, then only when the window regains focus or the network comes back
 * (at most once per `GOOGLE_PROBE_MIN_GAP_MS`), so a launch while offline does not hide Google for
 * the whole session, and a server that lacks the query is not polled forever. A definite answer
 * (true or false) is final for that server.
 */
export function useGoogleEnabled(deploymentUrl: string, enabled = true): boolean {
  const [state, setState] = useState<{ url: string; enabled: boolean } | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let settled = false;
    let inFlight = false;
    let failures = 0;
    let lastAttempt = Number.NEGATIVE_INFINITY;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const client = new ConvexHttpClient(deploymentUrl);

    const probe = (fromEvent = false) => {
      if (cancelled || settled || inFlight) return;
      if (fromEvent && Date.now() - lastAttempt < GOOGLE_PROBE_MIN_GAP_MS) return;
      clearTimeout(timer);
      inFlight = true;
      lastAttempt = Date.now();
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(() => reject(new Error("timeout")), GOOGLE_PROBE_TIMEOUT_MS);
      });
      Promise.race([client.query(api.auth.getAuthProviders, {}), timedOut])
        .then((providers) => {
          if (cancelled) return;
          settled = true;
          setState({ url: deploymentUrl, enabled: providers.google === true });
        })
        .catch(() => {
          if (cancelled) return;
          const wait = GOOGLE_PROBE_RETRY_MS[failures];
          failures += 1;
          if (wait !== undefined) timer = setTimeout(() => probe(), wait);
        })
        .finally(() => {
          clearTimeout(deadline);
          inFlight = false;
        });
    };

    const onEvent = () => probe(true);
    probe();
    window.addEventListener("online", onEvent);
    window.addEventListener("focus", onEvent);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("online", onEvent);
      window.removeEventListener("focus", onEvent);
    };
  }, [deploymentUrl, enabled]);

  return enabled && state?.url === deploymentUrl && state.enabled;
}
