import { ERROR_CODES, errorData, type ErrorCode } from "./errors";
import { AGENT_KEY_PATTERN, AGENT_KEY_PREFIX, hashToken } from "./tokens";

// The pure half of `/agent/v1/*`: parse and refuse a request before any database call, and turn a
// result or a thrown error into a response. Nothing here touches `ctx`, and nothing may reference
// the auth context of the platform: a bearer that is not a JWT makes it throw (docs/features/agents.md, Contracts), and the key
// hash is the whole credential. `tests/agentRoutes.test.ts` scans this file for it.

/** The default request body cap of a route. */
export const MAX_AGENT_BODY_BYTES = 64 * 1024;
/**
 * The cap of the two doc routes that carry a whole body: a 512 KiB `content`, a 512 KiB
 * `baseContent` and the JSON envelope around them (escaped quotes make JSON text longer).
 */
export const MAX_AGENT_DOC_BODY_BYTES = 1_200 * 1024;
const MIN_LEASE_TOKEN_LENGTH = 32;
const RESERVED_BODY_NAMES = ["keyHash", "source", "leaseTokenHash"] as const;
const INTERNAL_MESSAGE = "Something went wrong.";

export type AgentSource = "cli" | "mcp";

export type ParsedAgentRequest =
  | { ok: true; keyHash: string; source: AgentSource; body: Record<string, unknown> }
  | { ok: false; response: Response };

const BASE_HEADERS = { "content-type": "application/json", "cache-control": "no-store" };

function json(status: number, payload: unknown, extra?: Record<string, string>): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...BASE_HEADERS, ...extra },
  });
}

function failure(
  status: number,
  code: ErrorCode,
  message: string,
  extra?: Record<string, string>,
): Response {
  return json(status, { error: { code, message } }, extra);
}

const refuse = (response: Response): { ok: false; response: Response } => ({
  ok: false,
  response,
});

function urlHoldsKey(url: string): boolean {
  if (url.includes(AGENT_KEY_PREFIX)) return true;
  try {
    return decodeURIComponent(url).includes(AGENT_KEY_PREFIX);
  } catch {
    return true;
  }
}

/** The bearer token, or `null` for a missing header, another scheme or a malformed token. */
function bearerKey(header: string | null): string | null {
  if (header === null) return null;
  const match = /^bearer +(\S+)$/i.exec(header.trim());
  if (match === null || !AGENT_KEY_PATTERN.test(match[1]!)) return null;
  return match[1]!;
}

/** The body bytes, or `null` once they pass the limit (the stream is cancelled at that point). */
export async function readLimited(request: Request, limit: number): Promise<Uint8Array | null> {
  if (request.body === null) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

const has = (value: object, name: string): boolean =>
  Object.prototype.hasOwnProperty.call(value, name);

const invalid = (message: string): Response => failure(400, "VALIDATION", message);

/**
 * Checks, in order: an `Origin` header (403), a key in the URL (400), the bearer key (401 with
 * `WWW-Authenticate`), the body size (413) and shape (400), the reserved argument names (400), the
 * `Rumik-Client` header (400) and `leaseToken`. The body is never scanned for keys. The raw key and
 * the raw lease token never leave this function: only their SHA-256 does.
 */
export async function parseAgentRequest(
  request: Request,
  options: { maxBodyBytes?: number } = {},
): Promise<ParsedAgentRequest> {
  const limit = options.maxBodyBytes ?? MAX_AGENT_BODY_BYTES;
  const tooLarge = () =>
    refuse(failure(413, "VALIDATION", `The request body is larger than ${limit / 1024} KiB.`));
  if (request.headers.has("origin")) {
    return refuse(failure(403, "FORBIDDEN", "Agent routes cannot be called from a browser."));
  }
  if (urlHoldsKey(request.url)) {
    return refuse(invalid("Send the key in the Authorization header, never in the URL."));
  }
  const key = bearerKey(request.headers.get("authorization"));
  if (key === null) {
    return refuse(
      failure(401, "UNAUTHENTICATED", "Send an agent key as Authorization: Bearer rmk_...", {
        "www-authenticate": "Bearer",
      }),
    );
  }
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > limit) return tooLarge();
  const bytes = await readLimited(request, limit);
  if (bytes === null) return tooLarge();

  let body: Record<string, unknown> = {};
  if (bytes.byteLength > 0) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return refuse(invalid("The request body is not valid JSON."));
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return refuse(invalid("The request body must be a JSON object."));
    }
    body = parsed as Record<string, unknown>;
  }
  for (const name of RESERVED_BODY_NAMES) {
    if (has(body, name)) return refuse(invalid(`"${name}" is a reserved name.`));
  }

  const client = request.headers.get("rumik-client");
  if (client !== null && client !== "cli" && client !== "mcp") {
    return refuse(invalid("Rumik-Client must be cli or mcp."));
  }

  if (has(body, "leaseToken")) {
    const { leaseToken, ...rest } = body;
    if (typeof leaseToken !== "string" || leaseToken.length < MIN_LEASE_TOKEN_LENGTH) {
      return refuse(invalid("leaseToken must be a string of at least 32 characters."));
    }
    body = { ...rest, leaseTokenHash: await hashToken(leaseToken) };
  }
  return { ok: true, keyHash: await hashToken(key), source: client ?? "cli", body };
}

