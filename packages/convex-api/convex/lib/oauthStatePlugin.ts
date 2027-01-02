import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import { isDesktopBridgeUrl } from "./desktopOrigins";

/** Better Auth keeps a database-stored OAuth state this long. */
export const STATE_LIFETIME_SECONDS = 10 * 60;

const CALLBACK_PATH = "/callback/:id";
const COOKIE_HEADERS = ["set-cookie", "set-better-auth-cookie"];

type StoredState = { callbackURL?: unknown; newUserURL?: unknown };

/** True when every place this sign-in can land on success is the desktop bridge. */
function returnsToDesktop(stored: string, bridgeOrigin: string): boolean {
  const { callbackURL, newUserURL } = JSON.parse(stored) as StoredState;
  return [callbackURL, newUserURL ?? callbackURL].every(
    (url) => typeof url === "string" && isDesktopBridgeUrl(url, bridgeOrigin),
  );
}

// docs/features/auth.md, Decisions: the OAuth state cookie.
export function oauthStatePlugin(bridgeOrigin: string | null): BetterAuthPlugin {
  const desktopCallbacks = new WeakSet<Request>();

  return {
    id: "oauth-state-cookie",
    hooks: {
      before: [
        {
          matcher: (context: { path?: string }) => context.path === CALLBACK_PATH,
          handler: createAuthMiddleware(async (ctx) => {
            const state = (ctx.query as { state?: unknown } | undefined)?.state;
            if (bridgeOrigin !== null && ctx.request && typeof state === "string") {
              // The adapter, not `findVerificationValue`, which deletes an expired row: the
              // library would then lose the screen to send the person back to.
              const row = await ctx.context.adapter.findOne<{ value: string }>({
                model: "verification",
                where: [{ field: "identifier", value: `auth-state:${state}` }],
              });
              if (row !== null && returnsToDesktop(row.value, bridgeOrigin)) {
                desktopCallbacks.add(ctx.request);
                return;
              }
            }
            return {
              context: {
                context: {
                  oauthConfig: { ...ctx.context.oauthConfig, skipStateCookieCheck: false },
                },
              },
            };
          }),
        },
      ],
      after: [
        {
          matcher: (context: { path?: string; request?: Request }) =>
            context.path === CALLBACK_PATH &&
            context.request !== undefined &&
            desktopCallbacks.has(context.request),
          handler: createAuthMiddleware(async (ctx) => {
            for (const name of COOKIE_HEADERS) ctx.context.responseHeaders?.delete(name);
          }),
        },
      ],
    },
  };
}
