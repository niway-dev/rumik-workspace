import { ConvexError, type Value } from "convex/values";

/** The closed list of application error codes. `INTERNAL` is a broken invariant. */
export const ERROR_CODES = [
  "UNAUTHENTICATED",
  "MEMBER_REVOKED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "ACCESS_LOST",
  "VALIDATION",
  "LAST_OWNER",
  "ALREADY_MEMBER",
  "INTERNAL",
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

const FALLBACK_COPY = "Something went wrong. Try again.";

/** English copy per application error code; a code added without copy fails the type-check. */
const ERROR_COPY: Record<ErrorCode, string> = {
  INTERNAL: FALLBACK_COPY,
  UNAUTHENTICATED: "Sign in with a verified email to continue.",
  MEMBER_REVOKED: "Your access to this workspace was removed.",
  FORBIDDEN: "You don't have permission to do that.",
  NOT_FOUND: "This item no longer exists.",
  CONFLICT: "That name or key is already taken.",
  ACCESS_LOST: "You lost access to this team.",
  VALIDATION: "Check the form and try again.",
  LAST_OWNER: "A workspace needs at least one active owner.",
  ALREADY_MEMBER: "Already a member.",
};

/**
 * The copy a member reads for an error: the code's copy wins, the server `message` only for an
 * unknown code. Shared by the web and the desktop, which read the same codes.
 */
export function errorCopy(code: string, message: string): string {
  return (ERROR_COPY as Record<string, string | undefined>)[code] ?? (message || FALLBACK_COPY);
}

export type AppErrorData = { code: ErrorCode; message: string } & Record<string, Value>;

/** `extra` carries code-specific fields (for example `opSeq` on `ACCESS_LOST`); it never overrides `code` or `message`. */
export function appError(
  code: ErrorCode,
  message: string,
  extra?: Record<string, Value>,
): ConvexError<AppErrorData> {
  return new ConvexError({ ...extra, code, message });
}
