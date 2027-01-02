import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import {
  PRUNED_BUCKET_NAMES,
  bucketRetentionMs,
  checkRateLimit,
  rateLimit,
  type AuthMailKind,
} from "./lib/rateLimits";

/**
 * Takes one token from an address-keyed auth bucket, the account-keyed two-step bucket or an operator
 * limit bucket. An address key is already a hash. Returns whether the call may go on and, when not, how long to
 * wait. `rateLimits` is `serverOnly`, which an internal mutation's raw `db` can write.
 */
export const consume = internalMutation({
  args: {
    name: v.union(
      v.literal("authSignUp"),
      v.literal("authVerificationEmail"),
      v.literal("authPasswordReset"),
      v.literal("authSignInEmail"),
      v.literal("authTwoFactor"),
      v.literal("authTwoFactorPassword"),
      v.literal("authTwoFactorAccount"),
      v.literal("opsCalls"),
      v.literal("opsAuthFailures"),
      v.literal("adminKitJoin"),
      v.literal("adminKitStatus"),
      v.literal("adminKitAuthFailures"),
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

const mail = {
  kind: v.union(v.literal("authResetMail"), v.literal("authVerificationMail")),
  recipient: v.string(),
  address: v.string(),
};

const mailBuckets = (kind: AuthMailKind, recipient: string, address: string) =>
  [
    { name: kind, key: `${recipient}:${address}` },
    { name: `${kind}Ceiling`, key: recipient },
  ] as const;

// See docs/features/auth.md
export const takeMail = internalMutation({
  args: mail,
  handler: async (ctx, { kind, recipient, address }): Promise<boolean> => {
    const buckets = mailBuckets(kind, recipient, address);
    for (const bucket of buckets) {
      if (!(await checkRateLimit(ctx, bucket)).ok) return false;
    }
    for (const bucket of buckets) await rateLimit(ctx, bucket);
    return true;
  },
});

export const refundMail = internalMutation({
  args: mail,
  handler: async (ctx, { kind, recipient, address }): Promise<void> => {
    for (const bucket of mailBuckets(kind, recipient, address)) {
      await rateLimit(ctx, { ...bucket, count: -1 });
    }
  },
});

const AUTH_PRUNE_PAGE = 200;

/**
 * Deletes the auth buckets that are older than their `bucketRetentionMs`, one allowlisted
 * name at a time and one 200-row page per transaction. A page always advances its cursor (even
 * when it deletes nothing) and a finished name moves to the next; the last one stops. Other rate
 * limit buckets are never touched.
 */
export const pruneExpiredBuckets = internalMutation({
  args: {
    nameIndex: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  handler: async (ctx, args): Promise<{ deleted: number }> => {
    const nameIndex = args.nameIndex ?? 0;
    const name = PRUNED_BUCKET_NAMES[nameIndex];
    if (name === undefined) return { deleted: 0 };
    const now = Date.now();
    const page = await ctx.db
      .query("rateLimits")
      .withIndex("name", (q) => q.eq("name", name))
      .paginate({ numItems: AUTH_PRUNE_PAGE, cursor: args.cursor ?? null });
    let deleted = 0;
    for (const row of page.page) {
      if (row.ts < now - bucketRetentionMs(name)) {
        await ctx.db.delete(row._id);
        deleted++;
      }
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.authRateLimit.pruneExpiredBuckets, {
        nameIndex,
        cursor: page.continueCursor,
      });
    } else if (nameIndex + 1 < PRUNED_BUCKET_NAMES.length) {
      await ctx.scheduler.runAfter(0, internal.authRateLimit.pruneExpiredBuckets, {
        nameIndex: nameIndex + 1,
        cursor: null,
      });
    }
    return { deleted };
  },
});