/** One `switch` with no default: a code added to `ERROR_CODES` fails to compile here. */
export function statusForCode(code: ErrorCode): number {
  switch (code) {
    case "UNAUTHENTICATED":
      return 401;
    case "MEMBER_REVOKED":
    case "FORBIDDEN":
    case "ACCESS_LOST":
    case "TRIAL_LIMIT_REACHED":
    case "QUOTA_EXCEEDED":
      return 403;
    case "NOT_FOUND":
      return 404;
    case "VALIDATION":
      return 400;
    case "CONFLICT":
    case "LAST_OWNER":
    case "ALREADY_MEMBER":
      return 409;
    case "RATE_LIMITED":
      return 429;
    case "INTERNAL":
      return 500;
    default: {
      const unmapped: never = code;
      return unmapped;
    }
  }
}

const isKnownCode = (code: string): code is ErrorCode =>
  (ERROR_CODES as readonly string[]).includes(code);

const EXTRA_FIELDS = [
  "reason",
  "field",
  "opSeq",
  "currentRev",
  "retryAfterMs",
  "resource",
  "limit",
] as const;

function isArgumentValidationFailure(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message.includes("ArgumentValidationError") || error.message.includes("Validator error"))
  );
}

const GENERIC_ARGUMENT_MESSAGE = "The request arguments are invalid.";
/** Arguments the transport adds itself: a caller never sent them, so a message never names them. */
const HIDDEN_ARGUMENT_NAMES: ReadonlySet<string> = new Set(["keyHash", "source"]);
/** The only type words a message may repeat; the validator's own text is never echoed. */
const EXPECTED_TYPES = new Set([
  "string",
  "number",
  "boolean",
  "null",
  "int64",
  "bytes",
  "array",
  "object",
  "id",
  "literal",
]);
const ARGUMENT_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const ARGUMENT_PATH = /^[A-Za-z0-9_.[\]]{1,128}$/;

/** A path or name safe to show, or `null`. `leaseTokenHash` is what `leaseToken` becomes in the action. */
function safeArgumentPath(path: string): string | null {
  const trimmed = path.startsWith(".") ? path.slice(1) : path;
  if (!ARGUMENT_PATH.test(trimmed)) return null;
  const segments = trimmed.split(/[.[\]]+/).filter((segment) => segment !== "");
  if (segments.some((segment) => HIDDEN_ARGUMENT_NAMES.has(segment))) return null;
  return trimmed.replace(/\bleaseTokenHash\b/g, "leaseToken");
}

function argumentName(name: string | undefined): string | null {
  if (name === undefined || !ARGUMENT_NAME.test(name)) return null;
  return safeArgumentPath(name);
}

function joinPath(path: string | null, name: string | null): string | null {
  if (name === null) return null;
  return path === null ? name : `${path}.${name}`;
}

/**
 * What a failed Convex argument validation tells the caller: which argument and why, in a fixed
 * vocabulary. The raw message carries the offending value, the validator source and (in the
 * backend's text) the whole arguments object, including `keyHash` and `source`, so nothing in it is
 * copied: only a sanitised argument path and a type word from a closed list.
 */
