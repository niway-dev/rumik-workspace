import { PEOPLE_NOTICE_VERSION } from "@rumik/domain/people";
import { newLogicalId, scopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import { auditActorOf, writeAuditEvent } from "../lib/auditLog";
import type { AgentDirectoryEntry } from "../lib/agentDirectory";
import type { Access } from "../lib/guard";
import { requireTrialAgentKeysAllowed } from "../lib/trialQuotas";
import { agentKeyPrefix, hashToken, newAgentKey } from "../lib/tokens";
import { requireMemberActor } from "./access";

/** At most this many active agents per delegating member. */
export const MAX_ACTIVE_AGENTS = 10;
/** At most this many active (unrevoked, unexpired) keys per agent. */
export const MAX_ACTIVE_KEYS = 5;
const MAX_NAME_LENGTH = 60;
const MAX_LABEL_LENGTH = 60;
const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_EXPIRY_DAYS = 90;
const KEY_SCOPES: readonly KeyScope[] = [
  "read",
  "drafts:write",
  "publish",
  "lease",
  "workflow:write",
  "structure:write",
  "people:import",
];
const EXPIRY_DAYS: readonly number[] = [30, 90, 365];

type KeyScope = Doc<"agentKeys">["scopes"][number];
type ReadCtx = {
  db: GenericDatabaseReader<DataModel>;
  sys: { db: GenericDatabaseReader<DataModel> };
};
type WriteCtx = {
  db: GenericDatabaseWriter<DataModel>;
  sys: { db: GenericDatabaseWriter<DataModel> };
};

/** The agent when it is the caller's own, else `NOT_FOUND` (another member's id looks like a missing one). */
async function loadOwnAgent(ctx: ReadCtx, access: Access, agentId: string) {
  const agent = await ctx.db
    .query("agents")
    .withIndex("by_logical_id", (q) => q.eq("id", agentId))
    .first();
  if (
    agent === null ||
    agent.workspaceId !== access.workspaceId ||
    agent.delegatingMemberId !== access.member.id
  ) {
    throw appError("NOT_FOUND", "Agent not found");
  }
  return agent;
}

async function keysOf(ctx: ReadCtx, access: Access, agentId: string) {
  return await ctx.sys.db
    .query("agentKeys")
    .withIndex("by_ws_agent", (q) => q.eq("workspaceId", access.workspaceId).eq("agentId", agentId))
    .collect();
}

const isActiveKey = (key: Doc<"agentKeys">, now: number) =>
  key.revokedAt === undefined && (key.expiresAt === undefined || key.expiresAt > now);

/** A new agent of the caller, in their `user:` scope. Agents are not synced in 8a: no operation. */
export async function createAgent(
  ctx: WriteCtx,
  access: Access,
  input: { name: string },
): Promise<{ agentId: string }> {
  requireMemberActor(access);
  await requireTrialAgentKeysAllowed(ctx.sys.db, access.workspaceId);
  const name = input.name.trim();
  if (name.length < 1 || name.length > MAX_NAME_LENGTH) {
    throw appError("VALIDATION", `name must be 1 to ${MAX_NAME_LENGTH} characters`, {
      field: "name",
    });
  }
  const own = await ctx.db
    .query("agents")
    .withIndex("by_ws_member", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("delegatingMemberId", access.member.id),
    )
    .collect();
  if (own.filter((agent) => agent.status === "active").length >= MAX_ACTIVE_AGENTS) {
    throw appError("VALIDATION", `At most ${MAX_ACTIVE_AGENTS} active agents per member`, {
      field: "agents",
    });
  }
  const agentId = newLogicalId();
  const now = Date.now();
  const agentScope = scopeKey.user(access.member.id);
  await ctx.db.insert("agents", {
    id: agentId,
    workspaceId: access.workspaceId,
    scopeKey: agentScope,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: access.actor,
    delegatingMemberId: access.member.id,
    name,
    status: "active",
  });
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "agent.created",
    ...auditActorOf(access),
    target: { kind: "agent", id: agentId },
    outcome: "success",
    metadata: { agentId, scopeKeys: [agentScope] },
  });
  return { agentId };
}

