import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint, createAuthMiddleware } from "better-auth/api";

const COOKIE_HEADERS = ["cookie", "better-auth-cookie"];
const TRUST_COOKIE = /trust_device=([^;,]*)/g;
const TRUST_RECORD = /trust-device-[A-Za-z0-9_-]+/;

function decoded(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function presentedTrustRecords(headers: Headers): string[] {
  return COOKIE_HEADERS.flatMap((name) =>
    [...(headers.get(name) ?? "").matchAll(TRUST_COOKIE)].flatMap(
      (match) => decoded(match[1]!).match(TRUST_RECORD)?.[0] ?? [],
    ),
  );
}

// No device is ever remembered: docs/features/auth.md, "How it works".
export function twoStepGuardPlugin() {
  return {
    id: "two-step-guard",
    endpoints: {
      // Keep this server only: docs/features/auth.md
      pendingTwoStepUser: createAuthEndpoint.serverOnly({ method: "GET" }, async (ctx) => {
        const { name } = ctx.context.createAuthCookie("two_factor");
        const identifier = await ctx.getSignedCookie(name, ctx.context.secret);
        if (!identifier) return ctx.json({ userId: null });
        const challenge = await ctx.context.internalAdapter.findVerificationValue(identifier);
        const live = challenge !== null && new Date(challenge.expiresAt).getTime() > Date.now();
        return ctx.json({ userId: live ? challenge.value : null });
      }),
    },
    hooks: {
      before: [
        {
          matcher: (context: { path?: string }) =>
            context.path?.startsWith("/two-factor/verify-") === true,
          handler: createAuthMiddleware(async (ctx) => {
            const body = (ctx.body ?? {}) as Record<string, unknown>;
            delete body.trustDevice;
            delete body.disableSession;
          }),
        },
        {
          matcher: (context: { path?: string }) => context.path === "/sign-in/email",
          handler: createAuthMiddleware(async (ctx) => {
            for (const identifier of presentedTrustRecords(ctx.headers ?? new Headers())) {
              await ctx.context.internalAdapter.deleteVerificationByIdentifier(identifier);
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
