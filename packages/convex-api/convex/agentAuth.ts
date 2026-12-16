import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { computeAgentAccess, shouldTouchAgentKey } from "./lib/guard";
import { emitMeterTag } from "./lib/metering";
import { rateLimit } from "./lib/rateLimits";
import { quotaTierFor } from "./lib/usagePolicy";

/** Patches `lastUsedAt` when it is unset or at least `AGENT_KEY_TOUCH_INTERVAL_MS` old; returns `workspaceId` if found. */
async function touchKeyRow(
  ctx: Pick<MutationCtx, "db">,
  keyHash: string,
  now: number,
): Promise<string | null> {
  const key = await ctx.db
    .query("agentKeys")
    .withIndex("by_key_hash", (q) => q.eq("keyHash", keyHash))
    .first();
  if (key === null) return null;
  if (shouldTouchAgentKey(key.lastUsedAt, now)) {
    await ctx.db.patch(key._id, { lastUsedAt: now });
  }
  return key.workspaceId;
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
  ): Promise<
    | { ok: true; workspaceId: string }
    | { ok: false; retryAfterMs: number; workspaceId: string; reason?: "quota"; hardCap?: true }
  > => {
    const now = Date.now();
    const access = await computeAgentAccess(ctx.db, keyHash, now);
    emitMeterTag({ ws: access.workspaceId, act: "agent", op: "rate_limit" });
    // No database read and no tier unless the deployment enforces degradation (`usagePolicy`). At
    // the hard cap the write is refused before it takes a token (the debit would be wasted). It is
    // returned, not thrown, so the route still tags the call with its workspace before refusing.
    const tier = await quotaTierFor(ctx.db, access.workspaceId);
    if (tier === "hard_cap") {
      return { ok: false, retryAfterMs: 0, workspaceId: access.workspaceId, hardCap: true };
    }
    const result = await rateLimit(ctx, {
      name: tier === "soft_cap" ? "agentKeyWritesSoftCap" : "agentKeyWrites",
      key: access.agentKey!.id,
      throws: false,
    });
    // `computeAgentAccess` already loaded `lastUsedAt`; skip the redundant lookup when still fresh.
    if (shouldTouchAgentKey(access.agentKey!.lastUsedAt, now)) {
      await touchKeyRow(ctx, keyHash, now);
    }
    if (result.ok) return { ok: true, workspaceId: access.workspaceId };
    return {
      ok: false,
      retryAfterMs: Math.max(0, (result.retryAt ?? now) - now),
      workspaceId: access.workspaceId,
      ...(tier === "soft_cap" ? { reason: "quota" as const } : {}),
    };
  },
});

/** Records that the key was used: patches `lastUsedAt` only when it is unset or a minute old. */
export const touchKey = internalMutation({
  args: { keyHash: v.string() },
  handler: async (ctx, { keyHash }): Promise<null> => {
    const workspaceId = await touchKeyRow(ctx, keyHash, Date.now());
    if (workspaceId !== null) {
      emitMeterTag({ ws: workspaceId, act: "agent", op: "key_touch" });
    }
    return null;
  },
});
