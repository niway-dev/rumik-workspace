/**
 * Every failure of the BYOC provisioning engine. A message is built from field names and static
 * reasons only: it never carries a secret, a token or an env-var value, so a caller can log it or
 * show it in the wizard as is.
 */
export type ByocErrorCode =
  | "INVALID_ORIGIN"
  | "INVALID_JOIN_LINK"
  | "INVALID_TOKEN"
  | "MISSING_FIELD"
  | "INVALID_FIELD"
  | "INVALID_INPUT"
  | "NETWORK"
  | "HTTP_ERROR"
  | "INVALID_RESPONSE";

export class ByocError extends Error {
  readonly code: ByocErrorCode;
  /** The input field at fault, by name; never its value. */
  readonly field?: string;
  /** The HTTP status, for `HTTP_ERROR` only. */
  readonly status?: number;

  constructor(
    code: ByocErrorCode,
    message: string,
    details: { field?: string; status?: number } = {},
  ) {
    super(message);
    this.name = "ByocError";
    this.code = code;
    if (details.field !== undefined) this.field = details.field;
    if (details.status !== undefined) this.status = details.status;
  }
}

const REDACTED = "[REDACTED]";

/** `Authorization` header values and bearer-looking tokens, whatever else is known about them. */
const AUTH_SCHEME_TOKEN = /\b(Bearer|Convex)\s+[A-Za-z0-9._~+/=|:-]+/gi;

/**
 * Replaces every occurrence of each known secret, and anything shaped like an `Authorization`
 * credential, with `[REDACTED]`. Secrets shorter than 4 characters are ignored (they would mangle
 * ordinary words); the caller passes only values it holds.
 */
export function redactSecrets(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of [...secrets].sort((a, b) => b.length - a.length)) {
    if (secret.length < 4) continue;
    out = out.split(secret).join(REDACTED);
  }
  return out.replace(AUTH_SCHEME_TOKEN, (_match, scheme: string) => `${scheme} ${REDACTED}`);
}
