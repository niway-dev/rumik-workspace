import type { GenericDatabaseReader } from "convex/server";
import { v } from "convex/values";
import type { DataModel, Doc } from "./_generated/dataModel";
import { internalMutation, internalQuery } from "./_generated/server";
import { appError } from "./lib/errors";
import { operatorAuditActor, writeAuditEvent } from "./lib/auditLog";
import {
  MAX_ALLOWLIST_BATCH_LABEL_LENGTH,
  MAX_ALLOWLIST_NOTE_LENGTH,
  cleanOptionalText,
  normalizeAllowlistEmail,
} from "./lib/signupGate";
import { effectiveWorkspaceTrialLimits, type TrialLimits } from "./lib/trialQuotas";
import { findActiveWorkspace, isWorkspaceActive } from "./lib/workspaceState";

/** Most emails one `approveEmails` call accepts. */
export const MAX_APPROVE_BATCH = 100;
/** Default and largest page of `getAllowlistStatus`. */
export const DEFAULT_STATUS_LIMIT = 100;
export const MAX_STATUS_LIMIT = 250;
/** Memberships and members counted per redeemed email: a bound, never a full scan. */
const MAX_WORKSPACES_PER_ENTRY = 10;
const MAX_MEMBER_COUNT = 1000;

export type ApproveState = "created" | "updated" | "already_approved" | "reapproved";

export type ApproveResult = {
  emailNormalized: string;
  state: ApproveState;
  redeemedAt: number | null;
};

export type SignupDecision =
  | { allowed: true; reason: "allowlist" | "invitation" }
  | { allowed: false };

async function entryFor(
  db: GenericDatabaseReader<DataModel>,
  emailNormalized: string,
): Promise<Doc<"signupAllowlist"> | null> {
  return await db
    .query("signupAllowlist")
    .withIndex("by_email", (q) => q.eq("emailNormalized", emailNormalized))
    .first();
}

/**
 * The sign-up gate's one question, answered and recorded atomically: may this email create an
 * account? Called only by Better Auth's `user.create.before` hook, and only when the deployment
 * runs with `SIGNUP_INVITE_ONLY="true"`. An `approved` entry allows it and stamps `redeemedAt` on
 * first use; otherwise an invitation that is still live (not accepted, not revoked, not expired)
 * allows it without touching the allowlist; everything else, and every malformed email, is refused.
 * The two paths are independent: a `revoked` entry is refused on its own, but a teammate whose
 * workspace owner invited them still gets in through the live invitation.
 */
export const checkAndConsumeForSignup = internalMutation({
  args: { email: v.string() },
  handler: async (ctx, args): Promise<SignupDecision> => {
    const email = normalizeAllowlistEmail(args.email);
    if (email === null) return { allowed: false };
    const now = Date.now();
    const entry = await entryFor(ctx.db, email);
    if (entry !== null && entry.status === "approved") {
      await ctx.db.patch(entry._id, {
        redeemedAt: entry.redeemedAt ?? now,
        updatedAt: now,
      });
      return { allowed: true, reason: "allowlist" };
    }
    const invitations = await ctx.db
      .query("invitations")
      .withIndex("by_email", (q) => q.eq("email", email))
      .collect();
    for (const row of invitations) {
      if (row.acceptedAt !== undefined || row.revokedAt !== undefined || row.expiresAt < now) {
        continue;
      }
      if ((await findActiveWorkspace(ctx.db, row.workspaceId)) !== null) {
        return { allowed: true, reason: "invitation" };
      }
    }
    return { allowed: false };
  },
});

/**
 * Operator-only (`/ops/v1/allowlist.approve` or `npx convex run signupAllowlist:approveEmails`).
 * Idempotent upsert per email: creates an `approved` row, or re-approves a revoked one (clearing
 * `revokedAt`), keeping `redeemedAt` of an existing row, and its `approvedAt` unless it was revoked (a re-approval stamps a fresh one). `batchLabel` and `note`
 * replace the stored values only when passed. Duplicate emails in one call collapse to one result.
 * `unlessRevokedSince` refuses the whole call when an email was revoked at or after that time, so the
 * retry of an older decision never undoes a newer revocation.
 */
