import { useQuery } from "@tanstack/react-query";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { env } from "@/env/client";

export type AuthProviders = {
  google: boolean;
  inviteOnly: boolean;
  /** The provider probe has not settled yet (neither answered nor failed). */
  isPending: boolean;
  /** The provider probe answered with a document (whether Google is enabled or not). */
  isAnswered: boolean;
};

const AUTH_PROVIDERS_TIMEOUT_MS = 5_000;

async function probeAuthProviders(): Promise<{ google: boolean; inviteOnly: boolean }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new ConvexHttpClient(env.VITE_CONVEX_URL).query(api.auth.getAuthProviders, {}),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("The auth provider probe timed out")),
          AUTH_PROVIDERS_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * What the deployment says about sign-in, read while signed out: whether Google can complete
 * (`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` set on Convex) and whether sign-up is invite-only
 * (`SIGNUP_INVITE_ONLY`). One HTTP call shared by the login and sign-up screens, not the live
 * socket: the router's Convex client runs with `expectAuth`, which keeps the socket paused while
 * signed out. While pending, the flags stay false so no caller mistakes the unanswered values for a
 * deployment decision; callers that hide controls until an answer must check `isPending`.
 */
export function useAuthProviders(): AuthProviders {
  const providers = useQuery({
    queryKey: ["authProviders"],
    queryFn: probeAuthProviders,
    staleTime: 5 * 60_000,
    // One probe per screen load: a failed probe must settle at once so the caller's loading state
    // clears and the password fallback is usable, without react-query's multi-second retries, and
    // a stalled request gives up after five seconds instead of holding the loading state forever.
    retry: false,
  });
  return {
    google: providers.data?.google === true,
    inviteOnly: providers.data?.inviteOnly === true,
    isPending: providers.isPending,
    isAnswered: providers.data !== undefined,
  };
}
