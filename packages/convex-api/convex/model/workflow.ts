import { RULE_TRIGGERS, validateBranchGlob, type RuleTrigger } from "@rumik/domain/git";
import { newLogicalId } from "@rumik/domain/scope";
import type { WorkflowRuleDocument } from "@rumik/domain/workflow";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { auditActorOf, writeAuditEvent } from "../lib/auditLog";
import type { Access } from "../lib/guard";
import {
  insertRuleRow,
  insertStatusRow,
  patchRuleAndForget,
  patchRulePosition,
  patchStatusRow,
} from "../lib/workflowStore";
import { requireKeyScope } from "./access";
import { requireTeamByKey } from "./agentTracker";
import type { StatusCategory } from "./defaultStatuses";
import type { ReadCtx, WriteCtx } from "./shared";
import { validateName } from "./validation";

const STATUS_CATEGORIES: readonly StatusCategory[] = [
  "backlog",
  "unstarted",
  "started",
  "review",
  "completed",
  "canceled",
];

export type WorkflowStatusView = {
  name: string;
  category: StatusCategory;
};

export type WorkflowUnlinkedRule = WorkflowRuleDocument & { repoLinkId: string };

export type WorkflowShowResult = {
  statuses: WorkflowStatusView[];
  rules: WorkflowRuleDocument[];
  unlinkedRepoRules: WorkflowUnlinkedRule[];
};

export type WorkflowChange =
  | { kind: "status.create"; name: string; category: StatusCategory; position: number }
  | { kind: "status.rename"; from: string; to: string }
  | { kind: "rule.create"; rule: WorkflowRuleDocument; position: number }
  | { kind: "rule.reorder"; rule: WorkflowRuleDocument; from: number; to: number }
  | { kind: "rule.archive"; rule: WorkflowRuleDocument; position: number };

function ruleDocument(input: {
  trigger: RuleTrigger;
  action: Doc<"automationRules">["action"];
  statusName: string | undefined;
  repoName?: string;
  targetBranchGlob?: string;
  allowBackward?: boolean | undefined;
  enabled: boolean;
}): WorkflowRuleDocument {
  const moveTo = input.action.kind === "no_action" ? null : (input.statusName ?? null);
  return {
    on: input.trigger,
    moveTo,
    ...(input.repoName === undefined ? {} : { repo: input.repoName }),
    ...(input.targetBranchGlob === undefined ? {} : { branch: input.targetBranchGlob }),
    ...(input.allowBackward === true ? { allowBackward: true } : {}),
    ...(input.enabled === false ? { enabled: false } : {}),
  };
}

