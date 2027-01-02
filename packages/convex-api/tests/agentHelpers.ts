import { PEOPLE_NOTICE_VERSION } from "@rumik/domain/people";
import { newLogicalId } from "@rumik/domain/scope";
import type { GenericDatabaseWriter, Scheduler } from "convex/server";
import type { DataModel, Doc } from "../convex/_generated/dataModel";
import { buildAgentCtx, type Access, type Sys } from "../convex/lib/guard";
import { agentKeyPrefix, hashToken, newAgentKey } from "../convex/lib/tokens";
import type { TestConvex } from "./helpers";

type KeyScope = Doc<"agentKeys">["scopes"][number];

export type SeedAgentOptions = {
  workspaceId: string;
  /** The delegating member. */
  memberId: string;
  name?: string;
  status?: "active" | "archived";
  scopes?: KeyScope[];
  teamIds?: string[];
  personalScope?: boolean;
  expiresAt?: number;
  revokedAt?: number;
  /** With `people:import`, the notice the key accepted: the current one unless set. */
  peopleNoticeVersion?: string;
};

/** Inserts an agent and one key for it; `key` is the plaintext, `keyHash` what the database holds. */
export async function seedAgent(t: TestConvex, opts: SeedAgentOptions) {
  const agentId = newLogicalId();
  const keyId = newLogicalId();
  const key = newAgentKey();
  const keyHash = await hashToken(key);
  const now = Date.now();
  const storesPeople = opts.scopes?.includes("people:import") === true;
  await t.run(async (ctx) => {
    await ctx.db.insert("agents", {
      id: agentId,
      workspaceId: opts.workspaceId,
      scopeKey: `user:${opts.memberId}`,
      rev: 1,
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: "member", id: opts.memberId },
      delegatingMemberId: opts.memberId,
      name: opts.name ?? "Test agent",
      status: opts.status ?? "active",
    });
    await ctx.db.insert("agentKeys", {
      id: keyId,
      workspaceId: opts.workspaceId,
      agentId,
      keyHash,
      keyPrefix: agentKeyPrefix(key),
      scopes: opts.scopes ?? ["read", "drafts:write", "lease"],
      personalScope: opts.personalScope ?? false,
      ...(storesPeople
        ? { peopleNoticeVersion: opts.peopleNoticeVersion ?? PEOPLE_NOTICE_VERSION }
        : {}),
      createdAt: now,
      ...(opts.teamIds === undefined ? {} : { teamIds: opts.teamIds }),
      ...(opts.expiresAt === undefined ? {} : { expiresAt: opts.expiresAt }),
      ...(opts.revokedAt === undefined ? {} : { revokedAt: opts.revokedAt }),
    });
  });
  return { agentId, keyId, key, keyHash };
}

/** The guarded ctx of an agent call, plus the plain `rawDb` for assertions and seeding. */
export type AgentTestCtx = {
  access: Access;
  db: GenericDatabaseWriter<DataModel>;
  sys: Sys;
  rawDb: GenericDatabaseWriter<DataModel>;
  scheduler: Scheduler;
};

/** Runs `fn` in one mutation with the ctx `agentMutation` would hand its handler. */
export async function runAsAgent<R>(
  t: TestConvex,
  keyHash: string,
  fn: (ctx: AgentTestCtx) => Promise<R>,
  source?: "cli" | "mcp",
): Promise<R> {
  return await t.run(async (ctx) => {
    const guarded = await buildAgentCtx(ctx, keyHash, source);
    return await fn({ ...guarded, rawDb: ctx.db, scheduler: ctx.scheduler });
  });
}
