import { RULE_TRIGGERS, validateBranchGlob } from "@rumik/domain/git";
import type { GenericDatabaseWriter, Scheduler } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { auditActorOf, writeAuditEvent } from "../lib/auditLog";
import { insertDefaultRules, teamHasRules } from "../lib/githubDefaultRules";
import type { Access } from "../lib/guard";
import { insertRuleRow, patchRuleAndForget } from "../lib/workflowStore";
import { requireMemberActor, requireTeamManager } from "./access";
import { loadIssue } from "./issues";
import type { ReadCtx } from "./shared";

type RuleWriteCtx = {
  db: GenericDatabaseWriter<DataModel>;
  sys: { db: GenericDatabaseWriter<DataModel> };
};
/** Edits and archives also schedule the cleanup of the server-owned edge memory. */
type RuleEditCtx = RuleWriteCtx & { scheduler: Scheduler };
type Rule = Doc<"automationRules">;
type Action = Rule["action"];

export type RuleView = {
  id: string;
  teamId: string;
  trigger: Rule["trigger"];
  repoLinkId: string | null;
  targetBranchGlob: string | null;
  allowBackward: boolean;
  action: Action;
  position: number;
  enabled: boolean;
};

export type PullRequestLinkView = {
  id: string;
  number: number;
  title: string;
  url: string;
  repoFullName: string;
  state: Doc<"pullRequestLinks">["state"];
  reviewState: Doc<"pullRequestLinks">["reviewState"];
  /** `false` for a pull request from a fork by someone who is not on the issue's team. */
  trusted: boolean;
  isFork: boolean;
};

export type RuleInput = {
  trigger?: unknown;
  repoLinkId?: unknown;
  targetBranchGlob?: unknown;
  allowBackward?: unknown;
  action?: unknown;
  position?: unknown;
  enabled?: unknown;
};

const viewOf = (row: Rule): RuleView => ({
  id: row.id,
  teamId: row.teamId,
  trigger: row.trigger,
  repoLinkId: row.repoLinkId ?? null,
  targetBranchGlob: row.targetBranchGlob ?? null,
  allowBackward: row.allowBackward ?? false,
  action: row.action,
  position: row.position,
  enabled: row.enabled,
});

async function loadTeamForManager(ctx: RuleWriteCtx, access: Access, teamId: unknown) {
  if (typeof teamId !== "string") throw appError("VALIDATION", "teamId is required");
  const team = await ctx.db
    .query("teams")
    .withIndex("by_logical_id", (q) => q.eq("id", teamId))
    .first();
  if (team === null || team.workspaceId !== access.workspaceId || team.archivedAt !== undefined) {
    throw appError("NOT_FOUND", "Team not found");
  }
  requireTeamManager(access, team.id);
  return team;
}

async function loadRule(ctx: RuleWriteCtx, access: Access, ruleId: unknown): Promise<Rule> {
  if (typeof ruleId !== "string") throw appError("VALIDATION", "ruleId is required");
  const rule = await ctx.db
    .query("automationRules")
    .withIndex("by_logical_id", (q) => q.eq("id", ruleId))
    .first();
  if (rule === null || rule.workspaceId !== access.workspaceId || rule.archivedAt !== undefined) {
    throw appError("NOT_FOUND", "Rule not found");
  }
  requireTeamManager(access, rule.teamId);
  return rule;
}

/** A rule's pieces, checked against the team: a known trigger, a valid glob, a live repository link and status. */
async function validateRuleFields(
  ctx: RuleWriteCtx,
  access: Access,
  teamId: string,
  input: RuleInput,
): Promise<
  Partial<
    Pick<
      Rule,
      "trigger" | "repoLinkId" | "targetBranchGlob" | "allowBackward" | "action" | "enabled"
    >
  >
