import { safeRedirect } from "@/lib/redirect";

export type ResetPasswordSearch = { token?: string; error?: string; redirect?: string };

/**
 * Search params of `/auth/reset-password`. Better Auth builds the emailed link as
 * `<convex>/reset-password/<token>?callbackURL=<redirectTo>` and, once the token checks out,
 * redirects to `redirectTo` with `token` (or `error=INVALID_TOKEN`) set through
 * `URL.searchParams.set`. That keeps the `?redirect=` we put in `redirectTo` (see
 * `buildResetRedirectUrl`), so the page receives `redirect` and `token` side by side.
 */
export function parseResetPasswordSearch(search: Record<string, unknown>): ResetPasswordSearch {
  const token =
    typeof search.token === "string" && search.token.trim() ? search.token.trim() : undefined;
  const error =
    typeof search.error === "string" && search.error.trim() ? search.error.trim() : undefined;
  const redirectTo = safeRedirect(search.redirect);
  return {
    ...(token ? { token } : {}),
    ...(error ? { error } : {}),
    ...(redirectTo ? { redirect: redirectTo } : {}),
  };
}
