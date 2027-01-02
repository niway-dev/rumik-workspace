import type { GenericActionCtx } from "convex/server";
// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import { createClient, type GenericCtx } from "@convex-dev/better-auth";
import { convex, crossDomain } from "@convex-dev/better-auth/plugins";
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { twoFactor } from "better-auth/plugins";
import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { query } from "./_generated/server";
import authConfig from "./auth.config";
import { deliverResetPasswordEmail } from "./lib/authEmail";
import { isGoogleOAuthEnabled, requireAuthEnv } from "./lib/authEnv";
import { desktopBridgeOrigin, desktopOrigins } from "./lib/desktopOrigins";
import {
  EMAIL_TEMPLATE_VALUES,
  createEmailService,
  describeEmailFailure,
  emailProviderSends,
  readEmailConfig,
} from "./lib/email";
import { jwtPayloadFromUser } from "./lib/identity";
import { addressKey } from "./lib/authRateLimit";
import { recipientKey, type AuthMailKind } from "./lib/rateLimits";
import { securityLogPlugin } from "./lib/securityLogPlugin";
import { twoStepGuardPlugin } from "./lib/twoStepGuardPlugin";
import { visitorAddress } from "./lib/visitorAddress";
import {
  SIGNUP_WAITLIST_MESSAGE,
  SIGNUP_WAITLIST_ONLY,
  isSignupInviteOnly,
} from "./lib/signupGate";

export const authComponent = createClient<DataModel>(components.betterAuth);

type MutationRunner = Pick<GenericActionCtx<DataModel>, "runMutation">;

/** Better Auth's HTTP routes run in an action context; a query or mutation context cannot create users. */
export function canRunMutations(
  ctx: GenericCtx<DataModel>,
): ctx is GenericCtx<DataModel> & MutationRunner {
  return typeof (ctx as Partial<MutationRunner>).runMutation === "function";
}

/**
 * The sign-up gate, behind `SIGNUP_INVITE_ONLY="true"` (unset or any other value: open sign-up and
 * no database read). Better Auth runs `user.create.before` for every new account (email and
 * password, Google, the desktop's sign-in), before a user row or a verification email exists, so
 * one check covers a direct `*.convex.site/api/auth/*` call as well. It fails closed: a context
 * that cannot run the check refuses the sign-up.
 */
export async function assertSignupAllowed(
  ctx: GenericCtx<DataModel>,
  email: string,
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  if (!isSignupInviteOnly(env)) return;
  const decision = canRunMutations(ctx)
    ? await ctx.runMutation(internal.signupAllowlist.checkAndConsumeForSignup, { email })
    : { allowed: false };
  if (decision.allowed) return;
  // Not "FORBIDDEN": Better Auth answers a 403 from the email sign-up route with a synthetic success
  // (its duplicate-email response, so an existing account cannot be probed), and the caller would
  // never see the code. 422 reaches the client; Google's callback redirects with the code either way.
  throw new APIError("UNPROCESSABLE_ENTITY", {
    code: SIGNUP_WAITLIST_ONLY,
    message: SIGNUP_WAITLIST_MESSAGE,
  });
}

// See docs/features/auth.md
async function sendCappedMail(
  ctx: GenericCtx<DataModel>,
  kind: AuthMailKind,
  email: string,
  request: Request | undefined,
  send: () => Promise<boolean | void>,
): Promise<void> {
  if (!emailProviderSends(process.env)) {
    await send();
    return;
  }
  if (!canRunMutations(ctx)) return;
  const mail = {
    kind,
    recipient: await recipientKey(email),
    address: await addressKey(request ? await visitorAddress(request.headers) : "unknown"),
  };
  if (!(await ctx.runMutation(internal.authRateLimit.takeMail, mail))) {
    console.log(`[auth] ${kind}: recipient limit reached, mail not sent`);
    return;
  }
  let sent = false;
  try {
    sent = (await send()) !== false;
  } finally {
    if (!sent) await ctx.runMutation(internal.authRateLimit.refundMail, mail);
  }
}