/** The caller's agents, any status, oldest first. */
export async function listAgents(ctx: ReadCtx, access: Access) {
  requireMemberActor(access);
  const agents = await ctx.db
    .query("agents")
    .withIndex("by_ws_member", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("delegatingMemberId", access.member.id),
    )
    .collect();
  const now = Date.now();
  const views = [];
  for (const agent of agents.sort((a, b) => a.createdAt - b.createdAt)) {
    const keys = await keysOf(ctx, access, agent.id);
    views.push({
      id: agent.id,
      name: agent.name,
      status: agent.status,
      createdAt: agent.createdAt,
      activeKeyCount: keys.filter((key) => isActiveKey(key, now)).length,
    });
  }
  return views;
}

/**
 * The live agents of the workspace for any active member: name, status, delegator and the teams
 * each can act in now. A member only; nothing of the keys is part of it. Read through
 * `ctx.sys.agentDirectory`, the one narrow reader of `agents` and `agentKeys`.
 */
export async function listWorkspaceAgents(
  ctx: { sys: { agentDirectory: () => Promise<AgentDirectoryEntry[]> } },
  access: Access,
) {
  requireMemberActor(access);
  return await ctx.sys.agentDirectory();
}

/** Archives the caller's agent and revokes all its keys in the same mutation. Idempotent. */
export async function archiveAgent(
  ctx: WriteCtx,
  access: Access,
  input: { agentId: string },
): Promise<null> {
  requireMemberActor(access);
  const agent = await loadOwnAgent(ctx, access, input.agentId);
  const now = Date.now();
  let changed = false;
  if (agent.status !== "archived") {
    await ctx.db.patch(agent._id, {
      status: "archived",
      archivedAt: now,
      rev: agent.rev + 1,
      updatedAt: now,
    });
    changed = true;
  }
  let revoked = 0;
  for (const key of await keysOf(ctx, access, agent.id)) {
    if (key.revokedAt === undefined) {
      await ctx.sys.db.patch(key._id, { revokedAt: now });
      revoked += 1;
      changed = true;
    }
  }
  if (changed) {
    await writeAuditEvent(ctx.sys.db, {
      workspaceId: access.workspaceId,
      action: "agent.archived",
      ...auditActorOf(access),
      target: { kind: "agent", id: agent.id },
      outcome: "success",
      metadata: { agentId: agent.id, count: revoked },
    });
  }
  return null;
}

/**
 * Mints a key for the caller's own active agent. The plaintext `key` is in this return value only:
 * the row holds its SHA-256 and display prefix. Absent `teamIds` means every team the delegator
 * has at call time and is stored absent.
 */
