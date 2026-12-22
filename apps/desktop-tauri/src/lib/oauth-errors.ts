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

export function oauthErrorNotice(code: string): OAuthNotice {
  switch (code.toLowerCase()) {
    case "account_not_linked":
      return {
        title: "This email already has an account",
        body: "It was created with a password and isn't linked to Google. Sign in with that password, or use “Forgot password?” on the web to set a new one.",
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
  if (code === "SIGNUP_WAITLIST_ONLY") {
    return "Sign-up is invite-only right now. Use the email your invitation was sent to, or ask for access.";
  }
  if (error.status === 429) return "Too many attempts. Wait a minute and try again.";
  if (typeof error.status === "number" && error.status >= 500) {
    return "The workspace had a problem. Try again in a moment.";
  }
  if (error.status === 0 || (error.message && NETWORK_FAILURE.test(error.message))) {
    return "Can't reach your workspace. Check your connection and try again.";
  }
  return error.message || "Something went wrong";
}

/** A sentence for a failed inline email sign-up on a workspace with no web app. */
export function signUpErrorMessage(error: {
  code?: string;
  status?: number;
  message?: string;
}): string {
  const code = typeof error.code === "string" ? error.code.toUpperCase() : "";
  if (code === "USER_ALREADY_EXISTS" || code === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL") {
    return "An account with this email already exists. Sign in instead.";
  }
  if (code === "PASSWORD_TOO_SHORT") return "That password is too short.";
  if (code === "PASSWORD_TOO_LONG") return "That password is too long.";
  return signInErrorMessage(error);
}