export async function getWorkflow(
  ctx: ReadCtx,
  access: Access,
  input: { teamKey: string },
): Promise<WorkflowShowResult> {
  requireKeyScope(access, "read");
  const team = await requireTeamByKey(ctx, access, input.teamKey);
  const statusRows = (
    await ctx.db
      .query("statuses")
      .withIndex("by_ws_team", (q) => q.eq("workspaceId", access.workspaceId).eq("teamId", team.id))
      .collect()
  )
    .filter((row) => row.archivedAt === undefined)
    .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const statusNames = new Map(statusRows.map((row) => [row.id, row.name]));
  const ruleRows = (
    await ctx.db
      .query("automationRules")
      .withIndex("by_ws_team", (q) => q.eq("workspaceId", access.workspaceId).eq("teamId", team.id))
      .collect()
  )
    .filter((row) => row.archivedAt === undefined)
    .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const repoRows = await ctx.db
    .query("repoLinks")
    .withIndex("by_ws_team", (q) => q.eq("workspaceId", access.workspaceId).eq("teamId", team.id))
    .collect();
  const activeRepos = new Map(
    repoRows.filter((row) => row.archivedAt === undefined).map((row) => [row.id, row.repoFullName]),
  );
  const allRepos = new Map(repoRows.map((row) => [row.id, row.repoFullName]));

  const rules: WorkflowRuleDocument[] = [];
  const unlinkedRepoRules: WorkflowUnlinkedRule[] = [];
  for (const rule of ruleRows) {
    const base = {
      trigger: rule.trigger,
      action: rule.action,
      statusName:
        rule.action.kind === "no_action" ? undefined : statusNames.get(rule.action.statusId),
      targetBranchGlob: rule.targetBranchGlob,
      allowBackward: rule.allowBackward,
      enabled: rule.enabled,
    };
    if (rule.repoLinkId === undefined) {
      rules.push(ruleDocument(base));
    } else if (activeRepos.has(rule.repoLinkId)) {
      rules.push(ruleDocument({ ...base, repoName: activeRepos.get(rule.repoLinkId) }));
    } else {
      unlinkedRepoRules.push({
        ...ruleDocument({ ...base, repoName: allRepos.get(rule.repoLinkId) }),
        repoLinkId: rule.repoLinkId,
      });
    }
  }
  return {
    statuses: statusRows.map((row) => ({ name: row.name, category: row.category })),
    rules,
    unlinkedRepoRules,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type ParsedStatus = {
  name: string;
  category: StatusCategory;
  renameFrom?: string;
};

function parseStatuses(raw: unknown): ParsedStatus[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    throw appError("VALIDATION", "statuses must be an array", { field: "statuses" });
  }
  const seenNames = new Set<string>();
  const seenFrom = new Set<string>();
  const out: ParsedStatus[] = [];
  raw.forEach((entry, index) => {
    const field = `statuses[${index}]`;
    if (!isRecord(entry)) {
      throw appError("VALIDATION", "Each status must be an object", { field });
    }
    if (typeof entry.name !== "string") {
      throw appError("VALIDATION", "name must be a string", { field: `${field}.name` });
    }
    const name = validateName(entry.name, `${field}.name`);
    const nameKey = name.toLowerCase();
    if (seenNames.has(nameKey)) {
      throw appError("VALIDATION", "Duplicate status name", { field: `${field}.name` });
    }
    seenNames.add(nameKey);
    if (
      typeof entry.category !== "string" ||
      !STATUS_CATEGORIES.includes(entry.category as StatusCategory)
    ) {
      throw appError("VALIDATION", "Unknown status category", { field: `${field}.category` });
    }
    let renameFrom: string | undefined;
    if (entry.renameFrom !== undefined) {
      if (typeof entry.renameFrom !== "string") {
        throw appError("VALIDATION", "renameFrom must be a string", {
          field: `${field}.renameFrom`,
        });
      }
      renameFrom = validateName(entry.renameFrom, `${field}.renameFrom`);
      const fromKey = renameFrom.toLowerCase();
      if (seenFrom.has(fromKey)) {
        throw appError("VALIDATION", "Duplicate renameFrom", {
          field: `${field}.renameFrom`,
        });
      }
      seenFrom.add(fromKey);
    }
    out.push({
      name,
      category: entry.category as StatusCategory,
      ...(renameFrom === undefined ? {} : { renameFrom }),
    });
  });
  return out;
}

type WorkingStatus = {
  id: string;
  name: string;
  category: StatusCategory;
  position: number;
};

type StatusWrite =
  | { kind: "create"; id: string; name: string; category: StatusCategory; position: number }
  | { kind: "rename"; status: Doc<"statuses">; to: string };

function planStatuses(existing: Doc<"statuses">[], doc: ParsedStatus[]) {
  const working: WorkingStatus[] = existing.map((row) => ({
    id: row.id,
    name: row.name,
    category: row.category,
    position: row.position,
  }));
  const used = new Set<string>();
  const writes: StatusWrite[] = [];
  let lastPosition: number | undefined;

  doc.forEach((entry, index) => {
    const field = `statuses[${index}]`;
    const wanted = entry.name.toLowerCase();
    const byName = working.find((row) => row.name.toLowerCase() === wanted);
    if (byName !== undefined) {
      if (used.has(byName.id)) {
        throw appError("VALIDATION", "Status is listed more than once", { field: `${field}.name` });
      }
      if (byName.category !== entry.category) {
        throw appError("VALIDATION", `Status "${byName.name}" cannot change category`, {
          field: `${field}.category`,
        });
      }
      used.add(byName.id);
      lastPosition = byName.position;
      return;
    }
    const source =
      entry.renameFrom === undefined
        ? undefined
        : working.find((row) => row.name.toLowerCase() === entry.renameFrom!.toLowerCase());
    if (source !== undefined) {
      if (used.has(source.id)) {
        throw appError("VALIDATION", "Status is listed more than once", {
          field: `${field}.renameFrom`,
        });
      }
      if (source.category !== entry.category) {
        throw appError("VALIDATION", `Status "${source.name}" cannot change category`, {
          field: `${field}.category`,
        });
      }
      used.add(source.id);
      const row = existing.find((candidate) => candidate.id === source.id);
      source.name = entry.name;
      if (row !== undefined) writes.push({ kind: "rename", status: row, to: entry.name });
      lastPosition = source.position;
      return;
    }
    const positions = working.map((row) => row.position);
    let position: number;
    if (index === 0) {
      position = positions.length === 0 ? 0 : Math.min(...positions) - 1;
    } else {
      const prev = lastPosition!;
      const greater = positions.filter((candidate) => candidate > prev);
      position = greater.length === 0 ? prev + 1 : (prev + Math.min(...greater)) / 2;
    }
    const id = newLogicalId();
    working.push({ id, name: entry.name, category: entry.category, position });
    writes.push({ kind: "create", id, ...entry, position });
    used.add(id);
    lastPosition = position;
  });

  return { writes, final: working };
}

type ParsedRule = {
  trigger: RuleTrigger;
  action: Doc<"automationRules">["action"];
  repoLinkId?: string;
  repoName?: string;
  targetBranchGlob?: string;
  allowBackward: boolean;
  enabled: boolean;
  display: WorkflowRuleDocument;
  identity: string;
};

function ruleIdentity(rule: {
  trigger: RuleTrigger;
  action: Doc<"automationRules">["action"];
  repoLinkId?: string;
  targetBranchGlob?: string;
  allowBackward?: boolean;
  enabled: boolean;
}): string {
  const action = rule.action.kind === "set_status" ? `set:${rule.action.statusId}` : "no_action";
  return JSON.stringify([
    rule.trigger,
    action,
    rule.repoLinkId ?? null,
    rule.targetBranchGlob ?? null,
    rule.allowBackward === true,
    rule.enabled,
  ]);
}

function parseRules(
  raw: unknown,
  statuses: readonly WorkingStatus[],
  repoLinks: readonly Doc<"repoLinks">[],
): ParsedRule[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw)) {
    throw appError("VALIDATION", "rules must be an array", { field: "rules" });
  }
  const activeLinks = repoLinks.filter((row) => row.archivedAt === undefined);
  const seenIdentities = new Set<string>();
  return raw.map((entry, index) => {
    const field = `rules[${index}]`;
    if (!isRecord(entry)) {
      throw appError("VALIDATION", "Each rule must be an object", { field });
    }
    const trigger = entry.on;
    if (typeof trigger !== "string" || !RULE_TRIGGERS.includes(trigger as RuleTrigger)) {
      throw appError("VALIDATION", "Unknown trigger", { field: `${field}.on` });
    }
    if (!("moveTo" in entry)) {
      throw appError("VALIDATION", "moveTo is required (use null for no action)", {
        field: `${field}.moveTo`,
      });
    }
    let action: Doc<"automationRules">["action"];
    let moveTo: string | null;
    if (entry.moveTo === null) {
      action = { kind: "no_action" };
      moveTo = null;
    } else if (typeof entry.moveTo === "string") {
      const wanted = entry.moveTo.trim().toLowerCase();
      const status = statuses.find((row) => row.name.toLowerCase() === wanted);
      if (status === undefined) {
        throw appError("VALIDATION", `Unknown status "${entry.moveTo}"`, {
          field: `${field}.moveTo`,
        });
      }
      action = { kind: "set_status", statusId: status.id };
      moveTo = status.name;
    } else {
      throw appError("VALIDATION", "moveTo must be a status name or null", {
        field: `${field}.moveTo`,
      });
    }
    let allowBackward = false;
    if (entry.allowBackward !== undefined) {
      if (typeof entry.allowBackward !== "boolean") {
        throw appError("VALIDATION", "allowBackward must be true or false", {
          field: `${field}.allowBackward`,
        });
      }
      allowBackward = entry.allowBackward;
    }
    let enabled = true;
    if (entry.enabled !== undefined) {
      if (typeof entry.enabled !== "boolean") {
        throw appError("VALIDATION", "enabled must be true or false", {
          field: `${field}.enabled`,
        });
      }
      enabled = entry.enabled;
    }
    let repoLinkId: string | undefined;
    let repoName: string | undefined;
    if (entry.repo !== undefined && entry.repo !== null) {
      if (typeof entry.repo !== "string") {
        throw appError("VALIDATION", "repo must be a string", { field: `${field}.repo` });
      }
      const wanted = entry.repo.trim().toLowerCase();
      const link = activeLinks.find((row) => row.repoFullName.toLowerCase() === wanted);
      if (link === undefined) {
        throw appError("VALIDATION", "The repository is not linked to this team", {
          field: `${field}.repo`,
        });
      }
      repoLinkId = link.id;
      repoName = link.repoFullName;
    }
    let targetBranchGlob: string | undefined;
    if (entry.branch !== undefined && entry.branch !== null) {
      if (typeof entry.branch !== "string") {
        throw appError("VALIDATION", "branch must be a string", { field: `${field}.branch` });
      }
      const problem = validateBranchGlob(entry.branch);
      if (problem !== null) {
        throw appError("VALIDATION", problem, { field: `${field}.branch` });
      }
      targetBranchGlob = entry.branch;
    }
    const identity = ruleIdentity({
      trigger: trigger as RuleTrigger,
      action,
      ...(repoLinkId === undefined ? {} : { repoLinkId }),
      ...(targetBranchGlob === undefined ? {} : { targetBranchGlob }),
      allowBackward,
      enabled,
    });
    if (seenIdentities.has(identity)) {
      throw appError("VALIDATION", "Duplicate rule", { field });
    }
    seenIdentities.add(identity);
    return {
      trigger: trigger as RuleTrigger,
      action,
      ...(repoLinkId === undefined ? {} : { repoLinkId }),
      ...(repoName === undefined ? {} : { repoName }),
      ...(targetBranchGlob === undefined ? {} : { targetBranchGlob }),
      allowBackward,
      enabled,
      display: {
        on: trigger as RuleTrigger,
        moveTo,
        ...(repoName === undefined ? {} : { repo: repoName }),
        ...(targetBranchGlob === undefined ? {} : { branch: targetBranchGlob }),
        ...(allowBackward ? { allowBackward: true } : {}),
        ...(enabled ? {} : { enabled: false }),
      },
      identity,
    };
  });
}