export function describeArgumentFailure(message: string): {
  message: string;
  field?: string;
  reason: "unknown_field" | "missing_field" | "wrong_type" | "invalid";
} {
  const pathMatch = /Path: (\S+)/.exec(message);
  const path = pathMatch === null ? null : safeArgumentPath(pathMatch[1]!);
  const extra = /(?:extra|Unexpected) field `([^`]*)`/.exec(message);
  if (extra !== null) {
    const field = joinPath(path, argumentName(extra[1]));
    return {
      message: field === null ? "An unknown argument was sent." : `Unknown argument "${field}".`,
      reason: "unknown_field",
      ...(field === null ? {} : { field }),
    };
  }
  const missing = /[Mm]issing (?:the )?required field `([^`]*)`/.exec(message);
  if (missing !== null) {
    const field = joinPath(path, argumentName(missing[1]));
    return {
      message:
        field === null
          ? "A required argument is missing."
          : `Missing required argument "${field}".`,
      reason: "missing_field",
      ...(field === null ? {} : { field }),
    };
  }
  const expectedWord =
    /Expected `(\w+)`/.exec(message)?.[1] ?? /Validator: v\.(\w+)\(/.exec(message)?.[1] ?? null;
  const expected = expectedWord !== null && EXPECTED_TYPES.has(expectedWord) ? expectedWord : null;
  if (path !== null || expected !== null) {
    const subject = path === null ? "An argument" : `Argument "${path}"`;
    return {
      message: `${subject} has the wrong type${expected === null ? "" : `; expected ${expected}`}.`,
      reason: "wrong_type",
      ...(path === null ? {} : { field: path }),
    };
  }
  return { message: GENERIC_ARGUMENT_MESSAGE, reason: "invalid" };
}

/**
 * An application error keeps its code, its message and `reason`, `field`, `opSeq` and `currentRev`; a failed
 * argument validation is a 400 that names the argument and why (`describeArgumentFailure`); everything else is a 500 with a fixed message, never a
 * detail of what broke.
 */
export function errorResponse(error: unknown): Response {
  const app = errorData(error);
  if (app !== null && isKnownCode(app.code) && app.code !== "INTERNAL") {
    const raw = (error as { data: Record<string, unknown> }).data;
    const data: Record<string, string | number> = {};
    for (const name of EXTRA_FIELDS) {
      const value = raw[name];
      if (typeof value === "string" || typeof value === "number") data[name] = value;
    }
    const status = statusForCode(app.code);
    const headers: Record<string, string> = {};
    if (status === 401) headers["www-authenticate"] = "Bearer";
    if (
      status === 429 &&
      typeof data.retryAfterMs === "number" &&
      Number.isFinite(data.retryAfterMs)
    ) {
      headers["retry-after"] = String(Math.max(1, Math.ceil(data.retryAfterMs / 1000)));
    }
    return json(
      status,
      {
        error: {
          code: app.code,
          message: app.message,
          ...(Object.keys(data).length === 0 ? {} : { data }),
        },
      },
      Object.keys(headers).length === 0 ? undefined : headers,
    );
  }
  if (app === null && isArgumentValidationFailure(error)) {
    const { message, field, reason } = describeArgumentFailure((error as Error).message);
    return json(400, {
      error: {
        code: "VALIDATION",
        message,
        data: { reason, ...(field === undefined ? {} : { field }) },
      },
    });
  }
  return failure(500, "INTERNAL", INTERNAL_MESSAGE);
}

/** `reason: "quota"` marks the tightened bucket of a workspace at its soft cap (the usage ladder). */
export function rateLimitedResponse(retryAfterMs: number, reason?: "quota"): Response {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return json(
    429,
    {
      error: {
        code: "RATE_LIMITED",
        message:
          reason === "quota"
            ? "This workspace is at its usage soft cap, so agent writes are slowed. Retry later."
            : "Too many writes. Retry later.",
        ...(reason === undefined ? {} : { data: { reason } }),
      },
    },
    { "retry-after": String(seconds) },
  );
}

export function okResponse(data: unknown): Response {
  return json(200, { data });
}
