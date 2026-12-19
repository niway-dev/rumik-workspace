/** The part of a Better Auth client error these helpers read. */
export type AuthErrorLike = {
  status?: number;
  statusText?: string;
  code?: string;
  message?: string;
};

const GENERIC = "Something went wrong. Try again.";

const BY_CODE: Record<string, string> = {
  INVALID_EMAIL_OR_PASSWORD: "Wrong email or password.",
  EMAIL_NOT_VERIFIED: "Verify your email first. We sent you a link.",
  USER_ALREADY_EXISTS: "An account with this email already exists. Sign in instead.",
  USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL:
    "An account with this email already exists. Sign in instead.",
  INVALID_TOKEN: "This link is invalid or has expired. Request a new one.",
  PASSWORD_TOO_SHORT: "That password is too short.",
  PASSWORD_TOO_LONG: "That password is too long.",
  SIGNUP_WAITLIST_ONLY:
    "Sign-up is invite-only right now. Use the email your invitation was sent to, or ask for access.",
};

const NETWORK_FAILURE = /failed to fetch|network ?error|load failed|networkerror/i;

/**
 * A sentence a person can act on, for a Better Auth client error. The code wins, then the status
 * (rate limit, server trouble, no connection), then the server's own message, then a fallback.
 */
export function authErrorMessage(error: AuthErrorLike | null | undefined, fallback = GENERIC) {
  if (!error) return fallback;
  const code = typeof error.code === "string" ? error.code.toUpperCase() : "";
  const byCode = BY_CODE[code];
  if (byCode) return byCode;
  if (error.status === 429) return "Too many attempts. Wait a minute and try again.";
  if (typeof error.status === "number" && error.status >= 500) {
    return "The server had a problem. Try again in a moment.";
  }
  if (error.status === 0 || (error.message && NETWORK_FAILURE.test(error.message))) {
    return "Can't reach the server. Check your connection and try again.";
  }
  return error.message || error.statusText || fallback;
}

/** Better Auth's `?error=` codes are lowercase words and underscores; anything else is dropped. */
export function parseOAuthErrorCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[a-z0-9_]{1,64}$/i.test(value)
    ? value.toLowerCase()
    : undefined;
}

export type OAuthNotice = { title: string; body: string };

/**
 * What to tell someone who comes back from a failed "Continue with Google". The codes are Better
 * Auth's (`/api/auth/callback/google` redirects to `errorCallbackURL` with `?error=<code>`).
 */
export function oauthErrorNotice(code: string): OAuthNotice {
  switch (code.toLowerCase()) {
    case "account_not_linked":
      return {
        title: "This email already has an account",
        body: "It was created with a password and isn't linked to Google. Sign in with that password, or use “Forgot password?” to set a new one.",
      };
    case "signup_waitlist_only":
      return {
        title: "Sign-up is invite-only right now",
        body: "This Google account has no invitation yet. Use the email your invitation was sent to, or ask for access.",
      };
    case "access_denied":
      return {
        title: "Google sign-in was cancelled",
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
        title: "Google sign-in failed",
        body: "Try again, or use your email and password.",
      };
  }
}
