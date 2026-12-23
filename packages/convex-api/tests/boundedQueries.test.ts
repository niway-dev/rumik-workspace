import { newLogicalId, scopeKey } from "@rumik/domain/scope";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { MutationCtx } from "../convex/_generated/server";
import { buildAgentCtx } from "../convex/lib/guard";
import schema from "../convex/schema";
import { listDocsForAgent } from "../convex/model/agentDocs";
import { listTeamIssuesPage } from "../convex/model/agentIssues";
import { listActivityForAgent } from "../convex/model/agentTracker";
import { seedAgent } from "./agentHelpers";
import { modules, seedWorkspace } from "./helpers";

// Reads, writes and index names per call. Reads and writes come from
// `ctx.meta.getTransactionMetrics()` under the default Convex transaction limits. Each test logs a `[measure]` line. convex-test counts the rows an index
// range returns, not the rows a `.filter()` discards, so a scan hidden behind `.filter()` does not
// show in the read count: assert the index name for those.

afterEach(() => {
  vi.useRealTimers();
});

const newTest = () => convexTest({ schema, modules, transactionLimits: true });

/** For the tests with 1,000 rows or more, which outrun the default timeout on a 2-vCPU runner. */
const LARGE_TEST_TIMEOUT = 60_000;

type Syscall = (op: string, args: string) => string;
type Cost<T> = { result: T; reads: number; writes: number; indexes: string[] };

/**
 * The names passed to `.withIndex()` by every query `fn` runs, nested functions included. It reads
 * them from the syscall the Convex runtime sends for a query, since a wrapper around `ctx.db` cannot
 * see inside `ctx.runMutation`.
 */
async function recordIndexes<T>(fn: () => Promise<T>): Promise<{ result: T; indexes: string[] }> {
  const runtime = (globalThis as unknown as { Convex: { syscall: Syscall } }).Convex;
  const original = Object.getOwnPropertyDescriptor(runtime, "syscall")!.get!;
  const indexes: string[] = [];
  const spy = vi.spyOn(runtime, "syscall", "get").mockImplementation(() => {
    const syscall = original.call(runtime) as Syscall;
    return (op, args) => {
      if (op === "1.0/queryStream") {
        const source = JSON.parse(args).query.source as { indexName?: string };
        if (source.indexName !== undefined) indexes.push(source.indexName.split(".")[1]!);
      }
      return syscall(op, args);
    };
  });
  try {
    return { result: await fn(), indexes };
  } finally {
    spy.mockRestore();
  }
}

async function measured<T>(ctx: MutationCtx, fn: () => Promise<T>): Promise<Cost<T>> {
  const before = await ctx.meta.getTransactionMetrics();
  const { result, indexes } = await recordIndexes(fn);
  const after = await ctx.meta.getTransactionMetrics();
  return {
    result,
    indexes,
    reads: after.documentsRead.used - before.documentsRead.used,
    writes: after.documentsWritten.used - before.documentsWritten.used,
  };
}

const report = (name: string, values: Record<string, unknown>) =>
  console.log(`[measure] ${name} ${JSON.stringify(values)}`);

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  return { t, s, w: { workspaceId: s.workspaceId } };
}
type Seeded = Awaited<ReturnType<typeof setup>>;

const system = { kind: "system", id: "system" } as const;
const rootOf = (workspaceId: string, scope: string) => ({
  workspaceId,
  scopeKey: scope,
  rev: 1,
  createdAt: 1,
  updatedAt: 1,
  createdBy: system,
});

// ---- issues ---------------------------------------------------------------------------------------

async function seedIssues(
  h: Seeded,
  input: { count: number; from: number; sortKey?: string; archived?: boolean },
): Promise<string[]> {
  return await h.t.run(async (ctx) => {
    const status = (await ctx.db
      .query("statuses")
      .withIndex("by_ws_team", (q) => q.eq("workspaceId", h.s.workspaceId).eq("teamId", h.s.teamA))
      .first())!;
    const ids: string[] = [];
    for (let i = 0; i < input.count; i++) {
      const number = input.from + i;
      const id = newLogicalId();
      ids.push(id);
      await ctx.db.insert("issues", {
        ...rootOf(h.s.workspaceId, scopeKey.team(h.s.teamA)),
        id,
        number,
        teamId: h.s.teamA,
        title: `Issue ${number}`,
        statusId: status.id,
        priority: 0,
        labelIds: [],
        sortKey: input.sortKey ?? `a${String(number).padStart(6, "0")}`,
        ...(input.archived === true ? { archivedAt: 2 } : {}),
      });
    }
    return ids;
  });
}

async function agentOf(h: Seeded, memberId: string, teamIds?: string[]) {
  return await seedAgent(h.t, {
    workspaceId: h.s.workspaceId,
    memberId,
    ...(teamIds === undefined ? {} : { teamIds }),
  });
}

