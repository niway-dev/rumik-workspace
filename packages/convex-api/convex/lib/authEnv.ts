export type GoogleOAuthEnv = { clientId: string; clientSecret: string };

export type AuthEnv = {
  secret: string;
  siteUrl: string;
  google?: GoogleOAuthEnv;
};

function required(env: Record<string, string | undefined>, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(
      `${name} is not set on this Convex deployment. Run \`bunx convex env set ${name} <value>\`; see docs/features/auth.md.`,
    );
  }
  return value;
}

function optionalGoogleOAuth(env: Record<string, string | undefined>): GoogleOAuthEnv | undefined {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId && !clientSecret) return undefined;
  if (!clientId) {
    throw new Error(
      "GOOGLE_CLIENT_ID is not set on this Convex deployment while GOOGLE_CLIENT_SECRET is set. Run `bunx convex env set GOOGLE_CLIENT_ID <value>`; see docs/features/auth.md.",
    );
  }
  if (!clientSecret) {
    throw new Error(
      "GOOGLE_CLIENT_SECRET is not set on this Convex deployment while GOOGLE_CLIENT_ID is set. Run `bunx convex env set GOOGLE_CLIENT_SECRET <value>`; see docs/features/auth.md.",
    );
  }
  return { clientId, clientSecret };
}

/**
 * Pure. Deployment variables Better Auth needs. Throws when `BETTER_AUTH_SECRET` or `SITE_URL` is
 * unset or blank, or when Google OAuth is half-configured (only one of `GOOGLE_CLIENT_ID` /
 * `GOOGLE_CLIENT_SECRET` is set). Trailing slashes on `SITE_URL` are stripped so the origin
 * compares equal to the browser's.
 */
export function requireAuthEnv(env: Record<string, string | undefined>): AuthEnv {
  const google = optionalGoogleOAuth(env);
  return {
    secret: required(env, "BETTER_AUTH_SECRET"),
    siteUrl: required(env, "SITE_URL").replace(/\/+$/, ""),
    ...(google ? { google } : {}),
  };
}

/**
 * Pure. True when both Google OAuth variables are set, the same condition under which `createAuth`
 * registers the provider. Never throws (a half-configured deployment is `false` here; the sign-in
 * request itself fails closed in `requireAuthEnv`), and returns a boolean only, never a value.
 */
export function isGoogleOAuthEnabled(env: Record<string, string | undefined>): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID?.trim() && env.GOOGLE_CLIENT_SECRET?.trim());
}
