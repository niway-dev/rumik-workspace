import type { ScopeKey } from "@rumik/domain/scope";
import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { appendOperationWith } from "./lib/guard";
import { emitMeterTag } from "./lib/metering";
import { isPurging } from "./lib/workspaceState";

/**
 * The scheduled expiry of one lease, scheduled by a claim or a renewal at the holder's `expiresAt`.
 * Internal: no guard and no `ctx.auth`, the system is the actor. It clears the holder only when the
 * row still carries the same `tokenHash` and `expiresAt` it was scheduled for; a renewal, a release
 * or a new claim since then makes this job stale and it does nothing.
 */
export const expire = internalMutation({
  args: { leaseId: v.id("issueLeases"), tokenHash: v.string(), expiresAt: v.number() },
  handler: async (ctx, args): Promise<null> => {
    const row = await ctx.db.get(args.leaseId);
    if (row !== null) {
      emitMeterTag({ ws: row.workspaceId, act: "system", op: "job" });
    }
    if (
      row === null ||
      row.archivedAt !== undefined ||
      row.holder === undefined ||
      row.tokenHash !== args.tokenHash ||
      row.holder.expiresAt !== args.expiresAt
    ) {
      return null;
    }
    if (await isPurging(ctx.db, row.workspaceId)) return null;
    const now = Date.now();
    const rev = row.rev + 1;
    await ctx.db.patch(row._id, {
      holder: undefined,
      tokenHash: undefined,
      expireJobId: undefined,
      rev,
      updatedAt: now,
    });
    await appendOperationWith(
      ctx.db,
      row.workspaceId,
      { kind: "system", id: "system" },
      {
        source: "system",
        kind: "update",
        scopeKey: row.scopeKey as ScopeKey,
        rootKind: "issueLease",
        rootId: row.id,
        rootRev: rev,
        entityKind: "issueLease",
        entityId: row.id,
        patch: { holder: null, updatedAt: now },
      },
    );
    return null;
  },
});