> {
  const out: Partial<Rule> = {};
  if (input.trigger !== undefined) {
    if (!RULE_TRIGGERS.includes(input.trigger as Rule["trigger"])) {
      throw appError("VALIDATION", "Unknown trigger", { field: "trigger" });
    }
    out.trigger = input.trigger as Rule["trigger"];
  }
  if (input.targetBranchGlob !== undefined && input.targetBranchGlob !== null) {
    const problem =
      typeof input.targetBranchGlob === "string"
        ? validateBranchGlob(input.targetBranchGlob)
        : "Not text";
    if (problem !== null) {
      throw appError("VALIDATION", problem, { field: "targetBranchGlob" });
    }
    out.targetBranchGlob = input.targetBranchGlob as string;
  }
  if (input.repoLinkId !== undefined && input.repoLinkId !== null) {
    const link =
      typeof input.repoLinkId === "string"
        ? await ctx.db
            .query("repoLinks")
            .withIndex("by_logical_id", (q) => q.eq("id", input.repoLinkId as string))
            .first()
        : null;
    if (
      link === null ||
      link.workspaceId !== access.workspaceId ||
      link.teamId !== teamId ||
      link.archivedAt !== undefined
    ) {
      throw appError("VALIDATION", "The repository is not linked to this team", {
        field: "repoLinkId",
      });
    }
    out.repoLinkId = link.id;
  }
  if (input.action !== undefined) {
    const action = input.action as { kind?: unknown; statusId?: unknown } | null;
    if (action?.kind === "no_action") {
      out.action = { kind: "no_action" };
    } else if (action?.kind === "set_status" && typeof action.statusId === "string") {
      const status = await ctx.db
        .query("statuses")
        .withIndex("by_logical_id", (q) => q.eq("id", action.statusId as string))
        .first();
      if (
        status === null ||
        status.workspaceId !== access.workspaceId ||
        status.teamId !== teamId ||
        status.archivedAt !== undefined
      ) {
        throw appError("VALIDATION", "The status is not one of this team's", { field: "action" });
      }
      out.action = { kind: "set_status", statusId: status.id };
    } else {
      throw appError("VALIDATION", "Unknown action", { field: "action" });
    }
  }
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean") {
      throw appError("VALIDATION", "enabled must be true or false", { field: "enabled" });
    }
    out.enabled = input.enabled;
  }
  if (input.allowBackward !== undefined) {
    if (typeof input.allowBackward !== "boolean") {
      throw appError("VALIDATION", "allowBackward must be true or false", {
        field: "allowBackward",
      });
    }
    out.allowBackward = input.allowBackward;
  }
  return out;
}

function validatePosition(position: unknown): number {
  if (
    typeof position !== "number" ||
    !Number.isInteger(position) ||
    position < 0 ||
    position > 1_000_000
  ) {
    throw appError("VALIDATION", "position must be a whole number from 0 to 1000000", {
      field: "position",
    });
  }
  return position;
}

/** The team's live rules in the order they are applied. */
export async function listRules(
  ctx: ReadCtx,
  access: Access,
  input: { teamId?: string },
): Promise<RuleView[]> {
  requireMemberActor(access);
  if (typeof input?.teamId !== "string") throw appError("VALIDATION", "teamId is required");
  const rows = await ctx.db
    .query("automationRules")
    .withIndex("by_ws_team", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("teamId", input.teamId!),
    )
    .collect();
  return rows
    .filter((row) => row.archivedAt === undefined)
    .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1))
    .map(viewOf);
}

/** Admin or the team's lead: adds a rule. `position` defaults to ten past the last one. */
export async function createRule(
  ctx: RuleWriteCtx,
  access: Access,
  input: RuleInput & { teamId?: string },
): Promise<{ ruleId: string }> {
  requireMemberActor(access);
  const team = await loadTeamForManager(ctx, access, input?.teamId);
  if (input.trigger === undefined || input.action === undefined) {
    throw appError("VALIDATION", "trigger and action are required");
  }
  const fields = await validateRuleFields(ctx, access, team.id, input);
  const existing = (
    await ctx.db
      .query("automationRules")
      .withIndex("by_ws_team", (q) => q.eq("workspaceId", access.workspaceId).eq("teamId", team.id))
      .collect()
  ).filter((row) => row.archivedAt === undefined);
  const position =
    input.position === undefined
      ? Math.max(0, ...existing.map((row) => row.position)) + 10
      : validatePosition(input.position);
  const created = await insertRuleRow(ctx, access, {
    teamId: team.id,
    trigger: fields.trigger!,
    action: fields.action!,
    ...(fields.repoLinkId === undefined ? {} : { repoLinkId: fields.repoLinkId }),
    ...(fields.targetBranchGlob === undefined ? {} : { targetBranchGlob: fields.targetBranchGlob }),
    ...(fields.allowBackward === true ? { allowBackward: true } : {}),
    position,
    enabled: fields.enabled ?? true,
  });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "github.rule_created",
    ...auditActorOf(access),
    target: { kind: "rule", id: created.ruleId },
    outcome: "success",
    metadata: { teamId: team.id, ruleId: created.ruleId },
  });
  return created;
}

