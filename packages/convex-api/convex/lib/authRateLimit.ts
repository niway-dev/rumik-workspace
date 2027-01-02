// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };
import { TWO_FACTOR_ERROR_CODES } from "better-auth/plugins";
import { httpActionGeneric, type HttpRouter } from "convex/server";
import { internal } from "../_generated/api";
import { hashToken } from "./tokens";

export type AuthLimitName =
  | "authSignUp"
  | "authVerificationEmail"
  | "authPasswordReset"
  | "authSignInEmail"
  | "authTwoFactor"
  | "authTwoFactorPassword";

export type AuthRateLimitedRoute = {
  path: string;
  limit: AuthLimitName;
  perAccount?: true;
};

export type RequestUserId = (ctx: unknown, headers: Headers) => Promise<string | null>;

const BASE = "/api/auth";

/**
 * The Better Auth routes that cost something when scripted: account creation, the two that send an
 * email, the password check, the two that check a second-step code and the four that ask a
 * signed-in caller for the password before touching two-step sign-in. Each
 * gets an exact `POST` route that takes a token for the caller's address, then hands the request on
 * to Better Auth's own handler; a path match beats the `/api/auth/` prefix route, so nothing else
 * about the routing changes. Reading a session and the social sign-in redirect stay on the prefix
 * route and are never limited here. `tests/agentRoutes.test.ts` accepts exactly this table.
 */
export const AUTH_RATE_LIMITED_ROUTES: readonly AuthRateLimitedRoute[] = [
  { path: `${BASE}/sign-up/email`, limit: "authSignUp" },
  { path: `${BASE}/send-verification-email`, limit: "authVerificationEmail" },
  { path: `${BASE}/request-password-reset`, limit: "authPasswordReset" },
  { path: `${BASE}/sign-in/email`, limit: "authSignInEmail" },
  { path: `${BASE}/two-factor/verify-totp`, limit: "authTwoFactor", perAccount: true },
  { path: `${BASE}/two-factor/verify-backup-code`, limit: "authTwoFactor", perAccount: true },
  { path: `${BASE}/two-factor/enable`, limit: "authTwoFactorPassword", perAccount: true },
  { path: `${BASE}/two-factor/disable`, limit: "authTwoFactorPassword", perAccount: true },
  {
    path: `${BASE}/two-factor/generate-backup-codes`,
    limit: "authTwoFactorPassword",
    perAccount: true,
  },
  { path: `${BASE}/two-factor/get-totp-uri`, limit: "authTwoFactorPassword", perAccount: true },
];

/**
 * The address the request came from, or `unknown`: the last `x-forwarded-for` hop, the one the
 * platform's own proxy appended (the first hop is whatever the client wrote, and so is any header
 * the platform does not set, such as `cf-connecting-ip` on a direct call). Without it, all such
 * requests share one bucket, which fails closed instead of letting a missing header switch the
 * limit off.
 */
export function clientAddress(headers: Headers): string {
  const hops = (headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((hop) => hop.trim())
    .filter((hop) => hop !== "");
  return hops.length > 0 ? hops[hops.length - 1]! : "unknown";
}

/** The SHA-256 of the address in hex: the bucket key, so the table never holds an address. */
export const addressKey = hashToken;

/** Whole seconds a `Retry-After` header carries: at least 1, rounded up. */
export function retryAfterSeconds(retryAfterMs: number): number {
  return Math.max(1, Math.ceil(retryAfterMs / 1000));
}

type RunnableAction = {
  _handler: (ctx: unknown, request: Request) => Promise<Response>;
};

const CHECKED_CODE_REFUSALS: readonly string[] = [
  TWO_FACTOR_ERROR_CODES.INVALID_CODE.code,
  TWO_FACTOR_ERROR_CODES.INVALID_BACKUP_CODE.code,
];

async function checkedACode(response: Response): Promise<boolean> {
  if (response.ok) return true;
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as { code?: string } | null;
  return CHECKED_CODE_REFUSALS.includes(body?.code ?? "");
}

/**
 * Adds the exact `POST` routes of `AUTH_RATE_LIMITED_ROUTES`. Call after Better Auth's routes are
 * registered: each new route delegates to the handler already answering that path (the one that
 * adds CORS and normalizes the origin). A refused call is a `429` with `Retry-After` and a neutral
 * body; it echoes the CORS headers for `trustedOrigins` so a browser or the desktop webview can
 * read it. Preflight stays with the prefix route. The account limits and the off switch:
 * docs/features/auth.md.
 */
export function registerAuthRateLimits(
  http: HttpRouter,
  configuredOrigins: readonly string[],
  signedInUserId: RequestUserId,
  pendingTwoStepUserId: RequestUserId,
): void {
  // A trailing slash on `SITE_URL` must not drop the CORS headers of a 429 (a browser would see a
  // network failure instead of the status): compare origins without one.
  const trustedOrigins = configuredOrigins.map((origin) => origin.replace(/\/+$/, ""));
  for (const route of AUTH_RATE_LIMITED_ROUTES) {
    const found = http.lookup(route.path, "POST");
    if (found === null) throw new Error(`No auth handler registered for ${route.path}`);
    const inner = found[0] as unknown as RunnableAction;
    if (typeof inner._handler !== "function") {
      throw new Error(
        `The auth handler for ${route.path} has no _handler to delegate to: Convex changed httpAction`,
      );
    }
    http.route({
      path: route.path,
      method: "POST",
      handler: httpActionGeneric(async (ctx, request) => {
        const take = (
          name: AuthLimitName | "authTwoFactorAccount" | "authTwoFactorSignIn",
          key: string,
        ) => ctx.runMutation(internal.authRateLimit.consume, { name, key });
        let verdict: Awaited<ReturnType<typeof take>> = { ok: true };
        let waitingUserId: string | null = null;
        if (process.env.AUTH_RATE_LIMIT_DISABLED !== "true") {
          verdict = await take(route.limit, await addressKey(clientAddress(request.headers)));
        }
        if (verdict.ok && route.perAccount) {
          const userId = await signedInUserId(ctx, request.headers);
          if (userId !== null) verdict = await take("authTwoFactorAccount", userId);
          else if (route.limit === "authTwoFactor") {
            waitingUserId = await pendingTwoStepUserId(ctx, request.headers);
            if (waitingUserId !== null) {
              verdict = await take("authTwoFactorSignIn", waitingUserId);
            }
          }
        }
        if (verdict.ok) {
          const response = await inner._handler(ctx, request);
          if (waitingUserId !== null && !(await checkedACode(response))) {
            await ctx.runMutation(internal.authRateLimit.refundSignInCode, { key: waitingUserId });
          }
          return response;
        }
        const headers = new Headers({
          "content-type": "application/json",
          "retry-after": String(retryAfterSeconds(verdict.retryAfterMs)),
          "cache-control": "no-store",
        });
        const origin = request.headers.get("origin");
        if (origin !== null && trustedOrigins.includes(origin)) {
          headers.set("access-control-allow-origin", origin);
          headers.set("access-control-allow-credentials", "true");
          headers.set("access-control-expose-headers", "Retry-After, Set-Better-Auth-Cookie");
          headers.append("vary", "Origin");
        }
        return new Response(
          JSON.stringify({ code: "RATE_LIMITED", message: "Too many requests. Try again later." }),
          { status: 429, headers },
        );
      }),
    });
  }
}
