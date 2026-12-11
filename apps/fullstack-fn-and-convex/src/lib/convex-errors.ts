import { ConvexError } from "convex/values";
import type { ErrorCode } from "@rumik/convex-api/convex/lib/errors";

const FALLBACK = "Something went wrong. Try again.";

/** English copy per application error code; a code added on the server without copy fails the type-check. */
const MESSAGES: Record<ErrorCode, string> = {
  INTERNAL: FALLBACK,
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

export type ErrorData = { code: ErrorCode; message: string; opSeq?: number; reason?: string };

/** The structured data of a `ConvexError` thrown by `appError`; `null` for any other value. */
export function errorData(error: unknown): ErrorData | null {
  if (!(error instanceof ConvexError)) return null;
  const data: unknown = error.data;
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

/** The copy for an error: the code's message wins, the server message only for an unknown code. */
export function errorMessage(error: unknown): string {
  const data = errorData(error);
  if (data === null) return FALLBACK;
  return MESSAGES[data.code] ?? (data.message || FALLBACK);
}
