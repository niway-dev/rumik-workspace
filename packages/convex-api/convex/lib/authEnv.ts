export type AuthEnv = { secret: string; siteUrl: string };

function required(env: Record<string, string | undefined>, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new Error(
      `${name} is not set on this Convex deployment. Run \`bunx convex env set ${name} <value>\`; see docs/features/auth.md.`,
    );
  }
  return value;
}

/**
 * Pure. The two deployment variables Better Auth needs. Throws when either is unset or blank:
 * without `BETTER_AUTH_SECRET` Better Auth falls back to a public default secret (anyone could
 * forge a verification token), and without `SITE_URL` links and trusted origins point at the wrong
 * host. Trailing slashes on `SITE_URL` are stripped, so the origin compares equal to the browser's.
 */
export function requireAuthEnv(env: Record<string, string | undefined>): AuthEnv {
  return {
    secret: required(env, "BETTER_AUTH_SECRET"),
    siteUrl: required(env, "SITE_URL").replace(/\/+$/, ""),
  };
}
