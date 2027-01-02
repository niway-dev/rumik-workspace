// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import type { GenericDatabaseReader } from "convex/server";
import type { DataModel } from "../_generated/dataModel";
import { appError, trialLimitCopy, type TrialLimitResource } from "./errors";

/**
 * "Try Rumik" capped trial sandbox. The caps exist ONLY on a deployment whose
 * `TRIAL_SANDBOX_MODE` variable is exactly `"true"` (Rumik's managed demo). A BYOC or self-hosted
 * deployment leaves it unset and has no artificial cap at all: every check below returns at once.
 * Once enabled, the policy fails closed: a malformed override falls back to the default cap, never
 * to "no cap". Counts include archived rows, so archiving does not free quota.
 */
export type TrialLimits = {
  /** Workspaces one person may own (active owner memberships). */
  maxWorkspaces: number;
  /** Active members of one workspace, pending invitations included when inviting; `null`: no cap. */
  maxMembersPerWorkspace: number | null;
  maxTeamsPerWorkspace: number;
  maxIssuesPerWorkspace: number;
  maxDocsPerWorkspace: number;
  /** Creating an agent or minting an agent key. */
  allowAgentKeys: boolean;
};

export const DEFAULT_TRIAL_LIMITS: TrialLimits = {
  maxWorkspaces: 1,
  maxMembersPerWorkspace: null,
  maxTeamsPerWorkspace: 2,
  maxIssuesPerWorkspace: 500,
  maxDocsPerWorkspace: 50,
  allowAgentKeys: false,
};

type Env = Record<string, string | undefined>;