async function issuePages(
  h: Seeded,
  keyHash: string,
  limit: number,
  between?: (page: number) => Promise<void>,
) {
  const keys: string[] = [];
  const reads: number[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 50; page++) {
    const cost = await h.t.run(async (ctx) => {
      const guarded = await buildAgentCtx(ctx, keyHash);
      return await measured(ctx, () =>
        listTeamIssuesPage(guarded, guarded.access, {
          teamKey: "TMA",
          limit,
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );
    });
    reads.push(cost.reads);
    keys.push(...cost.result.issues.map((issue) => issue.key));
    if (cost.result.nextCursor === null) break;
    cursor = cost.result.nextCursor;
    await between?.(page);
  }
  return { keys, maxReads: Math.max(...reads), pages: reads.length };
}

describe("live team issues are read through an index that leaves archived rows out", () => {
  it("listTeamIssues does not read archived issues", async () => {
    const h = await setup();
    await seedIssues(h, { count: 10, from: 1 });
    await seedIssues(h, { count: 500, from: 100, archived: true });

    const live = await h.t
      .withIdentity(h.s.alice.identity)
      .run(async (ctx) =>
        measured(ctx, () => ctx.runQuery(api.issues.listTeamIssues, { ...h.w, teamId: h.s.teamA })),
      );
    report("listTeamIssues(10 live, 500 archived)", {
      reads: live.reads,
      returned: live.result.length,
    });
    expect(live.result).toHaveLength(10);
    expect(live.reads).toBeLessThan(30);

    const all = await h.t.withIdentity(h.s.alice.identity).query(api.issues.listTeamIssues, {
      ...h.w,
      teamId: h.s.teamA,
      includeArchived: true,
    });
    expect(all).toHaveLength(510);
  });

  it("issues.list pages a team without reading archived issues", async () => {
    const h = await setup();
    await seedIssues(h, { count: 600, from: 100, archived: true });
    await seedIssues(h, { count: 10, from: 1000 });
    const agent = await agentOf(h, h.s.alice.memberId);

    const walk = await issuePages(h, agent.keyHash, 50);
    report("issues.list(10 live, 600 archived)", { ...walk, keys: walk.keys.length });
    expect(walk.keys).toHaveLength(10);
    expect(walk.pages).toBe(1);
    expect(walk.maxReads).toBeLessThan(30);
  });

  it.each([50, 100])(
    "issues.list returns all 120 issues that share one sort key (limit %i)",
    async (limit) => {
      const h = await setup();
      await seedIssues(h, { count: 120, from: 1, sortKey: "a0" });
      const agent = await agentOf(h, h.s.alice.memberId);

      const walk = await issuePages(h, agent.keyHash, limit);
      report(`issues.list(120 tied, limit ${limit})`, {
        returned: walk.keys.length,
        unique: new Set(walk.keys).size,
      });
      expect(walk.keys).toHaveLength(120);
      expect(new Set(walk.keys).size).toBe(120);
    },
  );

  it("resumes after the cursor's issue was archived, without a repeat or a gap", async () => {
    const h = await setup();
    const ids = await seedIssues(h, { count: 130, from: 1, sortKey: "a0" });
    await seedIssues(h, { count: 5, from: 500 });
    const agent = await agentOf(h, h.s.alice.memberId);
    const sorted = [...ids].sort();

    const walk = await issuePages(h, agent.keyHash, 40, async (page) => {
      if (page !== 0) return;
      await h.t.run(async (ctx) => {
        const row = (await ctx.db
          .query("issues")
          .withIndex("by_logical_id", (q) => q.eq("id", sorted[39]!))
          .first())!;
        await ctx.db.patch(row._id, { archivedAt: 3 });
      });
    });
    expect(walk.keys).toHaveLength(135);
    expect(new Set(walk.keys).size).toBe(135);
  });
});

// ---- docs -----------------------------------------------------------------------------------------

async function insertDocs(
  ctx: MutationCtx,
  workspaceId: string,
  input: {
    scope: string;
    from: number;
    count: number;
    ownerMemberId: string;
    archived?: boolean;
    folderId?: string;
    createdBy?: { kind: "member" | "agent"; id: string };
  },
): Promise<{ id: string; number: number }[]> {
  const rows: { id: string; number: number }[] = [];
  for (let i = 0; i < input.count; i++) {
    const number = input.from + i;
    const id = newLogicalId();
    rows.push({ id, number });
    await ctx.db.insert("docs", {
      ...rootOf(workspaceId, input.scope),
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
      id,
      number,
      title: `Doc ${number}`,
      slug: `doc-${number}`,
      status: "draft",
      ownerMemberId: input.ownerMemberId,
      tags: [],
      otEpoch: 0,
      ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
      ...(input.archived === true ? { archivedAt: 2 } : {}),
    });
  }
  return rows;
}

async function insertGrants(
  ctx: MutationCtx,
  h: Seeded,
  docs: { id: string; number: number }[],
  input: { sourceTeamId: string; granteeTeamId: string; revoked?: boolean },
) {
  for (const doc of docs) {
    await ctx.db.insert("docGrants", {
      ...rootOf(h.s.workspaceId, scopeKey.team(input.granteeTeamId)),
      id: newLogicalId(),
      docId: doc.id,
      sourceTeamId: input.sourceTeamId,
      sourceScopeKey: scopeKey.team(input.sourceTeamId),
      granteeTeamId: input.granteeTeamId,
      role: "view",
      grantedByMemberId: h.s.olivia.memberId,
      docNumber: doc.number,
      docTitle: `Doc ${doc.number}`,
      docSlug: `doc-${doc.number}`,
      docStatus: "draft",
      ...(input.revoked === true ? { archivedAt: 2 } : {}),
    });
  }
}

async function docPages(
  h: Seeded,
  keyHash: string,
  input: { limit?: number; scopeKey?: string; teamKey?: string } = {},
) {
  const numbers: number[] = [];
  let maxReads = 0;
  let pages = 0;
  let cursor: string | undefined;
  do {
    const cost = await h.t.run(async (ctx) => {
      const guarded = await buildAgentCtx(ctx, keyHash);
      return await measured(ctx, () =>
        listDocsForAgent(guarded, guarded.access, {
          limit: 100,
          ...input,
          ...(cursor === undefined ? {} : { cursor }),
        }),
      );
    });
    maxReads = Math.max(maxReads, cost.reads);
    pages++;
    numbers.push(...cost.result.docs.map((doc) => doc.number));
    cursor = cost.result.nextCursor ?? undefined;
  } while (cursor !== undefined && pages < 50);
  return { numbers, maxReads, pages };
}

const range = (from: number, count: number) => Array.from({ length: count }, (_, i) => from + i);

/** A third team, `TMC`, that neither Alice nor Bob belongs to. */
async function createTeamC(h: Seeded): Promise<string> {
  await h.t.withIdentity(h.s.olivia.identity).mutation(api.teams.createTeam, {
    ...h.w,
    name: "Team C",
    key: "TMC",
  });
  return await h.t.run(
    async (ctx) =>
      (await ctx.db
        .query("teams")
        .withIndex("by_ws_key", (q) => q.eq("workspaceId", h.s.workspaceId).eq("key", "TMC"))
        .first())!.id,
  );
}

describe("docs.list reads one bounded window per source", () => {
  it(
    "returns every live doc past the 1,000th and reads no archived doc",
    async () => {
      const h = await setup();
      await h.t.run(async (ctx) => {
        const owner = h.s.olivia.memberId;
        const base = { scope: "ws", ownerMemberId: owner };
        await insertDocs(ctx, h.s.workspaceId, { ...base, from: 1, count: 500, archived: true });
        await insertDocs(ctx, h.s.workspaceId, { ...base, from: 501, count: 1050 });
      });
      const agent = await agentOf(h, h.s.alice.memberId);

      const walk = await docPages(h, agent.keyHash);
      report("docs.list(ws: 1050 live, 500 archived, limit 100)", {
        returned: walk.numbers.length,
        maxReadsPerPage: walk.maxReads,
        pages: walk.pages,
      });
      expect(walk.numbers).toEqual(range(501, 1050));
      expect(walk.maxReads).toBeLessThan(130);
    },
    LARGE_TEST_TIMEOUT,
  );

  it(
    "returns every granted doc past the 1,000th grant, skipping revoked grants",
    async () => {
      const h = await setup();
      await h.t.run(async (ctx) => {
        const base = { scope: scopeKey.team(h.s.teamA), ownerMemberId: h.s.olivia.memberId };
        const grant = { sourceTeamId: h.s.teamA, granteeTeamId: h.s.teamB };
        const revoked = await insertDocs(ctx, h.s.workspaceId, { ...base, from: 1, count: 300 });
        await insertGrants(ctx, h, revoked, { ...grant, revoked: true });
        const active = await insertDocs(ctx, h.s.workspaceId, { ...base, from: 301, count: 1050 });
        await insertGrants(ctx, h, active, grant);
      });
      // Bob is in A and B; the key is cut to B, so team A's docs are reachable through grants only.
      const agent = await agentOf(h, h.s.bob.memberId, [h.s.teamB]);

      const walk = await docPages(h, agent.keyHash);
      report("docs.list(grants: 1050 active, 300 revoked, limit 100)", {
        returned: walk.numbers.length,
        maxReadsPerPage: walk.maxReads,
        pages: walk.pages,
      });
      expect(walk.numbers).toEqual(range(301, 1050));
      expect(walk.maxReads).toBeLessThan(500);
    },
    LARGE_TEST_TIMEOUT,
  );

  it("merges direct and granted docs once each, and filters by scope and team", async () => {
    const h = await setup();
    const teamC = await createTeamC(h);
    await h.t.run(async (ctx) => {
      const owner = h.s.olivia.memberId;
      const insert = (scope: string, from: number, count: number) =>
        insertDocs(ctx, h.s.workspaceId, { scope, from, count, ownerMemberId: owner });
      await insert("ws", 1, 3);
      // Team A's own docs, also granted to B: the key reads them both ways.
      const ofA = await insert(scopeKey.team(h.s.teamA), 4, 3);
      await insertGrants(ctx, h, ofA, { sourceTeamId: h.s.teamA, granteeTeamId: h.s.teamB });
      // Team C's docs, granted to both of the key's teams, between two runs of team A's numbers.
      const ofC = await insert(scopeKey.team(teamC), 7, 4);
      await insertGrants(ctx, h, ofC, { sourceTeamId: teamC, granteeTeamId: h.s.teamA });
      await insertGrants(ctx, h, ofC, { sourceTeamId: teamC, granteeTeamId: h.s.teamB });
      await insert(scopeKey.team(h.s.teamA), 11, 3);
    });
    const agent = await agentOf(h, h.s.bob.memberId);

    for (const limit of [1, 2, 3, 100]) {
      expect((await docPages(h, agent.keyHash, { limit })).numbers).toEqual(range(1, 13));
    }
    const fromC = await docPages(h, agent.keyHash, { limit: 3, scopeKey: scopeKey.team(teamC) });
    expect(fromC.numbers).toEqual(range(7, 4));
    const fromA = await docPages(h, agent.keyHash, { limit: 3, teamKey: "TMA" });
    expect(fromA.numbers).toEqual([...range(4, 3), ...range(11, 3)]);
    const fromWs = await docPages(h, agent.keyHash, { scopeKey: "ws" });
    expect(fromWs.numbers).toEqual(range(1, 3));
  });

  it("a team the key reads directly is listed without reading a single grant", async () => {
    const h = await setup();
    const teamC = await createTeamC(h);
    await h.t.run(async (ctx) => {
      const owner = h.s.olivia.memberId;
      const ofC = await insertDocs(ctx, h.s.workspaceId, {
        scope: scopeKey.team(teamC),
        from: 1,
        count: 300,
        ownerMemberId: owner,
      });
      await insertGrants(ctx, h, ofC, { sourceTeamId: teamC, granteeTeamId: h.s.teamB });
      await insertDocs(ctx, h.s.workspaceId, {
        scope: scopeKey.team(h.s.teamA),
        from: 301,
        count: 3,
        ownerMemberId: owner,
      });
    });
    const agent = await agentOf(h, h.s.bob.memberId);

    const walk = await docPages(h, agent.keyHash, { teamKey: "TMA" });
    report("docs.list(teamKey read directly, 300 unrelated grants)", {
      maxReadsPerPage: walk.maxReads,
    });
    expect(walk.numbers).toEqual(range(301, 3));
    expect(walk.maxReads).toBeLessThan(20);
  });

  it("a scope reached through grants reads only that source's grants", async () => {
    const h = await setup();
    const teamC = await createTeamC(h);
    await h.t.run(async (ctx) => {
      const owner = h.s.olivia.memberId;
      const ofA = await insertDocs(ctx, h.s.workspaceId, {
        scope: scopeKey.team(h.s.teamA),
        from: 1,
        count: 300,
        ownerMemberId: owner,
      });
      await insertGrants(ctx, h, ofA, { sourceTeamId: h.s.teamA, granteeTeamId: h.s.teamB });
      const ofC = await insertDocs(ctx, h.s.workspaceId, {
        scope: scopeKey.team(teamC),
        from: 301,
        count: 3,
        ownerMemberId: owner,
      });
      await insertGrants(ctx, h, ofC, { sourceTeamId: teamC, granteeTeamId: h.s.teamB });
    });
    const agent = await agentOf(h, h.s.bob.memberId, [h.s.teamB]);

    const walk = await docPages(h, agent.keyHash, { limit: 2, scopeKey: scopeKey.team(teamC) });
    report("docs.list(granted source, 300 grants from another team)", {
      maxReadsPerPage: walk.maxReads,
    });
    expect(walk.numbers).toEqual(range(301, 3));
    expect(walk.pages).toBe(2);
    expect(walk.maxReads).toBeLessThan(30);
  });

  it("archiving a granted doc revokes its grant, so no page ever scans it", async () => {
    const h = await setup();
    const docs = await h.t.run(async (ctx) => {
      const rows = await insertDocs(ctx, h.s.workspaceId, {
        scope: scopeKey.team(h.s.teamA),
        from: 1,
        count: 43,
        ownerMemberId: h.s.alice.memberId,
      });
      await insertGrants(ctx, h, rows, { sourceTeamId: h.s.teamA, granteeTeamId: h.s.teamB });
      return rows;
    });
    const alice = h.t.withIdentity(h.s.alice.identity);
    for (const doc of docs.slice(0, 40)) {
      await alice.mutation(api.docs.archiveDoc, {
        ...h.w,
        operationId: newLogicalId(),
        docId: doc.id,
      });
    }
    const agent = await agentOf(h, h.s.bob.memberId, [h.s.teamB]);

    const walk = await docPages(h, agent.keyHash);
    report("docs.list(40 archived granted docs, 3 live)", { maxReadsPerPage: walk.maxReads });
    expect(walk.numbers).toEqual(range(41, 3));
    expect(walk.maxReads).toBeLessThan(30);
  });

  async function seedDrafts(h: Seeded, agentId: string) {
    await h.t.run(async (ctx) => {
      const base = {
        scope: scopeKey.user(h.s.alice.memberId),
        ownerMemberId: h.s.alice.memberId,
      };
      const by = (kind: "member" | "agent", id: string, from: number, count: number) =>
        insertDocs(ctx, h.s.workspaceId, { ...base, from, count, createdBy: { kind, id } });
      await by("member", h.s.alice.memberId, 1, 600);
      await by("agent", newLogicalId(), 601, 50);
      await by("agent", agentId, 651, 3);
      await insertDocs(ctx, h.s.workspaceId, {
        ...base,
        from: 654,
        count: 2,
        archived: true,
        createdBy: { kind: "agent", id: agentId },
      });
    });
  }

  it("a key without personalScope reads only the drafts its agent created", async () => {
    const h = await setup();
    const agent = await agentOf(h, h.s.alice.memberId);
    await seedDrafts(h, agent.agentId);

    const walk = await docPages(h, agent.keyHash, { limit: 2 });
    report("docs.list(3 own drafts, 650 hidden ones)", { maxReadsPerPage: walk.maxReads });
    expect(walk.numbers).toEqual(range(651, 3));
    expect(walk.pages).toBe(2);
    expect(walk.maxReads).toBeLessThan(20);
  });

  it("a key with personalScope still lists every live draft of the delegator", async () => {
    const h = await setup();
    const agent = await seedAgent(h.t, {
      workspaceId: h.s.workspaceId,
      memberId: h.s.alice.memberId,
      personalScope: true,
    });
    await seedDrafts(h, agent.agentId);

    const walk = await docPages(h, agent.keyHash);
    expect(walk.numbers).toEqual(range(1, 653));
    expect(walk.maxReads).toBeLessThan(120);
  });
});

describe("listDocs excludes archived docs in the index", () => {
  it.each(["scope", "folder"] as const)(
    "returns the live docs behind 1,000 archived ones (%s)",
    async (mode) => {
      const h = await setup();
      const folderId = newLogicalId();
      await h.t.run(async (ctx) => {
        const base = {
          scope: "ws",
          ownerMemberId: h.s.olivia.memberId,
          ...(mode === "folder" ? { folderId } : {}),
        };
        await insertDocs(ctx, h.s.workspaceId, { ...base, from: 1, count: 1000, archived: true });
        await insertDocs(ctx, h.s.workspaceId, { ...base, from: 1001, count: 5 });
      });
      const cost = await h.t.withIdentity(h.s.olivia.identity).run(async (ctx) =>
        measured(ctx, () =>
          ctx.runQuery(api.docs.listDocs, {
            ...h.w,
            scopeKey: "ws",
            ...(mode === "folder" ? { folderId } : {}),
          }),
        ),
      );
      report(`listDocs(${mode}: 5 live, 1000 archived)`, {
        reads: cost.reads,
        returned: cost.result.length,
      });
      expect(cost.result.map((doc) => doc.number)).toEqual(range(1001, 5));
      expect(cost.reads).toBeLessThan(30);
    },
    LARGE_TEST_TIMEOUT,
  );
});

// ---- issue activity -------------------------------------------------------------------------------

/** `db` with every row its queries hand back recorded in `seen`. */
function countingDb<Db extends { query: (...args: any[]) => any }>(db: Db, seen: any[]): Db {
  const wrap = (query: any): any => ({
    withIndex: (...args: unknown[]) => wrap(query.withIndex(...args)),
    order: (...args: unknown[]) => wrap(query.order(...args)),
    collect: async () => {
      const rows = await query.collect();
      seen.push(...rows);
      return rows;
    },
    take: async (n: number) => {
      const rows = await query.take(n);
      seen.push(...rows);
      return rows;
    },
    first: async () => {
      const row = await query.first();
      if (row !== null) seen.push(row);
      return row;
    },
  });
  return { ...db, query: (table: string) => wrap(db.query(table)) };
}

async function seedActivity() {
  const h = await setup();
  const issue = await h.t.withIdentity(h.s.olivia.identity).mutation(api.issues.createIssue, {
    ...h.w,
    operationId: newLogicalId(),
    issueId: newLogicalId(),
    teamId: h.s.teamA,
    title: "Busy issue",
  });
  await h.t.run(async (ctx) => {
    let seq = 1000;
    const op = async (kind: string, rootRev: number, patch: unknown = {}) => {
      await ctx.db.insert("operations", {
        workspaceId: h.s.workspaceId,
        operationId: newLogicalId(),
        scopeKey: scopeKey.team(h.s.teamA),
        seq: seq++,
        kind,
        rootKind: "issue",
        rootId: issue.issueId,
        rootRev,
        entityKind: "issue",
        entityId: issue.issueId,
        patch,
        actor: { kind: "member", id: h.s.olivia.memberId },
        source: "app",
        createdAt: rootRev,
      });
    };
    for (let rev = 2; rev <= 26; rev++) await op("update", rev, { title: `v${rev}` });
    for (let i = 0; i < 500; i++) await op("pointer", 26);
    // A move between teams: the `exit` and the `enter` are one history entry.
    await op("exit", 27);
    await op("enter", 27, { move: { teamId: h.s.teamA } });
  });
  const agent = await agentOf(h, h.s.alice.memberId);
  const activity = async (input: { sinceRev?: number; limit?: number }) =>
    await h.t.run(async (ctx) => {
      const guarded = await buildAgentCtx(ctx, agent.keyHash);
      const seen: any[] = [];
      const counted = {
        ...guarded,
        sys: { ...guarded.sys, db: countingDb(guarded.sys.db, seen) },
      };
      const cost = await measured(ctx, () =>
        listActivityForAgent(counted, guarded.access, { key: issue.key, ...input }),
      );
      return { ...cost, kinds: seen.filter((row) => "rootKind" in row).map((row) => row.kind) };
    });
  return { h, issue, activity };
}

describe("issue activity reads only the four history kinds", () => {
  it("returns the history without reading a single pointer or exit operation", async () => {
    const { activity } = await seedActivity();
    const cost = await activity({});
    report("issues.activity(25 updates, 500 pointers)", {
      reads: cost.reads,
      operationsRead: cost.kinds.length,
      pointerOpsRead: cost.kinds.filter((kind) => kind === "pointer").length,
      returned: cost.result.activity.length,
    });
    expect(cost.result.truncated).toBe(false);
    expect(cost.result.activity.map((entry) => [entry.kind, entry.rev])).toEqual([
      ["move", 27],
      ...range(2, 25)
        .reverse()
        .map((rev) => ["update", rev]),
      ["create", 1],
    ]);
    expect(cost.result.activity[0]!.patch).toEqual({ teamId: expect.any(String) });
    expect(cost.kinds.filter((kind) => kind === "pointer" || kind === "exit")).toEqual([]);
    expect(cost.kinds).toHaveLength(27);
  });

  it("orders entries that tie on revision and time newest first, so a limit keeps a prefix", async () => {
    const { h, issue, activity } = await seedActivity();
    await h.t.run(async (ctx) => {
      for (let n = 1; n <= 5; n++) {
        await ctx.db.insert("operations", {
          workspaceId: h.s.workspaceId,
          operationId: newLogicalId(),
          scopeKey: scopeKey.team(h.s.teamA),
          seq: 2000 + n,
          kind: "update",
          rootKind: "issue",
          rootId: issue.issueId,
          rootRev: 30,
          entityKind: "issue",
          entityId: issue.issueId,
          patch: { title: `t${n}` },
          actor: { kind: "member", id: h.s.olivia.memberId },
          source: "app",
          createdAt: 30,
        });
      }
    });
    const titles = async (input: { limit?: number }) =>
      (await activity(input)).result.activity.map((entry) => (entry.patch as any).title);

    expect((await titles({})).slice(0, 5)).toEqual(["t5", "t4", "t3", "t2", "t1"]);
    expect(await titles({ limit: 2 })).toEqual(["t5", "t4"]);
  });

  it("keeps sinceRev, limit and truncated", async () => {
    const { activity } = await seedActivity();
    const since = await activity({ sinceRev: 24 });
    expect(since.result.activity.map((entry) => entry.rev)).toEqual([27, 26, 25]);
    expect(since.result.truncated).toBe(false);

    const limited = await activity({ limit: 3 });
    expect(limited.result.activity.map((entry) => entry.rev)).toEqual([27, 26, 25]);
    expect(limited.result.truncated).toBe(true);
    // `limit + 1` per kind at most.
    expect(limited.kinds.length).toBeLessThanOrEqual(4 * 4);

    const exact = await activity({ sinceRev: 24, limit: 3 });
    expect(exact.result.truncated).toBe(false);
    expect((await activity({ sinceRev: 0 })).result.activity).toHaveLength(27);
  });
});

// ---- rule evaluation state ------------------------------------------------------------------------

async function seedRules() {
  const h = await setup();
  const olivia = h.t.withIdentity(h.s.olivia.identity);
  await olivia.mutation(api.github.seedDefaultRules, { ...h.w, teamId: h.s.teamA });
  const rules = await olivia.query(api.github.listRules, { ...h.w, teamId: h.s.teamA });
  const anyOpen = rules.find((rule) => rule.trigger === "any_open")!;
  const other = rules.find((rule) => rule.id !== anyOpen.id)!;
  const insertState = async (ruleId: string, count: number, ruleVersion?: number) =>
    await h.t.run(async (ctx) => {
      for (let i = 0; i < count; i++) {
        await ctx.db.insert("ruleEvaluationState", {
          workspaceId: h.s.workspaceId,
          issueId: newLogicalId(),
          ruleId,
          evaluatedAt: 1,
          ...(ruleVersion === undefined ? {} : { ruleVersion }),
        });
      }
    });
  const stateOf = async (ruleId: string) =>
    await h.t.run((ctx) =>
      ctx.db
        .query("ruleEvaluationState")
        .withIndex("by_ws_rule", (q) => q.eq("workspaceId", h.s.workspaceId).eq("ruleId", ruleId))
        .collect(),
    );
  return { h, olivia, anyOpen, other, insertState, stateOf };
}

describe("editing a rule versions its state instead of deleting it inline", () => {
  it("updateRule writes O(1) rows and the scheduled prune removes only stale state", async () => {
    vi.useFakeTimers();
    const { h, anyOpen, other, insertState, stateOf } = await seedRules();
    await insertState(anyOpen.id, 500);
    await insertState(other.id, 5);

    const cost = await h.t.withIdentity(h.s.olivia.identity).run(async (ctx) =>
      measured(ctx, () =>
        ctx.runMutation(api.github.updateRule, {
          ...h.w,
          ruleId: anyOpen.id,
          patch: { position: 25 },
        }),
      ),
    );
    report("updateRule(500 state rows)", { reads: cost.reads, writes: cost.writes });
    expect(cost.writes).toBeLessThanOrEqual(2);
    expect(await stateOf(anyOpen.id)).toHaveLength(500);

    // Rows already written under the new definition, behind the stale ones, survive the prune.
    await insertState(anyOpen.id, 7, 1);
    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = await stateOf(anyOpen.id);
    expect(left).toHaveLength(7);
    expect(left.every((row) => row.ruleVersion === 1)).toBe(true);
    expect(await stateOf(other.id)).toHaveLength(5);
  });

  it("the prune drains in batches", async () => {
    vi.useFakeTimers();
    const { h, anyOpen, insertState, stateOf } = await seedRules();
    await insertState(anyOpen.id, 450);
    await h.t.run(async (ctx) => {
      const rule = (await ctx.db
        .query("automationRules")
        .withIndex("by_logical_id", (q) => q.eq("id", anyOpen.id))
        .first())!;
      await ctx.db.patch(rule._id, { stateVersion: 1 });
    });
    const first = await h.t.run(async (ctx) =>
      measured(ctx, () =>
        ctx.runMutation(internal.githubInternal.pruneStaleRuleState, {
          workspaceId: h.s.workspaceId,
          ruleId: anyOpen.id,
          cursor: null,
        }),
      ),
    );
    report("pruneStaleRuleState(first batch of 450)", {
      reads: first.reads,
      writes: first.writes,
    });
    expect(await stateOf(anyOpen.id)).toHaveLength(250);
    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await stateOf(anyOpen.id)).toEqual([]);
  });

  it("archiveRule drains all of the rule's state, whatever its version", async () => {
    vi.useFakeTimers();
    const { h, olivia, anyOpen, insertState, stateOf } = await seedRules();
    await insertState(anyOpen.id, 250);
    await insertState(anyOpen.id, 3, 9);
    await olivia.mutation(api.github.archiveRule, { ...h.w, ruleId: anyOpen.id });
    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await stateOf(anyOpen.id)).toEqual([]);
  });

  it("a stale row is ignored at once, reused, and survives the prune", async () => {
    vi.useFakeTimers();
    const { h, olivia, anyOpen, stateOf } = await seedRules();
    const installationLogicalId = newLogicalId();
    await h.t.run(async (ctx) => {
      await ctx.db.insert("githubInstallations", {
        id: installationLogicalId,
        workspaceId: h.s.workspaceId,
        provider: "github",
        installationId: "1001",
        accountLogin: "acme",
        accountType: "Organization",
        status: "active",
        installedByMemberId: h.s.olivia.memberId,
        createdAt: 1,
        updatedAt: 1,
      });
      await ctx.db.insert("repoLinks", {
        id: newLogicalId(),
        workspaceId: h.s.workspaceId,
        teamId: h.s.teamA,
        installationLogicalId,
        provider: "github",
        repoExternalId: "42",
        repoFullName: "acme/app",
        defaultBranch: "main",
        createdBy: system,
        createdAt: 1,
        updatedAt: 1,
      });
    });
    const issue = await olivia.mutation(api.issues.createIssue, {
      ...h.w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId: h.s.teamA,
      title: "An issue",
    });
    let fetchStartedAt = 0;
    const snapshot = () =>
      h.t.mutation(internal.githubInternal.applyPullRequestSnapshot, {
        workspaceId: h.s.workspaceId,
        installationLogicalId,
        repoExternalId: "42",
        repoFullName: "acme/app",
        pr: {
          externalId: "9007",
          number: 7,
          url: "https://github.com/acme/app/pull/7",
          title: `${issue.key} work`,
          body: "",
          headRef: "feature/work",
          baseRef: "main",
          state: "open",
          headRepoId: "42",
          baseRepoId: "42",
          authorExternalId: "501",
          authorLogin: "alice-gh",
          externalUpdatedAt: 1,
        },
        reviewState: "none",
        fetchStartedAt: ++fetchStartedAt,
      });
    const issueRow = () =>
      h.t.run(
        async (ctx) =>
          (await ctx.db
            .query("issues")
            .withIndex("by_logical_id", (q) => q.eq("id", issue.issueId))
            .first())!,
      );
    const todo = (await issueRow()).statusId;

    expect((await snapshot()).moved).toBe(1);
    const [before] = await stateOf(anyOpen.id);
    await olivia.mutation(api.issues.updateIssue, {
      ...h.w,
      operationId: newLogicalId(),
      issueId: issue.issueId,
      patch: { statusId: todo },
    });
    // Same facts, same rule: the manual move sticks.
    expect((await snapshot()).moved).toBe(0);

    await olivia.mutation(api.github.updateRule, {
      ...h.w,
      ruleId: anyOpen.id,
      patch: { position: 25 },
    });
    // The prune has not run yet; the old row already counts as never evaluated.
    expect((await snapshot()).moved).toBe(1);
    const after = await stateOf(anyOpen.id);
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({
      _id: before!._id,
      lastTargetStatusId: before!.lastTargetStatusId,
      ruleVersion: 1,
    });

    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await stateOf(anyOpen.id)).toHaveLength(1);
  });
});

