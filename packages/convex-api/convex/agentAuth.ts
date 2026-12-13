import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { computeAgentAccess } from "./lib/guard";
import { rateLimit } from "./lib/rateLimits";

/** `lastUsedAt` is refreshed at most this often per key: a read writes at most one row a minute. */
const TOUCH_INTERVAL_MS = 60_000;

/** Patches `lastUsedAt` when it is unset or a minute old. */
async function touchKeyRow(
  ctx: Pick<MutationCtx, "db">,
  keyHash: string,
  now: number,
): Promise<void> {
  const key = await ctx.db
    .query("agentKeys")
    .withIndex("by_key_hash", (q) => q.eq("keyHash", keyHash))
    .first();
  if (key !== null && (key.lastUsedAt === undefined || now - key.lastUsedAt >= TOUCH_INTERVAL_MS)) {
    await ctx.db.patch(key._id, { lastUsedAt: now });
  }
}

/**
 * The first step of every agent write route, in its own mutation so the debit commits even when the
 * write that follows throws a 403 or a 409 (see docs/features/agents.md). It checks the key exactly like an agent
 * call does (`computeAgentAccess`, which throws `UNAUTHENTICATED`) and takes one token from the key's
 * bucket. A limited key is a returned result, never a throw: a throw would roll the debit back.
 * Internal: the key hash is the credential, there is no `ctx.auth`.
 */
export const debitWrite = internalMutation({
  args: { keyHash: v.string() },
  handler: async (
    ctx,
    { keyHash },
  ): Promise<{ ok: true } | { ok: false; retryAfterMs: number }> => {
    const now = Date.now();
    const access = await computeAgentAccess(ctx.db, keyHash, now);
    const result = await rateLimit(ctx, {
      name: "agentKeyWrites",
      key: access.agentKey!.id,
      throws: false,
    });
    await touchKeyRow(ctx, keyHash, now);
    if (result.ok) return { ok: true };
    return { ok: false, retryAfterMs: Math.max(0, (result.retryAt ?? now) - now) };
  },
});

/** Records that the key was used: patches `lastUsedAt` only when it is unset or a minute old. */
export const touchKey = internalMutation({
  args: { keyHash: v.string() },
  handler: async (ctx, { keyHash }): Promise<null> => {
    await touchKeyRow(ctx, keyHash, Date.now());
    return null;
  },
});
