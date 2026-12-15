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
  "TRIAL_LIMIT_REACHED",
  "RATE_LIMITED",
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
  TRIAL_LIMIT_REACHED:
    "This trial sandbox reached its limit. Set up your own Rumik server to keep going.",
  RATE_LIMITED: "Too many requests. Wait a moment and try again.",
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

export type ErrorData = { code: ErrorCode; message: string; opSeq?: number; reason?: string };

/**
 * Convex marks its errors with this symbol: `instanceof` fails across the several installed copies
 * of the `convex` package (this one and each app's), the marker does not.
 */
const CONVEX_ERROR = Symbol.for("ConvexError");

/** The structured data of a `ConvexError` thrown by `appError`; `null` for any other value. */
export function errorData(error: unknown): ErrorData | null {
  if (
    typeof error !== "object" ||
    error === null ||
    (error as Record<symbol, unknown>)[CONVEX_ERROR] !== true
  )
    return null;
  const data: unknown = (error as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return null;
  const { code, message, opSeq, reason } = data as Record<string, unknown>;
  if (typeof code !== "string" || typeof message !== "string") return null;
  return {
    code: code as ErrorCode,
    message,
    ...(typeof opSeq === "number" ? { opSeq } : {}),
    ...(typeof reason === "string" ? { reason } : {}),
  };
}

/** The copy for any thrown value: the code's message wins, an unknown code keeps the server message. */
export function errorMessage(error: unknown): string {
  const data = errorData(error);
  if (data === null) return FALLBACK_COPY;
  return errorCopy(data.code, data.message);
}
