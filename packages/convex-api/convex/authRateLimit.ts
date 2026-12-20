import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { rateLimit } from "./lib/rateLimits";

/**
 * Takes one token from an auth bucket (`AUTH_RATE_LIMITED_ROUTES`) for one client. The key is
 * already a hash of the address. Returns whether the call may go on and, when not, how long to
 * wait. `rateLimits` is `serverOnly`, which an internal mutation's raw `db` can write.
 */
export const consume = internalMutation({
  args: {
    name: v.union(
      v.literal("authSignUp"),
      v.literal("authVerificationEmail"),
      v.literal("authPasswordReset"),
      v.literal("authSignInEmail"),
    ),
    key: v.string(),
  },
  handler: async (
    ctx,
    { name, key },
  ): Promise<{ ok: true } | { ok: false; retryAfterMs: number }> => {
    const result = await rateLimit(ctx, { name, key, throws: false });
    if (result.ok) return { ok: true };
    return { ok: false, retryAfterMs: Math.max(0, (result.retryAt ?? Date.now()) - Date.now()) };
  },
});
