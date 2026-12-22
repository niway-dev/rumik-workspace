import { useQuery } from "@tanstack/react-query";
import {
  fetchDeploymentIdentity,
  resolveDisplayMode,
  type DeploymentIdentity,
  type DeploymentMode,
  type FetchIdentityResult,
} from "@rumik/application/byoc";

import { env } from "@/env/client";
import { useAuthProviders } from "@/components/auth/use-auth-providers";

const IDENTITY_QUERY_KEY = "deploymentIdentity";

function hostOf(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

/** Reads `GET /.well-known/rumik.json` for the web app's Cloud deployment. */
export function useIdentityDocument(origin: string): {
  result: FetchIdentityResult | undefined;
  isPending: boolean;
} {
  const query = useQuery({
    queryKey: [IDENTITY_QUERY_KEY, origin],
    queryFn: () => fetchDeploymentIdentity(origin),
    staleTime: 5 * 60_000,
    retry: false,
  });
  return { result: query.data, isPending: query.isPending };
}

export type CloudIdentity = {
  identity: DeploymentIdentity;
  deploymentOrigin: string;
  host: string;
  displayMode: DeploymentMode;
  cloudOrigin: string;
  /** True while `rumik.json` is unavailable and the auth-provider probe is the source. */
  isFallback: boolean;
  /**
   * True while neither `rumik.json` nor the auth-provider probe has answered yet. Controls that
   * depend on the answer (Google, Create an account, the invite-only notice, sign-up submission)
   * wait for this to clear instead of rendering the unanswered defaults.
   */
  isLoading: boolean;
};

/**
 * The web sign-in/sign-up identity: `rumik.json` when it answers, otherwise the older
 * `auth:getAuthProviders` probe so a server predating the identity route still signs people in.
 * Whichever source answers first wins until the other one reports; if both fail, the fallback is a
 * password-only, open-signup deployment so the email form still works.
 */
export function useCloudIdentity(): CloudIdentity {
  const origin = env.VITE_CONVEX_SITE_URL;
  const { result, isPending: identityPending } = useIdentityDocument(origin);
  const providers = useAuthProviders();
  const identityAnswer = result !== undefined && result.ok ? result.identity : null;
  const isLoading =
    identityAnswer === null && !providers.isAnswered && (identityPending || providers.isPending);
  const isFallback = identityAnswer === null;
  const identity: DeploymentIdentity = identityAnswer ?? {
    name: "Rumik",
    logoUrl: null,
    mode: "cloud",
    authMethods: providers.google ? ["password", "google"] : ["password"],
    signup: providers.inviteOnly ? "invite-only" : "open",
  };
  return {
    identity,
    deploymentOrigin: origin,
    host: hostOf(origin),
    displayMode: resolveDisplayMode(identity, origin, origin ? [origin] : []),
    cloudOrigin: origin,
    isFallback,
    isLoading,
  };
}