// ---- secondary reads ------------------------------------------------------------------------------

describe("secondary lists read only the rows they return", () => {
  it("markAllRead without ids marks only the live unread notifications", async () => {
    const h = await setup();
    const memberId = h.s.alice.memberId;
    await h.t.run(async (ctx) => {
      const insert = async (count: number, extra: { readAt?: number; archivedAt?: number }) => {
        for (let i = 0; i < count; i++) {
          await ctx.db.insert("notifications", {
            ...rootOf(h.s.workspaceId, scopeKey.user(memberId)),
            id: newLogicalId(),
            recipientMemberId: memberId,
            kind: "assigned",
            bucket: "waiting",
            issueId: newLogicalId(),
            teamId: h.s.teamA,
            issueTitle: "T",
            ...extra,
          });
        }
      };
      await insert(40, { readAt: 2 });
      await insert(40, { archivedAt: 2 });
      await insert(3, {});
    });
    const cost = await h.t.withIdentity(h.s.alice.identity).run(async (ctx) =>
      measured(ctx, () =>
        ctx.runMutation(api.notifications.markAllRead, {
          ...h.w,
          operationId: newLogicalId(),
        }),
      ),
    );
    report("markAllRead(3 unread, 80 read or archived)", {
      reads: cost.reads,
      writes: cost.writes,
    });
    expect(cost.result).toEqual({ updated: 3, hasMore: false });
    expect(cost.indexes).toContain("by_ws_scope_read_archived");
    // Per notification: the row, its operation and the scope's sequence.
    expect(cost.writes).toBe(9);
    expect(cost.reads).toBeLessThan(20);
  });

  async function seedNotes(h: Seeded, notes: { id: string; updatedAt: number; archived?: true }[]) {
    await h.t.run(async (ctx) => {
      for (const note of notes) {
        await ctx.db.insert("notes", {
          ...rootOf(h.s.workspaceId, scopeKey.user(h.s.alice.memberId)),
          id: note.id,
          updatedAt: note.updatedAt,
          title: "",
          mode: "quick",
          tags: [],
          ...(note.archived === true ? { archivedAt: 2 } : {}),
        });
      }
    });
  }

  it("listNotes does not read archived notes", async () => {
    const h = await setup();
    await seedNotes(h, [
      ...range(1, 600).map((i) => ({ id: newLogicalId(), updatedAt: i, archived: true as const })),
      ...range(601, 3).map((i) => ({ id: newLogicalId(), updatedAt: i })),
    ]);
    const cost = await h.t
      .withIdentity(h.s.alice.identity)
      .run(async (ctx) => measured(ctx, () => ctx.runQuery(api.notes.listNotes, h.w)));
    report("listNotes(3 live, 600 archived)", {
      reads: cost.reads,
      returned: cost.result.length,
    });
    expect(cost.result.map((note) => note.updatedAt)).toEqual([603, 602, 601]);
    expect(cost.reads).toBeLessThan(20);
  });

  it(
    "listNotes reads 500 rows however many notes tie at the 500th place",
    async () => {
      const h = await setup();
      const tied = range(100, 600).map((n) => `tie-${n}`);
      await seedNotes(h, [
        ...range(1, 498).map((i) => ({ id: newLogicalId(), updatedAt: 100 + i })),
        // Highest id first, so creation order and id order disagree.
        ...[...tied].reverse().map((id) => ({ id, updatedAt: 50 })),
        { id: "older", updatedAt: 1 },
      ]);
      const cost = await h.t
        .withIdentity(h.s.alice.identity)
        .run(async (ctx) => measured(ctx, () => ctx.runQuery(api.notes.listNotes, h.w)));
      report("listNotes(498 newer, 600 tied)", {
        reads: cost.reads,
        returned: cost.result.length,
      });
      expect(cost.result).toHaveLength(500);
      expect(cost.result.slice(498).map((note) => note.id)).toEqual(["tie-699", "tie-698"]);
      expect(cost.reads).toBeLessThan(510);
    },
    LARGE_TEST_TIMEOUT,
  );

  it("listInvitations reads only pending invitations and each team once", async () => {
    const h = await setup();
    await h.t.run(async (ctx) => {
      const insert = async (
        n: number,
        extra: { acceptedAt?: number; revokedAt?: number; expiresAt?: number },
      ) => {
        await ctx.db.insert("invitations", {
          id: newLogicalId(),
          workspaceId: h.s.workspaceId,
          email: `p${n}@example.com`,
          role: "member",
          teamIds: [h.s.teamA, h.s.teamB],
          tokenHash: `hash-${n}`,
          invitedBy: h.s.olivia.memberId,
          expiresAt: Date.now() + 100_000,
          createdAt: n,
          ...extra,
        });
      };
      for (let n = 1; n <= 150; n++) await insert(n, { acceptedAt: 2 });
      for (let n = 151; n <= 300; n++) await insert(n, { revokedAt: 2 });
      await insert(301, {});
      await insert(302, { expiresAt: 1 });
      for (let n = 303; n <= 305; n++) await insert(n, {});
    });
    const cost = await h.t
      .withIdentity(h.s.carol.identity)
      .run(async (ctx) => measured(ctx, () => ctx.runQuery(api.invitations.listInvitations, h.w)));
    report("listInvitations(5 pending, 300 closed, 2 teams)", {
      reads: cost.reads,
      returned: cost.result.length,
    });
    expect(cost.result.map((row) => row.email)).toEqual(
      range(301, 5).map((n) => `p${n}@example.com`),
    );
    expect(cost.result.map((row) => row.expired)).toEqual([false, true, false, false, false]);
    expect(cost.result[0]!.teams.map((team) => team.name)).toEqual(["Team A", "Team B"]);
    // 5 invitations, 2 teams and the caller's access rows.
    expect(cost.reads).toBeLessThan(15);
  });

  it("listActiveInstallations reads only active installations", async () => {
    const h = await setup();
    await h.t.run(async (ctx) => {
      for (let n = 1; n <= 62; n++) {
        await ctx.db.insert("githubInstallations", {
          id: newLogicalId(),
          workspaceId: h.s.workspaceId,
          provider: "github",
          installationId: String(n),
          accountLogin: "acme",
          accountType: "Organization",
          status: n > 60 ? "active" : (["removed", "suspended", "degraded"] as const)[n % 3]!,
          installedByMemberId: h.s.olivia.memberId,
          createdAt: 1,
          updatedAt: 1,
        });
      }
    });
    const cost = await h.t.run(async (ctx) =>
      measured(ctx, () => ctx.runQuery(internal.githubInternal.listActiveInstallations, {})),
    );
    report("listActiveInstallations(2 active, 60 other)", { reads: cost.reads });
    expect(cost.result.map((row) => row.installationId)).toEqual(["61", "62"]);
    expect(cost.reads).toBe(2);
  });
});
