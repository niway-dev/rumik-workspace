import { ConvexError } from "convex/values";

/** The closed list of application error codes. Issue 07 adds the rest. */
export type AppErrorCode = "UNAUTHENTICATED";

export function appError(
  code: AppErrorCode,
  message: string,
): ConvexError<{
  code: AppErrorCode;
  message: string;
}> {
  return new ConvexError({ code, message });
}