export const approveEmails = internalMutation({
  args: {
    emails: v.array(v.string()),
    batchLabel: v.optional(v.string()),
    note: v.optional(v.string()),
    operatorEmail: v.optional(v.string()),
    unlessRevokedSince: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ results: ApproveResult[] }> => {
    if (args.emails.length < 1 || args.emails.length > MAX_APPROVE_BATCH) {
      throw appError("VALIDATION", `emails must hold 1 to ${MAX_APPROVE_BATCH} addresses`, {
        field: "emails",
      });
    }
    const normalized: string[] = [];
    for (const raw of args.emails) {
      const email = normalizeAllowlistEmail(raw);
      if (email === null)
        throw appError("VALIDATION", "emails holds an invalid address", { field: "emails" });
      if (!normalized.includes(email)) normalized.push(email);
    }
    const batchLabel = cleanOptionalText(
      args.batchLabel,
      MAX_ALLOWLIST_BATCH_LABEL_LENGTH,
      "batchLabel",
    );
    const note = cleanOptionalText(args.note, MAX_ALLOWLIST_NOTE_LENGTH, "note");
    const now = Date.now();
    const results: ApproveResult[] = [];
    let changedCount = 0;
    for (const emailNormalized of normalized) {
      const entry = await entryFor(ctx.db, emailNormalized);
      if (entry === null) {
        await ctx.db.insert("signupAllowlist", {
          emailNormalized,
          status: "approved",
          ...(batchLabel === undefined ? {} : { batchLabel }),
          ...(note === undefined ? {} : { note }),
          approvedAt: now,
          updatedAt: now,
        });
        results.push({ emailNormalized, state: "created", redeemedAt: null });
        changedCount += 1;
        continue;
      }
      const wasApproved = entry.status === "approved";
      if (
        !wasApproved &&
        args.unlessRevokedSince !== undefined &&
        (entry.revokedAt ?? entry.updatedAt) >= args.unlessRevokedSince
      ) {
        throw appError("CONFLICT", "Access was revoked after this approval");
      }
      const changed =
        !wasApproved ||
        (batchLabel !== undefined && batchLabel !== entry.batchLabel) ||
        (note !== undefined && note !== entry.note);
      if (changed) {
        await ctx.db.replace(entry._id, {
          emailNormalized,
          status: "approved",
          batchLabel: batchLabel ?? entry.batchLabel,
          note: note ?? entry.note,
          // A re-approval is a fresh approval: the old revocation no longer applies.
          approvedAt: wasApproved ? entry.approvedAt : now,
          ...(entry.redeemedAt === undefined ? {} : { redeemedAt: entry.redeemedAt }),
          updatedAt: now,
        });
      }
      if (changed) changedCount += 1;
      results.push({
        emailNormalized,
        state: !wasApproved ? "reapproved" : changed ? "updated" : "already_approved",
        redeemedAt: entry.redeemedAt ?? null,
      });
    }
    if (changedCount > 0) {
      await writeAuditEvent(ctx.db, {
        action: "operator.allowlist_approved",
        actor: await operatorAuditActor(args.operatorEmail),
        target: { kind: "allowlist", id: "allowlist" },
        outcome: "success",
        metadata: { count: changedCount },
      });
    }
    return { results };
  },
});

/**
 * Operator-only. Marks one entry `revoked`: sign-up for that email is refused from the next
 * attempt. It never deletes a Better Auth user or a membership, so an account that already
 * redeemed the entry keeps working (`alreadyRedeemed`). An unknown email is `not_found`; revoking
 * twice is idempotent.
 */
export const revokeEmail = internalMutation({
  args: {
    email: v.string(),
    note: v.optional(v.string()),
    operatorEmail: v.optional(v.string()),
  },
  handler: async (
    ctx,
    args,
  ): Promise<{
    emailNormalized: string;
    status: "revoked" | "not_found";
    alreadyRedeemed: boolean;
  }> => {
    const emailNormalized = normalizeAllowlistEmail(args.email);
    if (emailNormalized === null) {
      throw appError("VALIDATION", "email is not valid", { field: "email" });
    }
    const note = cleanOptionalText(args.note, MAX_ALLOWLIST_NOTE_LENGTH, "note");
    const entry = await entryFor(ctx.db, emailNormalized);
    if (entry === null) return { emailNormalized, status: "not_found", alreadyRedeemed: false };
    if (entry.status !== "revoked") {
      const now = Date.now();
      await ctx.db.patch(entry._id, {
        status: "revoked",
        revokedAt: now,
        updatedAt: now,
        ...(note === undefined ? {} : { note }),
      });
      await writeAuditEvent(ctx.db, {
        action: "operator.allowlist_revoked",
        actor: await operatorAuditActor(args.operatorEmail),
        target: { kind: "allowlist", id: "allowlist" },
        outcome: "success",
        metadata: { count: 1 },
      });
    }
    return { emailNormalized, status: "revoked", alreadyRedeemed: entry.redeemedAt !== undefined };
  },
});

export type WorkspaceActivation = {
  workspaceId: string;
  slug: string;
  role: string;
  memberStatus: string;
  activeMembers: number;
  issuesAllocated: number;
  docsAllocated: number;
  limits: TrialLimits | null;
};

export type AllowlistStatusEntry = {
  emailNormalized: string;
  status: "approved" | "revoked";
  batchLabel: string | null;
  note: string | null;
  approvedAt: number;
  revokedAt: number | null;
  redeemedAt: number | null;
  workspaces: WorkspaceActivation[];
};