async function isBeingDeleted(ctx: GenericCtx<DataModel>, userId: string): Promise<boolean> {
  if (!("runQuery" in ctx)) return true;
  return await ctx.runQuery(internal.accountDeletion.isDeleting, { userId });
}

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
      ? [siteUrl, ...desktopOrigins(siteUrl), ...(bridgeOrigin ? [bridgeOrigin] : [])]
      : [],
    database: authComponent.adapter(ctx),
    // Keep these disabled: docs/features/auth.md
    disabledPaths: [
      "/two-factor/send-otp",
      "/two-factor/verify-otp",
      "/verify-password",
      "/change-password",
    ],
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            // Keep this refusal: docs/features/data-export-and-deletion.md
            if (await isBeingDeleted(ctx, session.userId)) return false;
            return { data: session };
          },
        },
      },
      user: {
        create: {
          before: async (user) => {
            await assertSignupAllowed(ctx, user.email);
            return { data: user };
          },
        },
      },
    },
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: true,
      // Revokes every older Better Auth session; already-issued Convex JWTs stay valid until their
      // 15-minute expiry.
      revokeSessionsOnPasswordReset: true,
      // Never rejects: a delivery failure must not reveal that the account exists (a 500 for a
      // real account vs the neutral 200 for an unknown one). See `deliverResetPasswordEmail`.
      sendResetPassword: ({ user, url }, request) =>
        sendCappedMail(ctx, "authResetMail", user.email, request, () =>
          deliverResetPasswordEmail({ email: user.email, url }, process.env),
        ),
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
      sendVerificationEmail: ({ user, url }, request) =>
        sendCappedMail(ctx, "authVerificationMail", user.email, request, async () => {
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
              console.log(
                `[auth] sent verification email via ${config.provider} (id=${result.id})`,
              );
            }
          } catch (err) {
            const { summary, fields } = describeEmailFailure(err);
            console.error(`[auth] failed to send verification email: ${summary}`, fields);
            throw err;
          }
        }),
    },
    plugins: [
      convex({
        authConfig,
        jwt: {
          definePayload: jwtPayloadFromUser,
        },
      }),
      // Plugin order is load-bearing: see docs/features/auth.md, "How it works".
      twoStepGuardPlugin(),
      twoFactor({ issuer: "Rumik" }),
      securityLogPlugin((event) =>
        canRunMutations(ctx)
          ? ctx.runMutation(internal.auditLog.recordAccountEvent, event)
          : Promise.resolve(),
      ),
      // The desktop webview is a different origin from the Convex site: its session travels in the
      // `Better-Auth-Cookie` header instead of a cookie. `siteUrl` is the web app, as above.
      ...(siteUrl ? [crossDomain({ siteUrl })] : []),
    ],
  });
};

export async function signedInUserId(ctx: unknown, headers: Headers): Promise<string | null> {
  const found = await createAuth(ctx as GenericCtx<DataModel>).api.getSession({
    headers: new Headers(headers),
    query: { disableCookieCache: true, disableRefresh: true },
  });
  return found?.user.id ?? null;
}

export const getCurrentUser = query({
  args: {},
  handler: async (ctx) => {
    const user = await authComponent.safeGetAuthUser(ctx);
    if (!user || (await isBeingDeleted(ctx, user._id))) return null;
    return user;
  },
});

/**
 * Public and unguarded: the login and signup screens read it while signed out, to show "Continue
 * with Google" only on a deployment that can complete it, and the invite-only notice only where
 * `SIGNUP_INVITE_ONLY` is on. Booleans only, never a credential or an allowlist entry.
 */
export const getAuthProviders = query({
  args: {},
  handler: () => ({
    google: isGoogleOAuthEnabled(process.env),
    inviteOnly: isSignupInviteOnly(process.env),
  }),
});