export async function applyWorkflow(
  ctx: WriteCtx,
  access: Access,
  input: { teamKey: string; document: unknown; dryRun?: boolean },
): Promise<{ changes: WorkflowChange[] }> {
  requireKeyScope(access, "workflow:write");
  const team = await requireTeamByKey(ctx, access, input.teamKey);
  if (!access.workflowTeamIds.has(team.id)) {
    throw appError("FORBIDDEN", "Team lead role required");
  }
  if (!isRecord(input.document)) {
    throw appError("VALIDATION", "document must be an object", { field: "document" });
  }
  const document = input.document as { statuses?: unknown; rules?: unknown };
  const parsedStatuses = parseStatuses(document.statuses);

  const existingStatuses = (
    await ctx.db
      .query("statuses")
      .withIndex("by_ws_team", (q) => q.eq("workspaceId", access.workspaceId).eq("teamId", team.id))
      .collect()
  )
    .filter((row) => row.archivedAt === undefined)
    .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const statusPlan = planStatuses(existingStatuses, parsedStatuses);

  const repoLinks = await ctx.db
    .query("repoLinks")
    .withIndex("by_ws_team", (q) => q.eq("workspaceId", access.workspaceId).eq("teamId", team.id))
    .collect();
  const parsedRules = parseRules(document.rules, statusPlan.final, repoLinks);

  const changes: WorkflowChange[] = statusPlan.writes.map((write) =>
    write.kind === "create"
      ? {
          kind: "status.create",
          name: write.name,
          category: write.category,
          position: write.position,
        }
      : { kind: "status.rename", from: write.status.name, to: write.to },
  );

  type RuleCreate = { rule: ParsedRule; position: number };
  type RuleReorder = { row: Doc<"automationRules">; position: number; rule: ParsedRule };
  const creates: RuleCreate[] = [];
  const reorders: RuleReorder[] = [];
  const archives: Doc<"automationRules">[] = [];

  if (parsedRules !== undefined) {
    const existingRules = (
      await ctx.db
        .query("automationRules")
        .withIndex("by_ws_team", (q) =>
          q.eq("workspaceId", access.workspaceId).eq("teamId", team.id),
        )
        .collect()
    )
      .filter(
        (row) =>
          row.archivedAt === undefined &&
          (row.repoLinkId === undefined ||
            repoLinks.some((link) => link.id === row.repoLinkId && link.archivedAt === undefined)),
      )
      .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const matched = new Set<string>();
    parsedRules.forEach((rule, index) => {
      const position = (index + 1) * 10;
      const found = existingRules.find(
        (row) => !matched.has(row.id) && ruleIdentity(row) === rule.identity,
      );
      if (found === undefined) {
        creates.push({ rule, position });
        changes.push({ kind: "rule.create", rule: rule.display, position });
      } else {
        matched.add(found.id);
        if (found.position !== position) {
          reorders.push({ row: found, position, rule });
          changes.push({
            kind: "rule.reorder",
            rule: rule.display,
            from: found.position,
            to: position,
          });
        }
      }
    });
    for (const row of existingRules) {
      if (matched.has(row.id)) continue;
      archives.push(row);
      const action = row.action;
      const statusName =
        action.kind === "no_action"
          ? undefined
          : statusPlan.final.find((status) => status.id === action.statusId)?.name;
      changes.push({
        kind: "rule.archive",
        rule: ruleDocument({
          trigger: row.trigger,
          action: row.action,
          statusName,
          targetBranchGlob: row.targetBranchGlob,
          allowBackward: row.allowBackward,
          enabled: row.enabled,
          repoName: repoLinks.find((link) => link.id === row.repoLinkId)?.repoFullName,
        }),
        position: row.position,
      });
    }
  }

  if (input.dryRun !== true) {
    for (const write of statusPlan.writes) {
      if (write.kind === "rename") {
        await patchStatusRow(ctx, write.status, { name: write.to }, newLogicalId());
      } else {
        await insertStatusRow(ctx, access, {
          id: write.id,
          teamId: team.id,
          name: write.name,
          category: write.category,
          position: write.position,
          operationId: newLogicalId(),
        });
      }
    }
    for (const row of archives) {
      await patchRuleAndForget(ctx, access, row, {
        archivedAt: Date.now(),
        updatedAt: Date.now(),
      });
      await writeAuditEvent(ctx.sys.db, {
        workspaceId: access.workspaceId,
        action: "github.rule_archived",
        ...auditActorOf(access),
        target: { kind: "rule", id: row.id },
        outcome: "success",
        metadata: { teamId: row.teamId, ruleId: row.id },
      });
    }
    for (const reorder of reorders) {
      await patchRulePosition(ctx, reorder.row, reorder.position);
      await writeAuditEvent(ctx.sys.db, {
        workspaceId: access.workspaceId,
        action: "github.rule_updated",
        ...auditActorOf(access),
        target: { kind: "rule", id: reorder.row.id },
        outcome: "success",
        metadata: { teamId: reorder.row.teamId, ruleId: reorder.row.id },
      });
    }
    for (const create of creates) {
      const rule = create.rule;
      const { ruleId } = await insertRuleRow(ctx, access, {
        teamId: team.id,
        trigger: rule.trigger,
        action: rule.action,
        ...(rule.repoLinkId === undefined ? {} : { repoLinkId: rule.repoLinkId }),
        ...(rule.targetBranchGlob === undefined ? {} : { targetBranchGlob: rule.targetBranchGlob }),
        ...(rule.allowBackward ? { allowBackward: true } : {}),
        enabled: rule.enabled,
        position: create.position,
      });
      await writeAuditEvent(ctx.sys.db, {
        workspaceId: access.workspaceId,
        action: "github.rule_created",
        ...auditActorOf(access),
        target: { kind: "rule", id: ruleId },
        outcome: "success",
        metadata: { teamId: team.id, ruleId },
      });
    }
  }

  return { changes };
}
