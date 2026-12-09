import type { Auth, UserIdentity } from "convex/server";
import { appError } from "./errors";

export type VerifiedIdentity = { tokenIdentifier: string; email: string; name: string | null };

/**
 * Pure. The only reader of `emailVerified`: Convex exposes the JWT claim `email_verified` under
 * that camel-case name. Throws UNAUTHENTICATED for no identity, an unverified email, or no email.
 */
export function verifiedIdentityFrom(identity: UserIdentity | null): VerifiedIdentity {
  if (identity === null || identity.emailVerified !== true || !identity.email) {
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
