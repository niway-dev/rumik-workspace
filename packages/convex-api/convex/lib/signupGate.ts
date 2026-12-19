import { appError } from "./errors";

/**
 * The invite-only sign-up gate: pure helpers, no database. The gate is strictly opt-in: a
 * deployment that leaves `SIGNUP_INVITE_ONLY` unset (every self-hosted and BYOC one) keeps open
 * registration and never reads `signupAllowlist`.
 */

/** The error code Better Auth returns, and the web and desktop apps map to friendly copy. */
export const SIGNUP_WAITLIST_ONLY = "SIGNUP_WAITLIST_ONLY";

export const SIGNUP_WAITLIST_MESSAGE = "Sign-up on this instance is currently invite-only.";

/** Longest `note` an operator may attach to an allowlist entry. */
export const MAX_ALLOWLIST_NOTE_LENGTH = 240;
/** Longest `batchLabel` an operator may attach to an allowlist entry. */
export const MAX_ALLOWLIST_BATCH_LABEL_LENGTH = 64;

type Env = Record<string, string | undefined>;

/** Pure. Strictly `"true"`, like `TRIAL_SANDBOX_MODE`: any other value (or none) is open sign-up. */
export function isSignupInviteOnly(env: Env): boolean {
  return env.SIGNUP_INVITE_ONLY === "true";
}

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * Pure. The allowlist key of an email: trimmed and lowercased, `null` when it is not an email.
 * `Alice@Example.com ` and `alice@example.com` are one entry.
 */
export function normalizeAllowlistEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase();
  return EMAIL.test(email) ? email : null;
}

/** Pure. A trimmed optional note, `undefined` when blank; throws on a value over `max` characters. */
export function cleanOptionalText(
  raw: string | undefined,
  max: number,
  field: string,
): string | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  if (trimmed.length > max)
    throw appError("VALIDATION", `${field} must be at most ${max} characters`, { field });
  return trimmed;
}
