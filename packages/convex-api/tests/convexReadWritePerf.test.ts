import { newLogicalId } from "@rumik/domain/scope";
import type { GenericDatabaseWriter } from "convex/server";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import type { DataModel } from "../convex/_generated/dataModel";
import type { DatabaseReader, QueryCtx } from "../convex/_generated/server";
import { buildGuardedCtx, type Access } from "../convex/lib/guard";
import { toRules, type Policy } from "../convex/lib/policy";
import { listComments } from "../convex/model/children";
import { rebuildDocLinks } from "../convex/model/docBodies";
import { archiveDocFolder } from "../convex/model/docFolders";
import { feedSetup } from "./feed";

type DbTracker = {
  reads: {
    queries: number;
    documents: number;
    byTable: Record<string, number>;
    documentsByTable: Record<string, number>;
  };
  writes: {
    inserts: number;
    patches: number;
    deletes: number;
    insertsByTable: Record<string, number>;
  };
  reset(): void;
};

function bump(map: Record<string, number>, key: string, amount = 1): void {
  map[key] = (map[key] ?? 0) + amount;
}

function newTracker(): DbTracker {
  const tracker: DbTracker = {
    reads: { queries: 0, documents: 0, byTable: {}, documentsByTable: {} },
    writes: { inserts: 0, patches: 0, deletes: 0, insertsByTable: {} },
    reset() {
      tracker.reads = { queries: 0, documents: 0, byTable: {}, documentsByTable: {} };
      tracker.writes = { inserts: 0, patches: 0, deletes: 0, insertsByTable: {} };
    },
  };
  return tracker;
}

type QueryLike = {
  [key: string]: unknown;
  [Symbol.asyncIterator](): AsyncIterator<unknown>;
};

