import { useQuery } from "@tanstack/react-query";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { env } from "@/env/client";

/**
 * What the deployment says about sign-in, read while signed out: whether Google can complete
 * (`GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` set on Convex) and whether sign-up is invite-only
 * (`SIGNUP_INVITE_ONLY`). One HTTP call shared by the login and sign-up screens, not the live
 * socket: the router's Convex client runs with `expectAuth`, which keeps the socket paused while
 * signed out. Both flags are `false` until the server answers, so the email form is never hidden
 * or delayed by a slow probe.
 */
export function useAuthProviders(): { google: boolean; inviteOnly: boolean } {
  const providers = useQuery({
    queryKey: ["authProviders"],
    queryFn: () => new ConvexHttpClient(env.VITE_CONVEX_URL).query(api.auth.getAuthProviders, {}),
    staleTime: 5 * 60_000,
  });
  return {
    google: providers.data?.google === true,
    inviteOnly: providers.data?.inviteOnly === true,
  };
}