/**
 * Operator-only. The allowlist entries (one per asked email, or one page by `status`) and, for a
 * redeemed email, counts only: the workspaces it belongs to, their active member count, how many
 * issue and doc numbers were allocated, and the effective trial limits. It never reads or returns
 * an issue, doc, comment or attachment, nor a title, name or body of one.
 */
export type AllowlistStatusArgs = {
  emails?: string[];
  status?: "approved" | "revoked";
  limit?: number;
};

async function allowlistStatus(
  db: GenericDatabaseReader<DataModel>,
  args: AllowlistStatusArgs,
): Promise<{ entries: AllowlistStatusEntry[] }> {
  const limit = Math.min(
    Math.max(Math.trunc(args.limit ?? DEFAULT_STATUS_LIMIT), 1),
    MAX_STATUS_LIMIT,
  );
  let rows: Doc<"signupAllowlist">[];
  if (args.emails !== undefined) {
    if (args.emails.length > MAX_STATUS_LIMIT) {
      throw appError("VALIDATION", `emails holds at most ${MAX_STATUS_LIMIT} addresses`, {
        field: "emails",
      });
    }
    rows = [];
    const seen = new Set<string>();
    for (const raw of args.emails) {
      const email = normalizeAllowlistEmail(raw);
      if (email === null || seen.has(email)) continue;
      seen.add(email);
      const row = await entryFor(db, email);
      if (row !== null && (args.status === undefined || row.status === args.status)) {
        rows.push(row);
      }
    }
    rows = rows.slice(0, limit);
  } else if (args.status !== undefined) {
    const status = args.status;
    rows = await db
      .query("signupAllowlist")
      .withIndex("by_status_updated", (q) => q.eq("status", status))
      .order("desc")
      .take(limit);
  } else {
    rows = await db.query("signupAllowlist").order("desc").take(limit);
  }

  const entries: AllowlistStatusEntry[] = [];
  for (const row of rows) {
    const workspaces: WorkspaceActivation[] = [];
    if (row.redeemedAt !== undefined) {
      const memberships = await db
        .query("members")
        .withIndex("by_email", (q) => q.eq("email", row.emailNormalized))
        .take(MAX_WORKSPACES_PER_ENTRY);
      for (const member of memberships) {
        const workspace = await db
          .query("workspaces")
          .withIndex("by_logical_id", (q) => q.eq("id", member.workspaceId))
          .first();
        if (!isWorkspaceActive(workspace)) continue;
        const active = await db
          .query("members")
          .withIndex("by_ws_status", (q) =>
            q.eq("workspaceId", member.workspaceId).eq("status", "active"),
          )
          .take(MAX_MEMBER_COUNT);
        const issues = await db
          .query("issueCounters")
          .withIndex("by_ws", (q) => q.eq("workspaceId", member.workspaceId))
          .first();
        const docs = await db
          .query("docCounters")
          .withIndex("by_ws", (q) => q.eq("workspaceId", member.workspaceId))
          .first();
        workspaces.push({
          workspaceId: member.workspaceId,
          slug: workspace.slug,
          role: member.role,
          memberStatus: member.status,
          activeMembers: active.length,
          issuesAllocated: issues === null ? 0 : issues.next - 1,
          docsAllocated: docs === null ? 0 : docs.next - 1,
          limits: await effectiveWorkspaceTrialLimits(db, member.workspaceId),
        });
      }
    }
    entries.push({
      emailNormalized: row.emailNormalized,
      status: row.status,
      batchLabel: row.batchLabel ?? null,
      note: row.note ?? null,
      approvedAt: row.approvedAt,
      revokedAt: row.revokedAt ?? null,
      redeemedAt: row.redeemedAt ?? null,
      workspaces,
    });
  }
  return { entries };
}

const statusArgs = {
  emails: v.optional(v.array(v.string())),
  status: v.optional(v.union(v.literal("approved"), v.literal("revoked"))),
  limit: v.optional(v.number()),
};

export const getAllowlistStatus = internalQuery({
  args: statusArgs,
  handler: async (ctx, args): Promise<{ entries: AllowlistStatusEntry[] }> =>
    await allowlistStatus(ctx.db, args),
});

export const recordAllowlistStatusRead = internalMutation({
  args: { count: v.number(), operatorEmail: v.optional(v.string()) },
  handler: async (ctx, { count, operatorEmail }): Promise<null> => {
    await writeAuditEvent(ctx.db, {
      action: "operator.allowlist_status_read",
      actor: await operatorAuditActor(operatorEmail),
      target: { kind: "allowlist", id: "allowlist" },
      outcome: "success",
      metadata: { count },
    });
    return null;
  },
});
