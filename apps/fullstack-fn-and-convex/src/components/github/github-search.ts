/** The search params GitHub's callback redirects back with (`lib/githubRoutes.ts`). */
export type GitHubSearch = { github_confirm?: string; github_error?: string };

/** `validateSearch` for every page a GitHub flow can return to: keeps only the two known strings. */
export function validateGitHubSearch(search: Record<string, unknown>): GitHubSearch {
  return {
    ...(typeof search.github_confirm === "string" && search.github_confirm !== ""
      ? { github_confirm: search.github_confirm }
      : {}),
    ...(typeof search.github_error === "string" && search.github_error !== ""
      ? { github_error: search.github_error }
      : {}),
  };
}

const ERROR_COPY: Record<string, string> = {
  invalid_state: "This GitHub link expired or was already used. Start again.",
  not_configured: "The GitHub App is not set up on this deployment yet.",
  manifest_conversion_failed: "GitHub did not finish creating the App. Start again.",
  encryption_unavailable: "This deployment cannot store the App's credentials safely.",
  oauth_exchange_failed: "GitHub did not accept the sign-in. Start again.",
  installation_not_accessible: "Your GitHub account cannot access that installation.",
  org_admin_required:
    "You must be an active administrator of that GitHub organization to connect it.",
  installation_unavailable: "GitHub did not report that installation. Start again.",
  setup_action_unsupported:
    "The installation is waiting for an organization owner to approve the request.",
  github_unavailable: "GitHub could not be reached. Try again in a moment.",
};

/** What the member reads for a `github_error` code; an unknown code never leaks into the UI. */
export function githubErrorMessage(code: string): string {
  return ERROR_COPY[code] ?? "GitHub could not complete that step. Start again.";
}

/** A `/w/...` path on this app, the only kind the server accepts as `returnPath`. */
export function returnPathOf(
  slug: string,
  page: "settings/integrations" | "settings/accounts" | "preferences",
): string {
  return `/w/${slug}/${page}`;
}
