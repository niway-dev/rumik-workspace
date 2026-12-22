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
};

/**
 * The web sign-in/sign-up identity: `rumik.json` when it answers, otherwise the older
 * `auth:getAuthProviders` probe so a server predating the identity route still signs people in.
 */
export function useCloudIdentity(): CloudIdentity {
  const origin = env.VITE_CONVEX_SITE_URL;
  const { result } = useIdentityDocument(origin);
  const providers = useAuthProviders();
  const isFallback = result === undefined || !result.ok;
  const identity: DeploymentIdentity =
    result !== undefined && result.ok
      ? result.identity
      : {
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
  };
}
