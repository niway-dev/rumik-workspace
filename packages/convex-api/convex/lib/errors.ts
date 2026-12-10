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

export type AppErrorData = { code: ErrorCode; message: string } & Record<string, Value>;

/** `extra` carries code-specific fields (for example `opSeq` on `ACCESS_LOST`); it never overrides `code` or `message`. */
export function appError(
  code: ErrorCode,
  message: string,
  extra?: Record<string, Value>,
): ConvexError<AppErrorData> {
  return new ConvexError({ ...extra, code, message });
}
