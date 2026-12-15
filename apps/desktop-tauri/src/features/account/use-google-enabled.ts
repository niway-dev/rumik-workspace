import { useEffect, useState } from "react";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@rumik/convex-api/convex/_generated/api";

/**
 * Whether the server at `deploymentUrl` can complete Google sign-in (`GOOGLE_CLIENT_ID` and
 * `GOOGLE_CLIENT_SECRET` set on its Convex deployment), read from the public query
 * `auth:getAuthProviders`. One HTTP call per server, not the live socket: these screens are for
 * signed-out people, and the socket stays paused until a session exists.
 *
 * `false` until the server answers, and on any failure, so the email form is never hidden or
 * delayed and a button that would always fail never shows.
 */
export function useGoogleEnabled(deploymentUrl: string): boolean {
  const [state, setState] = useState<{ url: string; enabled: boolean } | null>(null);

  useEffect(() => {
    let cancelled = false;
    new ConvexHttpClient(deploymentUrl)
      .query(api.auth.getAuthProviders, {})
      .then((providers) => {
        if (!cancelled) setState({ url: deploymentUrl, enabled: providers.google === true });
      })
      .catch(() => {
        if (!cancelled) setState({ url: deploymentUrl, enabled: false });
      });
    return () => {
      cancelled = true;
    };
  }, [deploymentUrl]);

  return state?.url === deploymentUrl && state.enabled;
}
