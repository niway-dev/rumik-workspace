// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// declaration (the same pattern as `auth.ts`).
declare const process: { env: Record<string, string | undefined> };

import type { HttpRouter } from "convex/server";
import { httpAction } from "../_generated/server";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { MAX_APPROVE_BATCH, MAX_STATUS_LIMIT } from "../signupAllowlist";
import { appError } from "./errors";
import { errorResponse, MAX_AGENT_BODY_BYTES, okResponse, readLimited } from "./agentTransport";
import { addressKey, clientAddress, retryAfterSeconds } from "./authRateLimit";
import { normalizeAllowlistEmail } from "./signupGate";

// The operator API: `POST /ops/v1/<name>`, one entry per route in `OPS_ROUTES`. The bearer is the
// service credential (`OPS_API_SECRET`), compared in constant time. `x-ops-operator` is attribution
// by a trusted service, not a second authentication. See docs/features/auth.md.

/** An unset or shorter secret turns the whole API off (404), so a typo cannot open a weak door. */
export const MIN_OPS_SECRET_LENGTH = 32;
export const MAX_OPS_OPERATOR_EMAIL_LENGTH = 254;

const BASE_HEADERS = { "content-type": "application/json", "cache-control": "no-store" };

function plain(status: number, payload: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...BASE_HEADERS, ...extra },
  });
}

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
}

/**
 * Constant-time equality of two strings: both are hashed to 32 bytes first, so the loop length and
 * time do not depend on where, or whether, the inputs differ.
 */
export async function timingSafeEqualText(a: string, b: string): Promise<boolean> {
  const [da, db] = await Promise.all([sha256(a), sha256(b)]);
  let diff = 0;
  for (let i = 0; i < da.length; i++) diff |= da[i]! ^ db[i]!;
  return diff === 0;
}

/**
 * `null` when the request may continue, else the refusal. 404 when the API is off (the secret is
 * unset or shorter than `MIN_OPS_SECRET_LENGTH`), 401 with `WWW-Authenticate` for a missing,
 * malformed or wrong bearer. An agent `rmk_` key or a session token simply does not match.
 */
export async function authorizeOpsRequest(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): Promise<Response | null> {
  const secret = env.OPS_API_SECRET?.trim();
  if (secret === undefined || secret.length < MIN_OPS_SECRET_LENGTH) {
    return plain(404, { error: { code: "NOT_FOUND", message: "Not found." } });
  }
  const previousRaw = env.OPS_API_SECRET_PREVIOUS?.trim();
  const previous =
    previousRaw !== undefined && previousRaw.length >= MIN_OPS_SECRET_LENGTH ? previousRaw : "";
  const unauthorized = () =>
    plain(
      401,
      {
        error: { code: "UNAUTHENTICATED", message: "Send the operator secret as a bearer token." },
      },
      { "www-authenticate": "Bearer" },
    );
  const header = request.headers.get("authorization");
  const match = header === null ? null : /^bearer +(\S+)$/i.exec(header.trim());
  const token = match === null ? "" : match[1]!;
  const [currentMatch, previousMatch] = await Promise.all([
    timingSafeEqualText(token, secret),
    timingSafeEqualText(token, previous),
  ]);
  if (match !== null && (currentMatch || (previous !== "" && previousMatch))) return null;
  return unauthorized();
}

export function resolveOpsOperator(
  request: Request,
  env: Record<string, string | undefined> = process.env,
): Response | string | undefined {
  const raw = request.headers.get("x-ops-operator");
  if (raw === null) {
    if (env.OPS_REQUIRE_OPERATOR === "true") {
      return plain(400, {
        error: { code: "VALIDATION", message: "Send the operator email in x-ops-operator." },
      });
    }
    return undefined;
  }
  const email = normalizeAllowlistEmail(raw);
  if (email === null || email.length > MAX_OPS_OPERATOR_EMAIL_LENGTH) {
    return plain(400, {
      error: {
        code: "VALIDATION",
        message: `x-ops-operator must be an email address of at most ${MAX_OPS_OPERATOR_EMAIL_LENGTH} characters.`,
      },
    });
  }
  return email;
}

function rateLimited(retryAfterMs: number): Response {
  return plain(
    429,
    { error: { code: "RATE_LIMITED", message: "Too many requests. Try again later." } },
    { "retry-after": String(retryAfterSeconds(retryAfterMs)) },
  );
}

type Body = Record<string, unknown>;

const fail = (message: string, field: string) => appError("VALIDATION", message, { field });

function onlyKeys(body: Body, allowed: readonly string[]): void {
  for (const key of Object.keys(body)) {
    if (!allowed.includes(key)) throw fail(`Unknown field "${key}".`, key);
  }
}

function stringField(body: Body, name: string, required = false): string | undefined {
  const value = body[name];
  if (value === undefined) {
    if (required) throw fail(`${name} is required.`, name);
    return undefined;
  }
  if (typeof value !== "string") throw fail(`${name} must be a string.`, name);
  return value;
}

function emailList(body: Body, name: string, max: number, required: boolean): string[] | undefined {
  const value = body[name];
  if (value === undefined) {
    if (required) throw fail(`${name} is required.`, name);
    return undefined;
  }
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    throw fail(`${name} must be an array of strings.`, name);
  }
  if (value.length < (required ? 1 : 0) || value.length > max) {
    throw fail(`${name} must hold ${required ? 1 : 0} to ${max} addresses.`, name);
  }
  return value as string[];
}

function nullableNumber(body: Body, name: string): number | null | undefined {
  const value = body[name];
  if (value === undefined || value === null) return value as null | undefined;
  if (typeof value !== "number") throw fail(`${name} must be a number or null.`, name);
  return value;
}

