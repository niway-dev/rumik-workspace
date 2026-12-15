/**
 * What to tell someone who comes back from a failed "Continue with Google". The codes are Better
 * Auth's (`/api/auth/callback/google` redirects to `errorCallbackURL` with `?error=<code>`); the
 * wording matches the web app's `lib/auth/auth-errors.ts`, which cannot be imported here.
 *
 * `account_not_linked` never suggests verifying the email: the unverified account may belong to
 * someone who typed an address that is not theirs, and verifying it would hand them the account.
 */
export type OAuthNotice = { title: string; body: string };

/** Better Auth's `?error=` codes are lowercase words and underscores; anything else is dropped. */
export const OAUTH_ERROR_CODE_PATTERN = /^[a-z0-9_]{1,64}$/i;

/**
 * `code` comes from the redirect's `error=` query value and is shown in the default case, so it
 * must already match `OAUTH_ERROR_CODE_PATTERN` (the deep-link parser enforces that). The
 * `error_description` the server may append is never shown: it is text an attacker can shape.
 */
export function oauthErrorNotice(code: string): OAuthNotice {
  switch (code.toLowerCase()) {
    case "account_not_linked":
      return {
        title: "Google sign-in didn't finish",
        body: "This email already has a Rumik account with a password, and it isn't linked to Google yet. Sign in with that password, or use Forgot password to set a new one.",
      };
    case "access_denied":
      return {
        title: "Google sign-in was cancelled.",
        body: "Nothing changed. Try again, or use your email and password.",
      };
    case "state_mismatch":
    case "invalid_code":
    case "no_code":
    case "please_restart_the_process":
      return {
        title: "The Google sign-in expired",
        body: "It was interrupted before it finished. Try again.",
      };
    case "email_not_found":
    case "unable_to_get_user_info":
      return {
        title: "Google didn't share your email",
        body: "We need it to find or create your account. Try again, or use your email and password.",
      };
    default:
      return {
        title: `Google sign-in didn't finish (${code}).`,
        body: "Try again.",
      };
  }
}

const NETWORK_FAILURE = /failed to fetch|network ?error|load failed|networkerror/i;

/** A sentence for a failed email sign-in or Google start, from a Better Auth client error. */
export function signInErrorMessage(error: {
  code?: string;
  status?: number;
  message?: string;
}): string {
  const code = typeof error.code === "string" ? error.code.toUpperCase() : "";
  if (code === "INVALID_EMAIL_OR_PASSWORD") return "Wrong email or password.";
  if (code === "EMAIL_NOT_VERIFIED") return "Verify your email first. We sent you a link.";
  if (error.status === 429) return "Too many attempts. Wait a minute and try again.";
  if (typeof error.status === "number" && error.status >= 500) {
    return "The server had a problem. Try again in a moment.";
  }
  if (error.status === 0 || (error.message && NETWORK_FAILURE.test(error.message))) {
    return "Can't reach the server. Check your connection and try again.";
  }
  return error.message || "Something went wrong";
}
