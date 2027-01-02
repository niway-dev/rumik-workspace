import type { HttpRouter } from "convex/server";
import type { HostUser, KitRuntime, RateLimitPort } from "niway-admin-kit";
import { cloudflareAccessIdentity } from "niway-admin-kit/adapters/cloudflare-access";
import { type CaptchaPort, turnstileCaptcha } from "niway-admin-kit/providers/captcha";
import { waitlistDefinition } from "niway-admin-kit/waitlist/definition";
import {
  type ConvexKitCtx,
  convexHost,
  createConvexComponentStore,
  createConvexHttpHandler,
} from "niway-admin-kit-convex";
import { components, internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import { httpAction } from "../_generated/server";
import { type AdminKitAccess, type AdminKitConfig, readAdminKitConfig } from "./adminKitConfig";
import { MAX_AGENT_BODY_BYTES, readLimited } from "./agentTransport";
import { addressKey, retryAfterSeconds } from "./authRateLimit";
import { authorizeOpsRequest } from "./opsRoutes";
import { normalizeAllowlistEmail } from "./signupGate";
import { clientAddress, countedAddress } from "./visitorAddress";

// Optional operator panel API: see docs/features/operator-waitlist.md.

export const ADMIN_KIT_BASE_PATH = "/api/admin-kit";
/** The visitor's address, believed only beside the operator API bearer. */
export const CLIENT_IP_HEADER = "x-admin-kit-client-ip";
const WEBHOOK_TIMEOUT_MS = 10_000;

type Ctx = ConvexKitCtx<ActionCtx>;

/** Typed by the person on the form, then the state only this server writes. */
export const WAITLIST_FIELDS = {
  teamSize: { type: ["1", "2-5", "6-20", "21+"], required: true },
  currentTools: { type: "string", required: true },
  useCase: { type: "string", required: false },
  approvalNotifiedAt: { type: "date", required: false, input: false },
  accessRevokedAt: { type: "date", required: false, input: false },
} as const;

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

/** One identity per Access application for the life of the isolate: it caches the signing keys. */
const identities = new Map<string, ReturnType<typeof cloudflareAccessIdentity<Request>>>();

/**
 * The person behind a request, or `null` (401). Access's assertion is verified here because anyone
 * can call `<deployment>.convex.site` without passing through the proxy.
 */
async function accessUser(
  access: AdminKitAccess | null,
  request: Request,
): Promise<HostUser | null> {
  if (access === null) return null;
  const key = `${access.issuer} ${access.audience}`;
  let identity = identities.get(key);
  if (identity === undefined) {
    identity = cloudflareAccessIdentity<Request>({
      teamDomain: access.issuer,
      aud: access.audience,
    });
    identities.set(key, identity);
  }
  return await identity.getUser(request);
}

/** Access decides who signs in; only a listed operator may use the panel (403 for the others). */
function isOperator(access: AdminKitAccess | null, user: HostUser): boolean {
  const email = normalizeAllowlistEmail(user.email);
  return access !== null && email !== null && access.operators.includes(email);
}

/** Refuses every join until the secret is set, so a half-configured form is never open. */
function captchaOf(secretKey: string | null): CaptchaPort {
  if (secretKey !== null) return turnstileCaptcha({ secretKey });
  return { id: "unconfigured", verify: async () => ({ ok: false, code: "not-configured" }) };
}

/** Buckets in `rateLimits`, which every isolate shares; the sizes live in `RATE_LIMIT_CONFIGS`. */
function rateLimitOf(ctx: ActionCtx): RateLimitPort {
  return {
    id: "convex",
    async check({ key }) {
      const verdict = await ctx.runMutation(internal.authRateLimit.consume, {
        name: key.startsWith("waitlist-join:") ? "adminKitJoin" : "adminKitStatus",
        key: await addressKey(key),
      });
      return {
        allowed: verdict.ok,
        remaining: 0,
        resetAt: Date.now() + (verdict.ok ? 0 : verdict.retryAfterMs),
      };
    },
  };
}

/** Tells the deployment's own service that a person was approved. Errors never carry the secret. */
async function notifyApproval(
  webhook: { url: string; secret: string },
  event: { id: string; entryId: string; email: string },
): Promise<void> {
  if (!URL.canParse(webhook.url) || new URL(webhook.url).protocol !== "https:") {
    throw new Error("ADMIN_KIT_APPROVAL_WEBHOOK_URL must be an https URL");
  }
  if (webhook.secret.length < 32) {
    throw new Error("ADMIN_KIT_APPROVAL_WEBHOOK_SECRET must be at least 32 characters");
  }
  let response: Response;
  try {
    response = await fetch(webhook.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${webhook.secret}`,
        "content-type": "application/json",
        "idempotency-key": event.id,
      },
      body: JSON.stringify({ type: "waitlist.approved", ...event }),
      // A redirect would carry the bearer to another address.
      redirect: "manual",
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
    });
  } catch {
    throw new Error("The approval webhook could not be reached");
  }
  if (!response.ok) throw new Error(`The approval webhook answered ${response.status}`);
}

/**
 * The kit's handler for one request. Built per request because hooks, actions and the rate limiter
 * receive no Convex context of their own, and the settings are only known at run time.
 */
function handlerOf(ctx: ActionCtx, config: AdminKitConfig, address: string) {
  let caller: ReturnType<typeof accessUser> | undefined;
  const host = convexHost<Ctx>({
    store: createConvexComponentStore(components.adminKit),
    identity: {
      id: "access",
      getUser: ({ request }) => (caller ??= accessUser(config.access, request)),
    },
    secret: config.secret,
  });
  const waitlist = waitlistDefinition({
    host,
    additionalFields: WAITLIST_FIELDS,
    hooks: {
      onApprove: async ({ entry, actor }, { event, patch }) => {
        if (entry.accessRevokedAt)
          throw new Error("Access was revoked; a retry does not restore it");
        await ctx.runMutation(internal.signupAllowlist.approveEmails, {
          emails: [entry.email],
          batchLabel: "waitlist",
          operatorEmail: actor?.email,
          // A revocation through `/ops/v1` or the CLI does not reach this entry.
          unlessRevokedSince: entry.decidedAt?.getTime(),
        });
        if (config.approvalWebhook === null || entry.approvalNotifiedAt) return;
        await notifyApproval(config.approvalWebhook, {
          id: event?.id ?? `waitlist:${entry.id}:onApprove`,
          entryId: entry.id,
          email: entry.email,
        });
        await patch({ approvalNotifiedAt: new Date() });
      },
    },
    actions: [
      {
        id: "revoke-access",
        label: "Revoke access",
        bulk: true,
        handler: async (entry, { patch }) => {
          if (entry.status !== "approved" && entry.status !== "completed") {
            throw new Error("Only an approved person has access to revoke");
          }
          // First, so a retry of a failed approval already sees the revocation.
          await patch({ accessRevokedAt: new Date() });
          await ctx.runMutation(internal.signupAllowlist.revokeEmail, {
            email: entry.email,
            operatorEmail: (await caller)?.email,
          });
        },
      },
    ],
  });
  const runtime: KitRuntime<Ctx> = {
    identity: host,
    admin: ({ user }) => isOperator(config.access, user),
    request: host.request,
    logger: host.logger,
    captcha: captchaOf(config.turnstileSecret),
    rateLimit: rateLimitOf(ctx),
    clientIp: () => address,
  };
  return createConvexHttpHandler<ActionCtx>({ addons: [waitlist], runtime });
}

async function handle(ctx: ActionCtx, request: Request): Promise<Response> {
  const config = readAdminKitConfig();
  if (config === null) return json(404, { code: "NOT_FOUND", message: "Not found" });

  const body =
    request.method === "POST" ? await readLimited(request, MAX_AGENT_BODY_BYTES) : undefined;
  if (body === null) {
    return json(413, { code: "BODY_TOO_LARGE", message: "The request body is too large" });
  }
  // The deployment's proxy makes every visitor arrive from one address, so it names the real one.
  const proxied = request.headers.get(CLIENT_IP_HEADER)?.trim() ?? "";
  const trusted = proxied !== "" && (await authorizeOpsRequest(request)) === null;
  const address = trusted ? countedAddress(proxied) : clientAddress(request.headers);

  const kitRequest = new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body: body as Uint8Array<ArrayBuffer> | undefined,
  });
  const response = await handlerOf(ctx, config, address)(ctx, kitRequest);
  if (response.status !== 401) return response;
  const verdict = await ctx.runMutation(internal.authRateLimit.consume, {
    name: "adminKitAuthFailures",
    key: await addressKey(address),
  });
  if (verdict.ok) return response;
  return json(
    429,
    { code: "RATE_LIMITED", message: "Too many requests" },
    { "retry-after": String(retryAfterSeconds(verdict.retryAfterMs)) },
  );
}

/** No CORS: a browser reaches these routes through the deployment's own same-origin proxy. */
export function registerAdminKitRoutes(http: HttpRouter): void {
  const handler = httpAction(handle);
  for (const method of ["GET", "POST"] as const) {
    http.route({ pathPrefix: `${ADMIN_KIT_BASE_PATH}/`, method, handler });
  }
}