function nullableBoolean(body: Body, name: string): boolean | null | undefined {
  const value = body[name];
  if (value === undefined || value === null) return value as null | undefined;
  if (typeof value !== "boolean") throw fail(`${name} must be a boolean or null.`, name);
  return value;
}

function nullableString(body: Body, name: string): string | null | undefined {
  const value = body[name];
  if (value === undefined || value === null) return value as null | undefined;
  if (typeof value !== "string") throw fail(`${name} must be a string or null.`, name);
  return value;
}

const compact = <T extends Record<string, unknown>>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)) as T;

export type OpsRouteDef = {
  /** `<group>.<verb>`; the path is `/ops/v1/<name>`. */
  name: string;
  run: (ctx: ActionCtx, body: Body, operatorEmail: string | undefined) => Promise<unknown>;
};

export const OPS_ROUTES: readonly OpsRouteDef[] = [
  {
    name: "allowlist.approve",
    run: (ctx, body, operatorEmail) => {
      onlyKeys(body, ["emails", "batchLabel", "note"]);
      return ctx.runMutation(
        internal.signupAllowlist.approveEmails,
        compact({
          emails: emailList(body, "emails", MAX_APPROVE_BATCH, true)!,
          batchLabel: stringField(body, "batchLabel"),
          note: stringField(body, "note"),
          operatorEmail,
        }),
      );
    },
  },
  {
    name: "allowlist.revoke",
    run: (ctx, body, operatorEmail) => {
      onlyKeys(body, ["email", "note"]);
      return ctx.runMutation(
        internal.signupAllowlist.revokeEmail,
        compact({
          email: stringField(body, "email", true)!,
          note: stringField(body, "note"),
          operatorEmail,
        }),
      );
    },
  },
  {
    name: "allowlist.status",
    run: async (ctx, body, operatorEmail) => {
      onlyKeys(body, ["emails", "status", "limit"]);
      const status = stringField(body, "status");
      if (status !== undefined && status !== "approved" && status !== "revoked") {
        throw fail('status must be "approved" or "revoked".', "status");
      }
      const limit = body.limit;
      if (limit !== undefined && typeof limit !== "number") {
        throw fail("limit must be a number.", "limit");
      }
      const result = await ctx.runQuery(
        internal.signupAllowlist.getAllowlistStatus,
        compact({
          emails: emailList(body, "emails", MAX_STATUS_LIMIT, false),
          status: status as "approved" | "revoked" | undefined,
          limit: limit as number | undefined,
        }),
      );
      await ctx.runMutation(
        internal.signupAllowlist.recordAllowlistStatusRead,
        compact({ count: result.entries.length, operatorEmail }),
      );
      return result;
    },
  },
  {
    name: "quotas.override",
    run: (ctx, body, operatorEmail) => {
      onlyKeys(body, [
        "workspaceId",
        "workspaceSlug",
        "maxMembers",
        "maxIssues",
        "maxDocs",
        "allowAgentKeys",
        "note",
        "plan",
      ]);
      const plan = stringField(body, "plan");
      if (plan !== undefined && plan !== "free" && plan !== "pro" && plan !== "enterprise") {
        throw fail('plan must be "free", "pro" or "enterprise".', "plan");
      }
      return ctx.runMutation(
        internal.opsApi.overrideQuota,
        compact({
          workspaceId: stringField(body, "workspaceId"),
          workspaceSlug: stringField(body, "workspaceSlug"),
          maxMembers: nullableNumber(body, "maxMembers"),
          maxIssues: nullableNumber(body, "maxIssues"),
          maxDocs: nullableNumber(body, "maxDocs"),
          allowAgentKeys: nullableBoolean(body, "allowAgentKeys"),
          note: nullableString(body, "note"),
          plan: plan as "free" | "pro" | "enterprise" | undefined,
          operatorEmail,
        }),
      );
    },
  },
];

/** The checks that need no database: size, JSON shape. A refusal is returned, never thrown. */
async function readBody(request: Request): Promise<Body | Response> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  const tooLarge = () =>
    plain(413, {
      error: {
        code: "VALIDATION",
        message: `The request body is larger than ${MAX_AGENT_BODY_BYTES / 1024} KiB.`,
      },
    });
  if (Number.isFinite(declared) && declared > MAX_AGENT_BODY_BYTES) return tooLarge();
  const bytes = await readLimited(request, MAX_AGENT_BODY_BYTES);
  if (bytes === null) return tooLarge();
  if (bytes.byteLength === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return plain(400, { error: { code: "VALIDATION", message: "The body is not valid JSON." } });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return plain(400, {
      error: { code: "VALIDATION", message: "The request body must be a JSON object." },
    });
  }
  return parsed as Body;
}

export function opsRoute(http: HttpRouter, def: OpsRouteDef): void {
  http.route({
    path: `/ops/v1/${def.name}`,
    method: "POST",
    handler: httpAction(async (ctx, request) => {
      const refusal = await authorizeOpsRequest(request);
      if (refusal !== null) {
        if (refusal.status !== 401) return refusal;
        const verdict = await ctx.runMutation(internal.authRateLimit.consume, {
          name: "opsAuthFailures",
          key: await addressKey(clientAddress(request.headers)),
        });
        return verdict.ok ? refusal : rateLimited(verdict.retryAfterMs);
      }
      const callVerdict = await ctx.runMutation(internal.authRateLimit.consume, {
        name: "opsCalls",
        key: "ops",
      });
      if (!callVerdict.ok) return rateLimited(callVerdict.retryAfterMs);
      const operator = resolveOpsOperator(request);
      if (operator instanceof Response) return operator;
      const body = await readBody(request);
      if (body instanceof Response) return body;
      try {
        return okResponse(await def.run(ctx, body, operator));
      } catch (error) {
        return errorResponse(error);
      }
    }),
  });
}
