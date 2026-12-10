import type { Auth, UserIdentity } from "convex/server";
import { appError } from "./errors";

export type VerifiedIdentity = { tokenIdentifier: string; email: string; name: string | null };

/** The user fields Better Auth hands to `definePayload`. */
type JwtUser = { email: string; emailVerified: boolean; name: string };

/**
 * Pure. The JWT claims Better Auth writes for a user. The component's `customJwt` provider passes
 * claims through verbatim, so the camel-case `emailVerified` here is the exact name
 * `ctx.auth.getUserIdentity()` returns and `verifiedIdentityFrom` reads.
 */
export function jwtPayloadFromUser({ user }: { user: JwtUser }) {
  return { email: user.email, emailVerified: user.emailVerified, name: user.name };
}

/**
 * Pure. The only reader of `emailVerified`, which is the claim `jwtPayloadFromUser` writes.
 * Throws UNAUTHENTICATED for no identity, an unverified email, or no email.
 */
export function verifiedIdentityFrom(identity: UserIdentity | null): VerifiedIdentity {
  if (
    identity === null ||
    identity.emailVerified !== true ||
    typeof identity.email !== "string" ||
    identity.email.trim() === ""
  ) {
    throw appError("UNAUTHENTICATED", "Sign in with a verified email");
  }
  return {
    tokenIdentifier: identity.tokenIdentifier,
    email: identity.email.toLowerCase(),
    name: identity.name ?? null,
  };
}

/** `verifiedIdentityFrom(await ctx.auth.getUserIdentity())` */
export async function requireVerifiedIdentity(ctx: { auth: Auth }): Promise<VerifiedIdentity> {
  return verifiedIdentityFrom(await ctx.auth.getUserIdentity());
}
