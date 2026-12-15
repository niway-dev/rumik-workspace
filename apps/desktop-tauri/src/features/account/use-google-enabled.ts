import { useEffect, useState } from "react";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@rumik/convex-api/convex/_generated/api";

/** Waits between automatic retries after a failed probe; the last one repeats. */
export const GOOGLE_PROBE_RETRY_MS = [2_000, 5_000, 15_000, 30_000] as const;

/**
 * Whether the server at `deploymentUrl` can complete Google sign-in (`GOOGLE_CLIENT_ID` and
 * `GOOGLE_CLIENT_SECRET` set on its Convex deployment), read from the public query
 * `auth:getAuthProviders`. One HTTP call per server, not the live socket: these screens are for
 * signed-out people, and the socket stays paused until a session exists.
 *
 * `false` until the server answers, and while it cannot be reached, so the email form is never
 * hidden or delayed and a button that would always fail never shows. A failed probe is retried
 * with backoff, and again as soon as the window regains focus or the network comes back, so a
 * launch while offline does not hide Google for the whole session. A definite answer (true or
 * false) is final for that server.
 */
export function useGoogleEnabled(deploymentUrl: string): boolean {
  const [state, setState] = useState<{ url: string; enabled: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    let settled = false;
    let inFlight = false;
    let failures = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const client = new ConvexHttpClient(deploymentUrl);

    const probe = () => {
      if (cancelled || settled || inFlight) return;
      clearTimeout(timer);
      inFlight = true;
      client
        .query(api.auth.getAuthProviders, {})
        .then((providers) => {
          if (cancelled) return;
          settled = true;
          setState({ url: deploymentUrl, enabled: providers.google === true });
        })
        .catch(() => {
          if (cancelled) return;
          const wait = GOOGLE_PROBE_RETRY_MS[Math.min(failures, GOOGLE_PROBE_RETRY_MS.length - 1)];
          failures += 1;
          timer = setTimeout(probe, wait);
        })
        .finally(() => {
          inFlight = false;
        });
    };

    probe();
    window.addEventListener("online", probe);
    window.addEventListener("focus", probe);
    return () => {
      cancelled = true;
      clearTimeout(timer);
      window.removeEventListener("online", probe);
      window.removeEventListener("focus", probe);
    };
  }, [deploymentUrl]);

  return state?.url === deploymentUrl && state.enabled;
}
