// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import { createClient, type GenericCtx } from "@convex-dev/better-auth";
import { convex, crossDomain } from "@convex-dev/better-auth/plugins";
import { betterAuth } from "better-auth";
import { components } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { query } from "./_generated/server";
import authConfig from "./auth.config";
import { deliverResetPasswordEmail } from "./lib/authEmail";
import { isGoogleOAuthEnabled, requireAuthEnv } from "./lib/authEnv";
import { DESKTOP_ORIGINS, desktopBridgeOrigin } from "./lib/desktopOrigins";
import {
  EMAIL_TEMPLATE_VALUES,
  createEmailService,
  describeEmailFailure,
  readEmailConfig,
} from "./lib/email";
import { jwtPayloadFromUser } from "./lib/identity";

export const authComponent = createClient<DataModel>(components.betterAuth);

/**
 * `registerRoutes` calls `createAuth({})` while `http.ts` loads, before any deployment variable can
 * be set on a fresh deployment, and only reads `options` from it. That call (and `optionsOnly`) must
 * not throw; every real request gets a context and so a validated secret and site URL.
 */
function authEnvFor(ctx: GenericCtx<DataModel>, optionsOnly: boolean) {
  if (optionsOnly || Object.keys(ctx).length === 0) {
    return {
      secret: process.env.BETTER_AUTH_SECRET,
      siteUrl: process.env.SITE_URL,
      google: undefined,
    };
  }
  return requireAuthEnv(process.env);
}

export const createAuth = (
  ctx: GenericCtx<DataModel>,
  { optionsOnly } = { optionsOnly: false },
) => {
  const { secret, siteUrl, google } = authEnvFor(ctx, optionsOnly);
  const bridgeOrigin = desktopBridgeOrigin(process.env);
  return betterAuth({
    logger: { disabled: optionsOnly },
    secret,
    baseURL: siteUrl,
    // `bridgeOrigin` is this deployment's own site: the desktop's `callbackURL` is the bridge route
    // there, and the cross-domain plugin issues the one-time token only to an exact http(s) entry.
    trustedOrigins: siteUrl
      ? [siteUrl, ...DESKTOP_ORIGINS, ...(bridgeOrigin ? [bridgeOrigin] : [])]
      : [],
    database: authComponent.adapter(ctx),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      // Never rejects: a delivery failure must not reveal that the account exists (a 500 for a
      // real account vs the neutral 200 for an unknown one). See `deliverResetPasswordEmail`.
      sendResetPassword: ({ user, url }) =>
        deliverResetPasswordEmail({ email: user.email, url }, process.env),
    },
    ...(google
      ? {
          socialProviders: {
            google: {
              clientId: google.clientId,
              clientSecret: google.clientSecret,
              // Always show Google's account chooser, so the user picks the account (and the
              // browser profile is not forced to reuse the last Google session).
              prompt: "select_account",
            },
          },
        }
      : {}),
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        // `none` (or unset) keeps the log line used before email existed; a real provider sends
        // the message, and a misconfigured one throws naming the missing variable.
        const config = readEmailConfig(process.env);
        if (config.provider === "none") {
          console.log(`[auth] verification link for ${user.email}: ${url}`);
          return;
        }
        try {
          const result = await createEmailService(config).sendEmail(
            EMAIL_TEMPLATE_VALUES.VERIFY_EMAIL,
            user.email,
            { url, siteUrl },
          );
          if (result.id) {
            console.log(`[auth] sent verification email via ${config.provider} (id=${result.id})`);
          }
        } catch (err) {
          const { summary, fields } = describeEmailFailure(err);
          console.error(`[auth] failed to send verification email: ${summary}`, fields);
          throw err;
        }
      },
    },
    plugins: [
      convex({
        authConfig,
        jwt: {
          definePayload: jwtPayloadFromUser,
        },
      }),
      // The desktop webview is a different origin from the Convex site: its session travels in the
      // `Better-Auth-Cookie` header instead of a cookie. `siteUrl` is the web app, as above.
      ...(siteUrl ? [crossDomain({ siteUrl })] : []),
    ],
  });
};

export const getCurrentUser = query({
  args: {},
  handler: (ctx) => authComponent.safeGetAuthUser(ctx),
});

/**
 * Public and unguarded: the login and signup screens read it while signed out, to show "Continue
 * with Google" only on a deployment that can complete it. Booleans only, never a credential.
 */
export const getAuthProviders = query({
  args: {},
  handler: () => ({ google: isGoogleOAuthEnabled(process.env) }),
});