export async function mintAgentKey(
  ctx: WriteCtx,
  access: Access,
  input: {
    agentId: string;
    label?: string;
    scopes: readonly string[];
    teamIds?: readonly string[];
    personalScope?: boolean;
    expiresInDays?: number | null;
    peopleNoticeVersion?: string;
  },
): Promise<{ keyId: string; key: string; keyPrefix: string; expiresAt?: number }> {
  requireMemberActor(access);
  await requireTrialAgentKeysAllowed(ctx.sys.db, access.workspaceId);
  const agent = await loadOwnAgent(ctx, access, input.agentId);
  if (agent.status !== "active") throw appError("NOT_FOUND", "Agent not found");

  const scopes = input.scopes;
  if (
    scopes.length === 0 ||
    new Set(scopes).size !== scopes.length ||
    !scopes.every((scope): scope is KeyScope => (KEY_SCOPES as readonly string[]).includes(scope))
  ) {
    throw appError("VALIDATION", "scopes must be a non-empty set of known key scopes", {
      field: "scopes",
    });
  }
  // Keep this check: docs/features/linear-importer.md, "Consent".
  const storesPeople = scopes.includes("people:import");
  if (storesPeople && input.peopleNoticeVersion !== PEOPLE_NOTICE_VERSION) {
    throw appError(
      "VALIDATION",
      "people:import needs the current consent notice to be shown and accepted; update the app",
      { field: "peopleNoticeVersion" },
    );
  }
  const teamIds = input.teamIds;
  if (
    teamIds !== undefined &&
    (teamIds.length === 0 ||
      new Set(teamIds).size !== teamIds.length ||
      !teamIds.every((id) => access.teamIds.has(id)))
  ) {
    throw appError("VALIDATION", "teamIds must be a non-empty subset of your teams", {
      field: "teamIds",
    });
  }
  const label = input.label?.trim();
  if (label !== undefined && label.length > MAX_LABEL_LENGTH) {
    throw appError("VALIDATION", `label must be at most ${MAX_LABEL_LENGTH} characters`, {
      field: "label",
    });
  }
  const days = input.expiresInDays === undefined ? DEFAULT_EXPIRY_DAYS : input.expiresInDays;
  if (days !== null && !EXPIRY_DAYS.includes(days)) {
    throw appError("VALIDATION", "expiresInDays must be 30, 90, 365 or null", {
      field: "expiresInDays",
    });
  }

  const now = Date.now();
  const active = (await keysOf(ctx, access, agent.id)).filter((key) => isActiveKey(key, now));
  if (active.length >= MAX_ACTIVE_KEYS) {
    throw appError("VALIDATION", `At most ${MAX_ACTIVE_KEYS} active keys per agent`, {
      field: "keys",
    });
  }

  const key = newAgentKey();
  const keyId = newLogicalId();
  const keyPrefix = agentKeyPrefix(key);
  const expiresAt = days === null ? undefined : now + days * DAY_MS;
  await ctx.sys.db.insert("agentKeys", {
    workspaceId: access.workspaceId,
    id: keyId,
    agentId: agent.id,
    keyHash: await hashToken(key),
    keyPrefix,
    ...(label === undefined || label === "" ? {} : { label }),
    scopes: [...scopes] as KeyScope[],
    ...(teamIds === undefined ? {} : { teamIds: [...teamIds] }),
    personalScope: input.personalScope ?? false,
    ...(storesPeople ? { peopleNoticeVersion: PEOPLE_NOTICE_VERSION } : {}),
    createdAt: now,
    ...(expiresAt === undefined ? {} : { expiresAt }),
  });
  const reachedTeamIds = teamIds === undefined ? [...access.teamIds] : [...teamIds];
  await writeAuditEvent(ctx.sys.db, {
    workspaceId: access.workspaceId,
    action: "agent.key_minted",
    ...auditActorOf(access),
    target: { kind: "agent_key", id: keyId },
    outcome: "success",
    metadata: {
      agentId: agent.id,
      keyId,
      keyScopes: [...scopes],
      personalScope: input.personalScope ?? false,
      scopeKeys: reachedTeamIds.sort().map((id) => `team:${id}`),
    },
  });
  return { keyId, key, keyPrefix, ...(expiresAt === undefined ? {} : { expiresAt }) };
}

/** The keys of the caller's own agent, oldest first. Built field by field: never `keyHash`. */
export async function listAgentKeys(ctx: ReadCtx, access: Access, input: { agentId: string }) {
  requireMemberActor(access);
  const agent = await loadOwnAgent(ctx, access, input.agentId);
  const keys = await keysOf(ctx, access, agent.id);
  return keys
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((key) => ({
      id: key.id,
      keyPrefix: key.keyPrefix,
      ...(key.label === undefined ? {} : { label: key.label }),
      scopes: key.scopes,
      ...(key.teamIds === undefined ? {} : { teamIds: key.teamIds }),
      personalScope: key.personalScope,
      createdAt: key.createdAt,
      ...(key.expiresAt === undefined ? {} : { expiresAt: key.expiresAt }),
      ...(key.revokedAt === undefined ? {} : { revokedAt: key.revokedAt }),
      ...(key.lastUsedAt === undefined ? {} : { lastUsedAt: key.lastUsedAt }),
    }));
}

/** Revokes one key of the caller's own agent. Idempotent: the first `revokedAt` stays. */
export async function revokeAgentKey(
  ctx: WriteCtx,
  access: Access,
  input: { agentId: string; keyId: string },
): Promise<null> {
  requireMemberActor(access);
  const agent = await loadOwnAgent(ctx, access, input.agentId);
  const key = (await keysOf(ctx, access, agent.id)).find((row) => row.id === input.keyId);
  if (key === undefined) throw appError("NOT_FOUND", "Key not found");
  if (key.revokedAt === undefined) {
    await ctx.sys.db.patch(key._id, { revokedAt: Date.now() });
    await writeAuditEvent(ctx.sys.db, {
      workspaceId: access.workspaceId,
      action: "agent.key_revoked",
      ...auditActorOf(access),
      target: { kind: "agent_key", id: key.id },
      outcome: "success",
      metadata: { agentId: agent.id, keyId: key.id, keyScopes: key.scopes },
    });
  }
  return null;
}