/** Wraps one Convex query so each terminal read and each yielded/collected row is counted. */
function trackQuery(query: unknown, table: string, tracker: DbTracker): unknown {
  return new Proxy(query as object, {
    get(target, prop) {
      if (prop === Symbol.asyncIterator) {
        return () => {
          tracker.reads.queries += 1;
          bump(tracker.reads.byTable, table);
          const iterator = (target as QueryLike)[Symbol.asyncIterator]();
          return {
            async next() {
              const result = await iterator.next();
              if (!result.done) {
                tracker.reads.documents += 1;
                bump(tracker.reads.documentsByTable, table);
              }
              return result;
            },
            async return() {
              if (iterator.return !== undefined) return await iterator.return();
              return { done: true as const, value: undefined };
            },
          };
        };
      }
      if (prop === "first" || prop === "unique") {
        return async (...args: unknown[]) => {
          tracker.reads.queries += 1;
          bump(tracker.reads.byTable, table);
          const fn = (target as Record<PropertyKey, (...a: unknown[]) => Promise<unknown>>)[prop];
          const result = await fn.apply(target, args);
          if (result !== null) {
            tracker.reads.documents += 1;
            bump(tracker.reads.documentsByTable, table);
          }
          return result;
        };
      }
      if (prop === "collect" || prop === "take") {
        return async (...args: unknown[]) => {
          tracker.reads.queries += 1;
          bump(tracker.reads.byTable, table);
          const fn = (target as Record<PropertyKey, (...a: unknown[]) => Promise<unknown[]>>)[prop];
          const result = await fn.apply(target, args);
          tracker.reads.documents += result.length;
          bump(tracker.reads.documentsByTable, table, result.length);
          return result;
        };
      }
      if (prop === "withIndex" || prop === "filter" || prop === "order" || prop === "search") {
        return (...args: unknown[]) => {
          const fn = (target as Record<PropertyKey, (...a: unknown[]) => unknown>)[prop];
          return trackQuery(fn.apply(target, args), table, tracker);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

type WriterMethods = {
  query(table: string): unknown;
  insert(table: string, value: unknown): Promise<unknown>;
  patch(...args: unknown[]): Promise<void>;
  delete(...args: unknown[]): Promise<void>;
};

function trackedWriter(
  db: GenericDatabaseWriter<DataModel>,
  tracker: DbTracker,
): GenericDatabaseWriter<DataModel> {
  const methods = db as unknown as WriterMethods;
  return new Proxy(db as object, {
    get(target, prop) {
      if (prop === "query")
        return (table: string) => trackQuery(methods.query(table), table, tracker);
      if (prop === "insert") {
        return async (table: string, value: unknown) => {
          tracker.writes.inserts += 1;
          bump(tracker.writes.insertsByTable, table);
          return await methods.insert(table, value);
        };
      }
      if (prop === "patch") {
        return async (...args: unknown[]) => {
          tracker.writes.patches += 1;
          return await methods.patch(...args);
        };
      }
      if (prop === "delete") {
        return async (...args: unknown[]) => {
          tracker.writes.deletes += 1;
          return await methods.delete(...args);
        };
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as GenericDatabaseWriter<DataModel>;
}

const snapshotReads = (tracker: DbTracker) => ({
  queries: tracker.reads.queries,
  documents: tracker.reads.documents,
  byTable: { ...tracker.reads.byTable },
  documentsByTable: { ...tracker.reads.documentsByTable },
});

const snapshotWrites = (tracker: DbTracker) => ({
  inserts: tracker.writes.inserts,
  patches: tracker.writes.patches,
  deletes: tracker.writes.deletes,
  insertsByTable: { ...tracker.writes.insertsByTable },
});

async function setup() {
  const x = await feedSetup();
  const { s, w, as } = x;
  const olivia = as(s.olivia);
  const alice = as(s.alice);
  const bob = as(s.bob);
  const op = () => ({ ...w, operationId: newLogicalId() });
  const scopeA = `team:${s.teamA}`;
  const scopeB = `team:${s.teamB}`;
  const doc = async (
    who: typeof olivia,
    scopeKey: string,
    title = "A doc",
    extra: Record<string, unknown> = {},
  ) => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, { ...op(), docId, scopeKey, title, ...extra });
    return docId;
  };
  const folder = async (who: typeof olivia, scopeKey: string, name: string) => {
    const folderId = newLogicalId();
    await who.mutation(api.docFolders.createDocFolder, { ...op(), folderId, scopeKey, name });
    return folderId;
  };
  const grant = async (
    who: typeof olivia,
    docId: string,
    granteeTeamId: string,
    role: "view" | "edit" = "view",
  ) => {
    await who.mutation(api.docGrants.grantToTeam, {
      ...op(),
      grantId: newLogicalId(),
      docId,
      granteeTeamId,
      role,
    });
  };
  const revoke = (who: typeof olivia, docId: string, granteeTeamId: string) =>
    who.mutation(api.docGrants.revokeDocGrant, { ...w, docId, granteeTeamId });
  const docKey = async (docId: string) =>
    (await alice.query(api.docs.getDoc, { ...w, docId }))?.key ?? "";
  return {
    ...x,
    olivia,
    alice,
    bob,
    op,
    scopeA,
    scopeB,
    doc,
    folder,
    grant,
    revoke,
    docKey,
  };
}

const wikiLink = (key: string, kind?: "ghost", label?: string) => ({
  type: "wikiLink",
  attrs: {
    key,
    ...(kind === undefined ? {} : { kind }),
    ...(label === undefined ? {} : { label }),
  },
});

const bodyWithLinks = (...links: ReturnType<typeof wikiLink>[]) => ({
  type: "doc",
  content: [{ type: "paragraph", content: links }],
});

const rowView = (row: {
  targetKind: string;
  targetKey: string;
  targetId?: string;
  label?: string;
}) => ({
  targetKind: row.targetKind,
  targetKey: row.targetKey,
  targetId: row.targetId ?? null,
  label: row.label ?? null,
});

describe("rebuildDocLinks diff-based writes", () => {
  it("keeps 205 unchanged links with zero deletes and zero inserts", async () => {
    const x = await setup();
    const docId = await x.doc(x.alice, x.scopeA, "Many links");
    const links = Array.from({ length: 205 }, (_, index) => wikiLink(`Ghost ${index}`, "ghost"));
    const content = bodyWithLinks(...links);
    const writer = {
      workspaceId: x.s.workspaceId,
      actor: { kind: "member" as const, id: x.s.alice.memberId },
    };

    const result = await x.t.run(async (ctx) => {
      const tracker = newTracker();
      const db = trackedWriter(ctx.db, tracker);
      await rebuildDocLinks({ db }, writer, { id: docId }, content);
      const first = snapshotWrites(tracker);
      tracker.reset();
      await rebuildDocLinks({ db }, writer, { id: docId }, content);
      const second = snapshotWrites(tracker);
      const rows = await ctx.db
        .query("docLinks")
        .withIndex("by_root", (q) => q.eq("rootId", docId))
        .collect();
      return { first, second, rowCount: rows.length };
    });

    expect(result.first.inserts).toBe(205);
    expect(result.second).toEqual({ inserts: 0, patches: 0, deletes: 0, insertsByTable: {} });
    expect(result.rowCount).toBe(205);
  });

  it("changes one label, reorders links and clears all links with minimal writes", async () => {
    const x = await setup();
    const docId = await x.doc(x.alice, x.scopeA, "Source");
    const writer = {
      workspaceId: x.s.workspaceId,
      actor: { kind: "member" as const, id: x.s.alice.memberId },
    };
    const first = bodyWithLinks(
      wikiLink("Ghost A", "ghost", "Alpha"),
      wikiLink("Ghost B", "ghost"),
      wikiLink("Ghost C", "ghost"),
    );
    const relabeled = bodyWithLinks(
      wikiLink("Ghost A", "ghost", "Renamed"),
      wikiLink("Ghost B", "ghost"),
      wikiLink("Ghost C", "ghost"),
    );
    const reordered = bodyWithLinks(
      wikiLink("Ghost C", "ghost"),
      wikiLink("Ghost A", "ghost", "Renamed"),
      wikiLink("Ghost B", "ghost"),
    );
    const empty = bodyWithLinks();

    const result = await x.t.run(async (ctx) => {
      const tracker = newTracker();
      const db = trackedWriter(ctx.db, tracker);
      const rowsNow = async () =>
        (
          await ctx.db
            .query("docLinks")
            .withIndex("by_root", (q) => q.eq("rootId", docId))
            .collect()
        )
          .map(rowView)
          .sort((a, b) => a.targetKey.localeCompare(b.targetKey));

      await rebuildDocLinks({ db }, writer, { id: docId }, first);
      tracker.reset();
      await rebuildDocLinks({ db }, writer, { id: docId }, relabeled);
      const labelWrites = snapshotWrites(tracker);
      const labelRows = await rowsNow();

      tracker.reset();
      await rebuildDocLinks({ db }, writer, { id: docId }, reordered);
      const reorderWrites = snapshotWrites(tracker);
      const reorderRows = await rowsNow();

      tracker.reset();
      await rebuildDocLinks({ db }, writer, { id: docId }, empty);
      const clearWrites = snapshotWrites(tracker);
      const clearRows = await rowsNow();

      return { labelWrites, labelRows, reorderWrites, reorderRows, clearWrites, clearRows };
    });

    expect(result.labelWrites).toEqual({
      inserts: 1,
      patches: 0,
      deletes: 1,
      insertsByTable: { docLinks: 1 },
    });
    expect(result.labelRows).toEqual([
      { targetKind: "ghost", targetKey: "Ghost A", targetId: null, label: "Renamed" },
      { targetKind: "ghost", targetKey: "Ghost B", targetId: null, label: null },
      { targetKind: "ghost", targetKey: "Ghost C", targetId: null, label: null },
    ]);
    expect(result.reorderWrites).toEqual({
      inserts: 0,
      patches: 0,
      deletes: 0,
      insertsByTable: {},
    });
    expect(result.reorderRows).toEqual(result.labelRows);
    expect(result.clearWrites).toEqual({
      inserts: 0,
      patches: 0,
      deletes: 3,
      insertsByTable: {},
    });
    expect(result.clearRows).toEqual([]);
  });

  it("resolves a dangling issue target by replacing only that row", async () => {
    const x = await setup();
    const docId = await x.doc(x.alice, x.scopeA, "Source");
    const writer = {
      workspaceId: x.s.workspaceId,
      actor: { kind: "member" as const, id: x.s.alice.memberId },
    };
    const content = bodyWithLinks(
      wikiLink("Ghost A", "ghost"),
      wikiLink("RMK-1"),
      wikiLink("Ghost B", "ghost"),
    );

    const before = await x.t.run(async (ctx) => {
      const db = trackedWriter(ctx.db, newTracker());
      await rebuildDocLinks({ db }, writer, { id: docId }, content);
      const rows = await ctx.db
        .query("docLinks")
        .withIndex("by_root", (q) => q.eq("rootId", docId))
        .collect();
      return rows.map(rowView).sort((a, b) => a.targetKey.localeCompare(b.targetKey));
    });
    expect(before).toEqual([
      { targetKind: "ghost", targetKey: "Ghost A", targetId: null, label: null },
      { targetKind: "ghost", targetKey: "Ghost B", targetId: null, label: null },
      { targetKind: "issue", targetKey: "RMK-1", targetId: null, label: null },
    ]);

    const issueId = await x.issue(x.bob, x.s.teamA);
    const after = await x.t.run(async (ctx) => {
      const tracker = newTracker();
      const db = trackedWriter(ctx.db, tracker);
      await rebuildDocLinks({ db }, writer, { id: docId }, content);
      const rows = await ctx.db
        .query("docLinks")
        .withIndex("by_root", (q) => q.eq("rootId", docId))
        .collect();
      return {
        writes: snapshotWrites(tracker),
        rows: rows.map(rowView).sort((a, b) => a.targetKey.localeCompare(b.targetKey)),
      };
    });

    expect(after.writes).toEqual({
      inserts: 1,
      patches: 0,
      deletes: 1,
      insertsByTable: { docLinks: 1 },
    });
    expect(after.rows).toEqual([
      { targetKind: "ghost", targetKey: "Ghost A", targetId: null, label: null },
      { targetKind: "ghost", targetKey: "Ghost B", targetId: null, label: null },
      { targetKind: "issue", targetKey: "RMK-1", targetId: issueId, label: null },
    ]);
  });

  it("hides a private draft target with hidePrivateTargets while writing only the changed row", async () => {
    const x = await setup();
    const draftId = await x.doc(x.alice, `user:${x.s.alice.memberId}`, "Private draft");
    const draftKey = await x.docKey(draftId);
    const docId = await x.doc(x.alice, x.scopeA, "Source");
    const writer = {
      workspaceId: x.s.workspaceId,
      actor: { kind: "member" as const, id: x.s.alice.memberId },
    };
    const content = bodyWithLinks(
      wikiLink("Ghost A", "ghost"),
      wikiLink(draftKey),
      wikiLink("Ghost B", "ghost"),
    );

    const result = await x.t.run(async (ctx) => {
      const tracker = newTracker();
      const db = trackedWriter(ctx.db, tracker);
      const sortedRows = async () =>
        (
          await ctx.db
            .query("docLinks")
            .withIndex("by_root", (q) => q.eq("rootId", docId))
            .collect()
        )
          .map(rowView)
          .sort((a, b) => a.targetKey.localeCompare(b.targetKey));
      await rebuildDocLinks({ db }, writer, { id: docId }, content);
      const visible = await sortedRows();
      tracker.reset();
      await rebuildDocLinks({ db }, writer, { id: docId }, content, { hidePrivateTargets: true });
      const writes = snapshotWrites(tracker);
      const hidden = await sortedRows();
      return { visible, writes, hidden };
    });

    expect(result.visible).toEqual([
      { targetKind: "doc", targetKey: draftKey, targetId: draftId, label: null },
      { targetKind: "ghost", targetKey: "Ghost A", targetId: null, label: null },
      { targetKind: "ghost", targetKey: "Ghost B", targetId: null, label: null },
    ]);
    expect(result.writes).toEqual({
      inserts: 1,
      patches: 0,
      deletes: 1,
      insertsByTable: { docLinks: 1 },
    });
    expect(result.hidden).toEqual([
      { targetKind: "doc", targetKey: draftKey, targetId: null, label: null },
      { targetKind: "ghost", targetKey: "Ghost A", targetId: null, label: null },
      { targetKind: "ghost", targetKey: "Ghost B", targetId: null, label: null },
    ]);
  });

  it("deletes duplicate legacy rows while keeping one matching row", async () => {
    const x = await setup();
    const docId = await x.doc(x.alice, x.scopeA, "Source");
    const writer = {
      workspaceId: x.s.workspaceId,
      actor: { kind: "member" as const, id: x.s.alice.memberId },
    };
    const content = bodyWithLinks(wikiLink("Ghost A", "ghost"));

    const result = await x.t.run(async (ctx) => {
      const tracker = newTracker();
      const db = trackedWriter(ctx.db, tracker);
      await rebuildDocLinks({ db }, writer, { id: docId }, content);
      await ctx.db.insert("docLinks", {
        id: newLogicalId(),
        workspaceId: x.s.workspaceId,
        rootKind: "doc",
        rootId: docId,
        targetKind: "ghost",
        targetKey: "Ghost A",
      });
      tracker.reset();
      await rebuildDocLinks({ db }, writer, { id: docId }, content);
      const rows = await ctx.db
        .query("docLinks")
        .withIndex("by_root", (q) => q.eq("rootId", docId))
        .collect();
      return { writes: snapshotWrites(tracker), rowCount: rows.length };
    });

    expect(result.writes).toEqual({
      inserts: 0,
      patches: 0,
      deletes: 1,
      insertsByTable: {},
    });
    expect(result.rowCount).toBe(1);
  });
});

async function guardedListComments(
  x: Awaited<ReturnType<typeof setup>>,
  identity: Parameters<typeof buildGuardedCtx>[1],
  input: { rootKind: "issue" | "doc"; rootId: string },
) {
  return await x.t.run(async (ctx) => {
    const tracker = newTracker();
    const { get, query, normalizeId, system } = ctx.db;
    const db = {
      get,
      query: (table: string) => trackQuery(query(table as never), table, tracker),
      normalizeId,
      system,
    };
    const queryCtx = { ...ctx, db } as unknown as QueryCtx;
    const guarded = await buildGuardedCtx(queryCtx, identity, x.s.workspaceId);
    tracker.reset();
    const rows = await listComments(guarded, guarded.access, input);
    return { count: rows.length, reads: snapshotReads(tracker) };
  });
}

describe("child-root query cache", () => {
  it("reads the issue root once for 200 comments instead of once per comment", async () => {
    const x = await setup();
    const issueId = await x.issue(x.bob, x.s.teamA);
    await x.t.run(async (ctx) => {
      const now = Date.now();
      for (let i = 0; i < 200; i += 1) {
        await ctx.db.insert("comments", {
          id: newLogicalId(),
          workspaceId: x.s.workspaceId,
          rootKind: "issue",
          rootId: issueId,
          body: `comment ${i}`,
          author: { kind: "member", id: x.s.alice.memberId },
          createdAt: now + i,
        });
      }
    });

    const result = await guardedListComments(x, x.s.alice.identity, {
      rootKind: "issue",
      rootId: issueId,
    });

    expect(result.count).toBe(200);
    expect(result.reads.byTable.issues).toBe(2);
    expect(result.reads.queries).toBe(3);
  });

  it("reads the granted doc and its grant once for 200 comments", async () => {
    const x = await setup();
    const docId = await x.doc(x.alice, x.scopeA, "Shared doc");
    await x.grant(x.alice, docId, x.s.teamB);
    const memberId = newLogicalId();
    const danIdentity = {
      tokenIdentifier: "test|dan@example.com",
      subject: "test|dan@example.com",
      issuer: "test",
      email: "dan@example.com",
      emailVerified: true,
      name: "dan",
    };
    await x.t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("members", {
        id: memberId,
        workspaceId: x.s.workspaceId,
        scopeKey: "ws",
        rev: 1,
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: "system", id: "system" },
        userId: danIdentity.tokenIdentifier,
        email: danIdentity.email,
        role: "member",
        status: "active",
        accessVersion: 1,
        displayName: "Dan",
      });
      for (let i = 0; i < 200; i += 1) {
        await ctx.db.insert("comments", {
          id: newLogicalId(),
          workspaceId: x.s.workspaceId,
          rootKind: "doc",
          rootId: docId,
          body: `comment ${i}`,
          author: { kind: "member", id: x.s.alice.memberId },
          createdAt: now + i,
        });
      }
    });
    await x.olivia.mutation(api.teams.addTeamMember, {
      ...x.w,
      teamId: x.s.teamB,
      memberId,
    });

    const result = await guardedListComments(x, danIdentity, {
      rootKind: "doc",
      rootId: docId,
    });

    expect(result.count).toBe(200);
    expect(result.reads.byTable.docs).toBe(2);
    expect(result.reads.byTable.docGrants).toBe(2);
    expect(result.reads.queries).toBe(5);
  });

  it("does not share cached roots between separate query calls after a grant is revoked", async () => {
    const x = await setup();
    const docId = await x.doc(x.alice, x.scopeA, "Shared doc");
    await x.grant(x.alice, docId, x.s.teamB);
    const memberId = newLogicalId();
    const danIdentity = {
      tokenIdentifier: "test|dan@example.com",
      subject: "test|dan@example.com",
      issuer: "test",
      email: "dan@example.com",
      emailVerified: true,
      name: "dan",
    };
    await x.t.run(async (ctx) => {
      const now = Date.now();
      await ctx.db.insert("members", {
        id: memberId,
        workspaceId: x.s.workspaceId,
        scopeKey: "ws",
        rev: 1,
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: "system", id: "system" },
        userId: danIdentity.tokenIdentifier,
        email: danIdentity.email,
        role: "member",
        status: "active",
        accessVersion: 1,
        displayName: "Dan",
      });
      await ctx.db.insert("comments", {
        id: newLogicalId(),
        workspaceId: x.s.workspaceId,
        rootKind: "doc",
        rootId: docId,
        body: "visible through the grant",
        author: { kind: "member", id: x.s.alice.memberId },
        createdAt: now,
      });
    });
    await x.olivia.mutation(api.teams.addTeamMember, {
      ...x.w,
      teamId: x.s.teamB,
      memberId,
    });

    const beforeRevoke = await guardedListComments(x, danIdentity, {
      rootKind: "doc",
      rootId: docId,
    });
    await x.revoke(x.alice, docId, x.s.teamB);
    const afterRevoke = await guardedListComments(x, danIdentity, {
      rootKind: "doc",
      rootId: docId,
    });

    expect(beforeRevoke.count).toBe(1);
    expect(afterRevoke.count).toBe(0);
  });

  it("keeps child-root reads uncached in mutations when the root changes mid-call", async () => {
    const x = await setup();
    const issueId = await x.issue(x.bob, x.s.teamA);
    await x.t.run(async (ctx) => {
      await ctx.db.insert("comments", {
        id: newLogicalId(),
        workspaceId: x.s.workspaceId,
        rootKind: "issue",
        rootId: issueId,
        body: "one",
        author: { kind: "member", id: x.s.alice.memberId },
        createdAt: Date.now(),
      });
    });

    const result = await x.t.run(async (ctx) => {
      const guarded = await buildGuardedCtx(ctx, x.s.alice.identity, x.s.workspaceId);
      const before = await guarded.db
        .query("comments")
        .withIndex("by_root_created", (q) => q.eq("rootId", issueId))
        .collect();
      const issue = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first();
      await ctx.db.patch(issue!._id, { scopeKey: `team:${x.s.teamB}` });
      const after = await guarded.db
        .query("comments")
        .withIndex("by_root_created", (q) => q.eq("rootId", issueId))
        .collect();
      return { before: before.length, after: after.length };
    });

    expect(result).toEqual({ before: 1, after: 0 });
  });
});

const testAccess = {
  workspaceId: "ws1",
  readableScopes: new Set(["team:t1"]),
  writableScopes: new Set(["team:t1"]),
  teamIds: new Set(["t1"]),
  leadTeamIds: new Set(),
  workflowTeamIds: new Set(),
  isAdmin: false,
  isOwner: false,
  actor: { kind: "member", id: "m1" },
  member: { id: "m1" },
} as unknown as Access;

type ReadRule = { read(a: Access, row: unknown): Promise<boolean> };

describe("toRules child cache internals", () => {
  const childPolicy = {
    comments: { mode: "child", rootTables: ["issues", "docs"] },
  } as unknown as Policy;

  it("shares one in-flight root lookup across concurrent child reads", async () => {
    const resolvers: ((root: unknown) => void)[] = [];
    let calls = 0;
    const rawDb = {
      query() {
        calls += 1;
        return {
          withIndex: () => ({
            first: () =>
              new Promise((resolve) => {
                resolvers.push(resolve);
              }),
          }),
        };
      },
    } as unknown as DatabaseReader;
    const rules = toRules(childPolicy, rawDb, { cacheChildRoots: true }) as unknown as {
      comments: ReadRule;
    };
    const row = { workspaceId: "ws1", rootKind: "issue", rootId: "r1" };

    const first = rules.comments.read(testAccess, row);
    const second = rules.comments.read(testAccess, row);
    for (const resolve of resolvers) resolve({ workspaceId: "ws1", scopeKey: "team:t1" });

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(calls).toBe(1);
  });

  it("keys cached roots by root kind so equal issue and doc ids cannot collide", async () => {
    const issueRoot = { id: "same", workspaceId: "ws1", scopeKey: "team:t1" };
    const docRoot = { id: "same", workspaceId: "ws1", scopeKey: "team:t2" };
    const readInOrder = async (order: ("issue" | "doc")[]) => {
      const rawDb = {
        query(table: string) {
          return {
            withIndex: () => ({
              first: async () =>
                table === "issues" ? issueRoot : table === "docs" ? docRoot : null,
            }),
          };
        },
      } as unknown as DatabaseReader;
      const rules = toRules(childPolicy, rawDb, { cacheChildRoots: true }) as unknown as {
        comments: ReadRule;
      };
      const out: boolean[] = [];
      for (const kind of order) {
        out.push(
          await rules.comments.read(testAccess, {
            workspaceId: "ws1",
            rootKind: kind,
            rootId: "same",
          }),
        );
      }
      return out;
    };

    expect(await readInOrder(["doc", "issue"])).toEqual([false, true]);
    expect(await readInOrder(["issue", "doc"])).toEqual([true, false]);
  });
});

describe("archiveDocFolder emptiness short-circuit", () => {
  async function archiveTracker(x: Awaited<ReturnType<typeof setup>>, folderId: string) {
    return await x.t.run(async (ctx) => {
      const guarded = await buildGuardedCtx(ctx, x.s.alice.identity, x.s.workspaceId);
      const tracker = newTracker();
      const db = trackedWriter(ctx.db, tracker);
      tracker.reset();
      await expect(
        archiveDocFolder(
          {
            db,
            scheduler: undefined as never,
            sys: {
              db: ctx.db,
              appendOperation: async () => ({ seq: 0 }),
            },
          } as never,
          guarded.access,
          { operationId: newLogicalId(), folderId },
        ),
      ).rejects.toMatchObject({ data: { code: "CONFLICT", reason: "notEmpty" } });
      return snapshotReads(tracker);
    });
  }

  it("stops on the first live doc without scanning 100 archived docs", async () => {
    const x = await setup();
    const folderId = await x.folder(x.alice, x.scopeA, "Root");
    await x.t.run(async (ctx) => {
      const now = Date.now();
      const insertDoc = (id: string, number: number, archivedAt?: number) =>
        ctx.db.insert("docs", {
          id,
          workspaceId: x.s.workspaceId,
          scopeKey: x.scopeA,
          rev: 1,
          createdAt: now,
          updatedAt: now,
          createdBy: { kind: "system", id: "system" },
          ...(archivedAt === undefined ? {} : { archivedAt }),
          number,
          folderId,
          title: `Doc ${number}`,
          slug: `doc-${number}`,
          status: "draft",
          ownerMemberId: x.s.alice.memberId,
          tags: [],
          otEpoch: 0,
        });
      await insertDoc(newLogicalId(), 1);
      for (let i = 0; i < 100; i += 1) await insertDoc(newLogicalId(), i + 2, now);
    });

    const reads = await archiveTracker(x, folderId);

    expect(reads.documentsByTable.docs).toBe(1);
    expect(reads.byTable.docs).toBe(1);
  });

  it("stops on the first live subfolder without scanning archived siblings", async () => {
    const x = await setup();
    const folderId = await x.folder(x.alice, x.scopeA, "Root");
    await x.t.run(async (ctx) => {
      const now = Date.now();
      const base = {
        workspaceId: x.s.workspaceId,
        scopeKey: x.scopeA,
        rev: 1,
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: "system", id: "system" },
        parentFolderId: folderId,
      };
      await ctx.db.insert("docFolders", {
        ...base,
        id: newLogicalId(),
        name: "A live",
        nameLower: "a live",
        sortKey: "a0",
      });
      for (let i = 0; i < 50; i += 1) {
        await ctx.db.insert("docFolders", {
          ...base,
          id: newLogicalId(),
          name: `B gone ${i}`,
          nameLower: `b gone ${i}`,
          sortKey: `b${i}`,
          archivedAt: now,
        });
      }
    });

    const reads = await archiveTracker(x, folderId);

    // One read for loadFolder (by_logical_id) and one yielded live child row.
    expect(reads.documentsByTable.docFolders).toBe(2);
    expect(reads.byTable.docFolders).toBe(2);
  });
});
