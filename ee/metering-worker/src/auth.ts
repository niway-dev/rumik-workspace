/** The two bearer tokens of the read and import API (`/v1/*`). */
export type ApiTokens = { operator: string; usageRead: string };
/** `operator` reaches every route; `usage_read` only `GET /v1/workspaces/:wsId/usage`. */
export type Scope = "operator" | "usage_read";

const MIN_TOKEN_LENGTH = 32;
const encoder = new TextEncoder();

/** Validates the configured tokens. The errors name the variable and never echo a value. */
export function parseApiTokens(raw: { operator: string; usageRead: string }): ApiTokens {
  const check = (value: unknown, name: string) => {
    if (typeof value !== "string" || value.length < MIN_TOKEN_LENGTH)
      throw new Error(`${name} must be a secret of at least ${MIN_TOKEN_LENGTH} characters`);
  };
  check(raw.operator, "METERING_OPERATOR_TOKEN");
  check(raw.usageRead, "METERING_USAGE_READ_TOKEN");
  // One value for both would let the read-only credential act as the operator.
  if (raw.operator === raw.usageRead)
    throw new Error("METERING_OPERATOR_TOKEN and METERING_USAGE_READ_TOKEN must differ");
  return { operator: raw.operator, usageRead: raw.usageRead };
}

const digest = async (value: string): Promise<Uint8Array> =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value)));

/** Compares two equal-length digests without stopping at the first difference. */
function sameDigest(a: Uint8Array, b: Uint8Array): boolean {
  let difference = a.length ^ b.length;
  for (let i = 0; i < a.length; i += 1) difference |= a[i]! ^ (b[i] ?? 0);
  return difference === 0;
}

/**
 * Maps `Authorization: Bearer <token>` to a scope, or null. Both configured tokens are always
 * compared, over SHA-256 digests of fixed length, so neither the length of a token nor how much of
 * it matched shows in the timing.
 */
export async function authorize(request: Request, tokens: ApiTokens): Promise<Scope | null> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer (.+)$/i.exec(header.trim());
  if (match === null) return null;
  const presented = await digest(match[1]!);
  const isOperator = sameDigest(presented, await digest(tokens.operator));
  const isReader = sameDigest(presented, await digest(tokens.usageRead));
  if (isOperator) return "operator";
  if (isReader) return "usage_read";
  return null;
}
