import { ConvexError } from "convex/values";
import { errorCopy, type ErrorCode } from "@rumik/convex-api/convex/lib/errors";

const FALLBACK = "Something went wrong. Try again.";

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
  return errorCopy(data.code, data.message);
}