/** Admin or the team's lead: edits a rule. `null` clears the repository or the branch filter. */
export async function updateRule(
  ctx: RuleEditCtx,
  access: Access,
  input: { ruleId?: string; patch?: RuleInput },
): Promise<null> {
  requireMemberActor(access);
  const rule = await loadRule(ctx, access, input?.ruleId);
  const patch = input.patch;
  if (patch === undefined || Object.keys(patch).length === 0) {
    throw appError("VALIDATION", "patch must change at least one field", { field: "patch" });
  }
  const fields = await validateRuleFields(ctx, access, rule.teamId, patch);
  await patchRuleAndForget(ctx, access, rule, {
    ...fields,
    ...(patch.repoLinkId === null && { repoLinkId: undefined }),
    ...(patch.targetBranchGlob === null && { targetBranchGlob: undefined }),
    ...(patch.position !== undefined && { position: validatePosition(patch.position) }),
    updatedAt: Date.now(),
  });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "github.rule_updated",
    ...auditActorOf(access),
    target: { kind: "rule", id: rule.id },
    outcome: "success",
    metadata: { teamId: rule.teamId, ruleId: rule.id },
  });
  return null;
}

/** Admin or the team's lead: retires a rule. */
export async function archiveRule(
  ctx: RuleEditCtx,
  access: Access,
  input: { ruleId?: string },
): Promise<null> {
  requireMemberActor(access);
  const rule = await loadRule(ctx, access, input?.ruleId);
  await patchRuleAndForget(ctx, access, rule, { archivedAt: Date.now(), updatedAt: Date.now() });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "github.rule_archived",
    ...auditActorOf(access),
    target: { kind: "rule", id: rule.id },
    outcome: "success",
    metadata: { teamId: rule.teamId, ruleId: rule.id },
  });
  return null;
}

/**
 * Admin or the team's lead: adds the five starting rules to a team that has none (connecting
 * GitHub does this too, unless the team ever had one). A team that already has rules is left alone: `created` is 0.
 */
export async function seedDefaultRules(
  ctx: RuleWriteCtx,
  access: Access,
  input: { teamId?: string },
): Promise<{ created: number }> {
  requireMemberActor(access);
  const team = await loadTeamForManager(ctx, access, input?.teamId);
  if (await teamHasRules(ctx.db, access.workspaceId, team.id)) return { created: 0 };
  const ruleIds = await insertDefaultRules(ctx.db, {
    workspaceId: access.workspaceId,
    teamId: team.id,
    actor: access.actor,
  });
  for (const ruleId of ruleIds) {
    await writeAuditEvent(ctx.sys.db, {
      workspaceId: access.workspaceId,
      action: "github.rule_created",
      ...auditActorOf(access),
      target: { kind: "rule", id: ruleId },
      outcome: "success",
      metadata: { teamId: team.id, ruleId },
    });
  }
  return { created: ruleIds.length };
}

/**
 * The pull requests linked to an issue, for whoever can read the issue (a child row reads with its
 * root, so the policy hides them from everyone else). Newest first.
 */
export async function listIssuePullRequests(
  ctx: ReadCtx,
  access: Access,
  input: { issueId?: string },
): Promise<PullRequestLinkView[]> {
  if (typeof input?.issueId !== "string") throw appError("VALIDATION", "issueId is required");
  const issue = await loadIssue(ctx, access, input.issueId);
  const rows = await ctx.db
    .query("pullRequestLinks")
    .withIndex("by_root", (q) => q.eq("rootId", issue.id))
    .collect();
  return rows
    .filter((row) => row.unlinkedAt === undefined)
    .sort((a, b) => b.externalUpdatedAt - a.externalUpdatedAt)
    .map((row) => ({
      id: row.id,
      number: row.number,
      title: row.title,
      url: row.url,
      repoFullName: row.repoFullName,
      state: row.state,
      reviewState: row.reviewState,
      trusted: row.trusted,
      isFork: row.isFork,
    }));
}