/** A positive integer from `value`, else `fallback`: a blank or malformed override never lifts a cap. */
function positiveInt(value: string | undefined, fallback: number): number {
  const trimmed = value?.trim();
  if (trimmed === undefined || !/^\d+$/.test(trimmed)) return fallback;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

// See docs/features/workspace-and-teams.md.
export const UNLIMITED = "unlimited";
const UNREADABLE_MEMBER_CAP = 3;

function memberCap(value: string | undefined): number | null {
  const trimmed = value?.trim() ?? "";
  if (trimmed === "" || trimmed === UNLIMITED) return null;
  return positiveInt(trimmed, UNREADABLE_MEMBER_CAP);
}

/**
 * Pure. `null` (uncapped) unless `TRIAL_SANDBOX_MODE` is exactly `"true"`. Optional overrides:
 * `TRIAL_MAX_WORKSPACES`, `TRIAL_MAX_MEMBERS_PER_WORKSPACE`, `TRIAL_MAX_TEAMS_PER_WORKSPACE`,
 * `TRIAL_MAX_ISSUES_PER_WORKSPACE`, `TRIAL_MAX_DOCS_PER_WORKSPACE` (positive integers; members also
 * take `unlimited`) and `TRIAL_ALLOW_AGENT_KEYS` (`"true"`).
 */
export function trialLimitsFromEnv(env: Env): TrialLimits | null {
  if (env.TRIAL_SANDBOX_MODE !== "true") return null;
  const d = DEFAULT_TRIAL_LIMITS;
  return {
    maxWorkspaces: positiveInt(env.TRIAL_MAX_WORKSPACES, d.maxWorkspaces),
    maxMembersPerWorkspace: memberCap(env.TRIAL_MAX_MEMBERS_PER_WORKSPACE),
    maxTeamsPerWorkspace: positiveInt(env.TRIAL_MAX_TEAMS_PER_WORKSPACE, d.maxTeamsPerWorkspace),
    maxIssuesPerWorkspace: positiveInt(env.TRIAL_MAX_ISSUES_PER_WORKSPACE, d.maxIssuesPerWorkspace),
    maxDocsPerWorkspace: positiveInt(env.TRIAL_MAX_DOCS_PER_WORKSPACE, d.maxDocsPerWorkspace),
    allowAgentKeys: env.TRIAL_ALLOW_AGENT_KEYS === "true",
  };
}

/** The limits of this deployment, or `null` when it is not a trial sandbox. */
export const currentTrialLimits = (): TrialLimits | null => trialLimitsFromEnv(process.env);

export type TrialResource = TrialLimitResource;

/** Pure. Throws `TRIAL_LIMIT_REACHED` when `current` already holds the cap; creating one more is refused. */
export function assertUnderTrialCap(
  resource: Exclude<TrialResource, "agents">,
  current: number,
  max: number,
): void {
  if (current < max) return;
  throw appError("TRIAL_LIMIT_REACHED", trialLimitCopy(resource, max), { resource, limit: max });
}

type Db = GenericDatabaseReader<DataModel>;

/** Positive safe integer from a stored override, else `fallback`: a corrupt row never lifts a cap. */
function positiveOverride<F extends number | null>(
  value: number | undefined,
  fallback: F,
): number | F {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

/**
 * Resolves the effective limits for one workspace by merging any `serverOnly` `workspaceQuotas`
 * row over the deployment's `TRIAL_*` defaults. Uncapped deployments (`base === null`) stay
 * uncapped regardless of any stored override row.
 */
export async function effectiveWorkspaceTrialLimits(
  sysDb: Db,
  workspaceId: string,
  base: TrialLimits | null = currentTrialLimits(),
): Promise<TrialLimits | null> {
  if (base === null) return null;
  const override = await sysDb
    .query("workspaceQuotas")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();
  if (override === null) return base;
  return {
    maxWorkspaces: base.maxWorkspaces,
    maxMembersPerWorkspace: positiveOverride(override.maxMembers, base.maxMembersPerWorkspace),
    maxTeamsPerWorkspace: positiveOverride(override.maxTeams, base.maxTeamsPerWorkspace),
    maxIssuesPerWorkspace: positiveOverride(override.maxIssues, base.maxIssuesPerWorkspace),
    maxDocsPerWorkspace: positiveOverride(override.maxDocs, base.maxDocsPerWorkspace),
    allowAgentKeys:
      override.allowAgentKeys !== undefined ? override.allowAgentKeys : base.allowAgentKeys,
  };
}

/** Before a person creates a workspace: they own fewer than `maxWorkspaces` already. */
export async function requireTrialWorkspaceQuota(
  db: Db,
  userId: string,
  limits: TrialLimits | null = currentTrialLimits(),
): Promise<void> {
  if (limits === null) return;
  const rows = await db
    .query("members")
    .withIndex("by_user", (q) => q.eq("userId", userId))
    .collect();
  const owned = rows.filter((row) => row.role === "owner" && row.status === "active").length;
  assertUnderTrialCap("workspaces", owned, limits.maxWorkspaces);
}

/**
 * Before a member row is added (an invitation accepted or a suspended member reactivated) or
 * promised (an invitation created): active members stay under the workspace's effective member cap.
 * `sysDb` is the server-only reader (reads `workspaceQuotas` and, when `countPendingInvitations`
 * is set, `invitations`).
 */
export async function requireTrialMemberQuota(
  membersDb: Db,
  sysDb: Db,
  workspaceId: string,
  options: { countPendingInvitations?: boolean } = {},
  baseLimits: TrialLimits | null = currentTrialLimits(),
): Promise<void> {
  const limits = await effectiveWorkspaceTrialLimits(sysDb, workspaceId, baseLimits);
  const cap = limits?.maxMembersPerWorkspace ?? null;
  if (cap === null) return;
  const active = await membersDb
    .query("members")
    .withIndex("by_ws_status", (q) => q.eq("workspaceId", workspaceId).eq("status", "active"))
    .take(cap);
  let total = active.length;
  if (options.countPendingInvitations === true && total < cap) {
    const now = Date.now();
    const invitations = await sysDb
      .query("invitations")
      .withIndex("by_ws_email", (q) => q.eq("workspaceId", workspaceId))
      .collect();
    total += invitations.filter(
      (row) => row.acceptedAt === undefined && row.revokedAt === undefined && row.expiresAt >= now,
    ).length;
  }
  assertUnderTrialCap("members", total, cap);
}

/**
 * Before a team is created. `db` is the guarded reader: every member reads every team of the
 * workspace, and the first team of a new workspace does not come through here.
 */
export async function requireTrialTeamQuota(
  db: Db,
  sysDb: Db,
  workspaceId: string,
  baseLimits: TrialLimits | null = currentTrialLimits(),
): Promise<void> {
  const limits = await effectiveWorkspaceTrialLimits(sysDb, workspaceId, baseLimits);
  if (limits === null) return;
  const teams = await db
    .query("teams")
    .withIndex("by_ws_scope", (q) => q.eq("workspaceId", workspaceId))
    .take(limits.maxTeamsPerWorkspace);
  assertUnderTrialCap("teams", teams.length, limits.maxTeamsPerWorkspace);
}

/**
 * Before an issue is created. `sysDb` is the server-only reader: the workspace's issue counter
 * counts every number ever allocated, wherever the issue lives (a policy-filtered `issues` read
 * would miss other teams' and private rows).
 */
export async function requireTrialIssueQuota(
  sysDb: Db,
  workspaceId: string,
  baseLimits: TrialLimits | null = currentTrialLimits(),
): Promise<void> {
  const limits = await effectiveWorkspaceTrialLimits(sysDb, workspaceId, baseLimits);
  if (limits === null) return;
  const counter = await sysDb
    .query("issueCounters")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();
  assertUnderTrialCap(
    "issues",
    counter === null ? 0 : counter.next - 1,
    limits.maxIssuesPerWorkspace,
  );
}

/** Before a doc is created; same counter reasoning as {@link requireTrialIssueQuota}. */
export async function requireTrialDocQuota(
  sysDb: Db,
  workspaceId: string,
  baseLimits: TrialLimits | null = currentTrialLimits(),
): Promise<void> {
  const limits = await effectiveWorkspaceTrialLimits(sysDb, workspaceId, baseLimits);
  if (limits === null) return;
  const counter = await sysDb
    .query("docCounters")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();
  assertUnderTrialCap("docs", counter === null ? 0 : counter.next - 1, limits.maxDocsPerWorkspace);
}

/** Before an agent or an agent key is created. `sysDb` reads any per-workspace override. */
export async function requireTrialAgentKeysAllowed(
  sysDb: Db,
  workspaceId: string,
  baseLimits: TrialLimits | null = currentTrialLimits(),
): Promise<void> {
  const limits = await effectiveWorkspaceTrialLimits(sysDb, workspaceId, baseLimits);
  if (limits === null || limits.allowAgentKeys) return;
  throw appError("TRIAL_LIMIT_REACHED", trialLimitCopy("agents"), {
    resource: "agents",
    limit: 0,
  });
}

export type TrialQuotaMeter = { used: number; limit: number };

export type TrialQuotaUsage =
  | { enforced: false }
  | {
      enforced: true;
      limits: TrialLimits;
      usage: {
        /** Workspaces the caller owns (active owner memberships), against `maxWorkspaces`. */
        workspaces: TrialQuotaMeter;
        /** Active members plus live pending invitations, as an invitation is checked. */
        members: { used: number; limit: number | null };
        teams: TrialQuotaMeter;
        /** Issue numbers ever allocated; archiving does not free quota. */
        issues: TrialQuotaMeter;
        docs: TrialQuotaMeter;
        allowAgentKeys: boolean;
      };
    };

/**
 * What the trial meter shows: the effective limits of one workspace and how much of each is used,
 * with the same counting the create paths enforce (the issue and doc counters, active members plus
 * pending invitations, the caller's owner memberships in every workspace). `membersDb` reads this
 * workspace's `members` and `teams` (the guarded reader, which hides other workspaces' rows), `ownedWorkspaces`
 * is the caller's owner count from the raw lookup `ctx.sys.ownedWorkspaceCount`, and `sysDb` reads
 * the server-only tables. A read: it writes nothing and never returns a title, name or body.
 * `{ enforced: false }` on a deployment that is not a trial.
 */
export async function readTrialQuotaUsage(
  membersDb: Db,
  sysDb: Db,
  workspaceId: string,
  ownedWorkspaces: number,
  baseLimits: TrialLimits | null = currentTrialLimits(),
): Promise<TrialQuotaUsage> {
  const limits = await effectiveWorkspaceTrialLimits(sysDb, workspaceId, baseLimits);
  if (limits === null) return { enforced: false };
  const [activeMembers, teams, invitations, issueCounter, docCounter] = await Promise.all([
    membersDb
      .query("members")
      .withIndex("by_ws_status", (q) => q.eq("workspaceId", workspaceId).eq("status", "active"))
      .collect(),
    membersDb
      .query("teams")
      .withIndex("by_ws_scope", (q) => q.eq("workspaceId", workspaceId))
      .collect(),
    sysDb
      .query("invitations")
      .withIndex("by_ws_email", (q) => q.eq("workspaceId", workspaceId))
      .collect(),
    sysDb
      .query("issueCounters")
      .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
      .first(),
    sysDb
      .query("docCounters")
      .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
      .first(),
  ]);
  const now = Date.now();
  const pending = invitations.filter(
    (row) => row.acceptedAt === undefined && row.revokedAt === undefined && row.expiresAt >= now,
  ).length;
  return {
    enforced: true,
    limits,
    usage: {
      workspaces: {
        used: ownedWorkspaces,
        limit: limits.maxWorkspaces,
      },
      members: { used: activeMembers.length + pending, limit: limits.maxMembersPerWorkspace },
      teams: { used: teams.length, limit: limits.maxTeamsPerWorkspace },
      issues: {
        used: issueCounter === null ? 0 : issueCounter.next - 1,
        limit: limits.maxIssuesPerWorkspace,
      },
      docs: {
        used: docCounter === null ? 0 : docCounter.next - 1,
        limit: limits.maxDocsPerWorkspace,
      },
      allowAgentKeys: limits.allowAgentKeys,
    },
  };
}
