import { isSlug } from "@rumik/web-ui";

export type DevOnboardingSearch = { from?: string };

export function parseDevOnboardingSearch(search: Record<string, unknown>): DevOnboardingSearch {
  const from = typeof search.from === "string" && isSlug(search.from) ? search.from : undefined;
  return from === undefined ? {} : { from };
}

export type DevOnboardingExitTarget =
  | { to: "/" }
  | { to: "/w/$slug/settings/developer"; params: { slug: string } };

export function devOnboardingExitTarget(from?: string): DevOnboardingExitTarget {
  return from === undefined
    ? { to: "/" }
    : { to: "/w/$slug/settings/developer", params: { slug: from } };
}
