// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import type { GenericDatabaseReader } from "convex/server";
import type { DataModel } from "../_generated/dataModel";
import { appError } from "./errors";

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
  /** Active members of one workspace, pending invitations included when inviting. */
  maxMembersPerWorkspace: number;
  maxIssuesPerWorkspace: number;
  maxDocsPerWorkspace: number;
  /** Creating an agent or minting an agent key. */
  allowAgentKeys: boolean;
};

export const DEFAULT_TRIAL_LIMITS: TrialLimits = {
  maxWorkspaces: 1,
  maxMembersPerWorkspace: 3,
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

/**
 * Pure. `null` (uncapped) unless `TRIAL_SANDBOX_MODE` is exactly `"true"`. Optional overrides:
 * `TRIAL_MAX_WORKSPACES`, `TRIAL_MAX_MEMBERS_PER_WORKSPACE`, `TRIAL_MAX_ISSUES_PER_WORKSPACE`,
 * `TRIAL_MAX_DOCS_PER_WORKSPACE` (positive integers) and `TRIAL_ALLOW_AGENT_KEYS` (`"true"`).
 */
export function trialLimitsFromEnv(env: Env): TrialLimits | null {
  if (env.TRIAL_SANDBOX_MODE !== "true") return null;
  const d = DEFAULT_TRIAL_LIMITS;
  return {
    maxWorkspaces: positiveInt(env.TRIAL_MAX_WORKSPACES, d.maxWorkspaces),
    maxMembersPerWorkspace: positiveInt(
      env.TRIAL_MAX_MEMBERS_PER_WORKSPACE,
      d.maxMembersPerWorkspace,
    ),
    maxIssuesPerWorkspace: positiveInt(env.TRIAL_MAX_ISSUES_PER_WORKSPACE, d.maxIssuesPerWorkspace),
    maxDocsPerWorkspace: positiveInt(env.TRIAL_MAX_DOCS_PER_WORKSPACE, d.maxDocsPerWorkspace),
    allowAgentKeys: env.TRIAL_ALLOW_AGENT_KEYS === "true",
  };
}

/** The limits of this deployment, or `null` when it is not a trial sandbox. */
export const currentTrialLimits = (): TrialLimits | null => trialLimitsFromEnv(process.env);

export type TrialResource = "workspaces" | "members" | "issues" | "docs" | "agents";

const RESOURCE_COPY: Record<Exclude<TrialResource, "agents">, string> = {
  workspaces: "workspace",
  members: "member",
  issues: "issue",
  docs: "doc",
};

/** Pure. Throws `TRIAL_LIMIT_REACHED` when `current` already holds the cap; creating one more is refused. */
export function assertUnderTrialCap(
  resource: Exclude<TrialResource, "agents">,
  current: number,
  max: number,
): void {
  if (current < max) return;
  throw appError(
    "TRIAL_LIMIT_REACHED",
    `The trial sandbox allows at most ${max} ${RESOURCE_COPY[resource]}${max === 1 ? "" : "s"}`,
    { resource, limit: max },
  );
}

type Db = GenericDatabaseReader<DataModel>;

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
 * Before a member row is added (an invitation accepted) or promised (an invitation created):
 * active members stay under `maxMembersPerWorkspace`. Pass `invitationsDb` (the server-only reader)
 * to count the pending, unexpired invitations as seats too.
 */
export async function requireTrialMemberQuota(
  db: Db,
  workspaceId: string,
  options: { invitationsDb?: Db } = {},
  limits: TrialLimits | null = currentTrialLimits(),
): Promise<void> {
  if (limits === null) return;
  const active = await db
    .query("members")
    .withIndex("by_ws_status", (q) => q.eq("workspaceId", workspaceId).eq("status", "active"))
    .take(limits.maxMembersPerWorkspace);
  let total = active.length;
  if (options.invitationsDb !== undefined && total < limits.maxMembersPerWorkspace) {
    const now = Date.now();
    const invitations = await options.invitationsDb
      .query("invitations")
      .withIndex("by_ws_email", (q) => q.eq("workspaceId", workspaceId))
      .collect();
    total += invitations.filter(
      (row) => row.acceptedAt === undefined && row.revokedAt === undefined && row.expiresAt >= now,
    ).length;
  }
  assertUnderTrialCap("members", total, limits.maxMembersPerWorkspace);
}

/**
 * Before an issue is created. `sysDb` is the server-only reader: the workspace's issue counter
 * counts every number ever allocated, wherever the issue lives (a policy-filtered `issues` read
 * would miss other teams' and private rows).
 */
export async function requireTrialIssueQuota(
  sysDb: Db,
  workspaceId: string,
  limits: TrialLimits | null = currentTrialLimits(),
): Promise<void> {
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
  limits: TrialLimits | null = currentTrialLimits(),
): Promise<void> {
  if (limits === null) return;
  const counter = await sysDb
    .query("docCounters")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();
  assertUnderTrialCap("docs", counter === null ? 0 : counter.next - 1, limits.maxDocsPerWorkspace);
}

/** Before an agent or an agent key is created. */
export function requireTrialAgentKeysAllowed(
  limits: TrialLimits | null = currentTrialLimits(),
): void {
  if (limits === null || limits.allowAgentKeys) return;
  throw appError("TRIAL_LIMIT_REACHED", "Agent keys are not available in the trial sandbox", {
    resource: "agents",
    limit: 0,
  });
}
