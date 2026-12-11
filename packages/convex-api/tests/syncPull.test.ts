import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { appendOperationWith } from "../convex/lib/guard";
import { code, feedSetup } from "./feed";

describe("syncPull", () => {
  it("syncPull reconciles before returning ops", async () => {
    const { s, w, as, olivia, heads, pull, issue } = await feedSetup();
    const bob = as(s.bob);
    const scopeB = `team:${s.teamB}`;
    const scopeA = `team:${s.teamA}`;
    await issue(olivia, s.teamB, { title: "only B" });

    // Before the removal Bob reads B's operations: the test can see what it is hiding.
    const before = await heads(bob);
    const first = await pull(bob, before.accessVersion, { ...before.heads, [scopeB]: 0 });
    expect(first.kind).toBe("ok");
    if (first.kind !== "ok") throw new Error("unreachable");
    expect(first.scopes.find((scope) => scope.scopeKey === scopeB)!.ops.length).toBeGreaterThan(0);

    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.bob.memberId,
    });

    // The old access version: reconcile and nothing else, B is not in the warm list.
    const stale = await pull(bob, before.accessVersion, { ...before.heads, [scopeB]: 0 });
    expect(stale).toEqual({
      kind: "reconcile",
      accessVersion: before.accessVersion + 1,
      scopes: expect.not.arrayContaining([scopeB]),
    });
    expect(stale).not.toHaveProperty("ops");
    if (stale.kind !== "reconcile") throw new Error("unreachable");
    expect(stale.scopes).toEqual(expect.arrayContaining(["ws", scopeA]));

    // The new version with a cursor for B (a client that did not reconcile): reconcile again.
    expect((await pull(bob, stale.accessVersion, { [scopeB]: 0 })).kind).toBe("reconcile");

    // The new version with the warm cursors: no operation of B.
    const fresh = await pull(bob, stale.accessVersion, {
      ws: 0,
      [scopeA]: 0,
      [`user:${s.bob.memberId}`]: 0,
    });
    expect(fresh.kind).toBe("ok");
    if (fresh.kind !== "ok") throw new Error("unreachable");
    expect(fresh.scopes.map((scope) => scope.scopeKey)).not.toContain(scopeB);
    for (const scope of fresh.scopes) {
      for (const op of scope.ops) expect([op.scopeKey, op.fromScopeKey]).not.toContain(scopeB);
    }
  });

  it("syncPull answers reconcile for a stale version or a foreign cursor, never an error", async () => {
    const { s, as, heads, pull } = await feedSetup();
    const alice = as(s.alice);
    const { accessVersion } = await heads(alice);

    const stale = await pull(alice, accessVersion - 1, {});
    expect(stale).toMatchObject({ kind: "reconcile", accessVersion });
    // A cursor key that names no warm scope (a team Alice is not in, a made-up scope, a plain word).
    for (const key of [`team:${s.teamB}`, "team:nope", "nonsense", `user:${s.bob.memberId}`]) {
      const result = await pull(alice, accessVersion, { ws: 0, [key]: 0 });
      expect(result.kind).toBe("reconcile");
    }
    // The warm scopes of a reconcile are the ones Alice may keep.
    if (stale.kind !== "reconcile") throw new Error("unreachable");
    expect(stale.scopes).toEqual(["ws", `user:${s.alice.memberId}`, `team:${s.teamA}`]);
  });

  it("syncPull pages per scope", async () => {
    const { t, s, as, heads, pull, w } = await feedSetup();
    const alice = as(s.alice);
    const scopeA = `team:${s.teamA}`;
    const scopeB = `team:${s.teamB}`;
    const start = await heads(alice);
    const headA = start.heads[scopeA]!;

    // 450 operations in A, inserted through the real writer, and one in B that Alice must never see.
    await t.run(async (ctx) => {
      for (let i = 0; i < 450; i++) {
        await appendOperationWith(
          ctx.db,
          s.workspaceId,
          { kind: "member", id: s.olivia.memberId },
          {
            kind: "update",
            scopeKey: scopeA,
            rootKind: "issue",
            rootId: newLogicalId(),
            rootRev: 2,
            entityKind: "issue",
            entityId: newLogicalId(),
            patch: { title: `t${i}` },
          },
        );
      }
      await appendOperationWith(
        ctx.db,
        s.workspaceId,
        { kind: "system", id: "system" },
        {
          kind: "update",
          scopeKey: scopeB,
          rootKind: "issue",
          rootId: newLogicalId(),
          rootRev: 2,
          entityKind: "issue",
          entityId: newLogicalId(),
          patch: { title: "b" },
        },
      );
    });

    const cursors = { ...start.heads };
    const seen: number[] = [];
    const flags: boolean[] = [];
    for (let call = 0; call < 3; call++) {
      const result = await pull(alice, start.accessVersion, cursors);
      if (result.kind !== "ok") throw new Error("unreachable");
      const scope = result.scopes.find((entry) => entry.scopeKey === scopeA)!;
      flags.push(scope.hasMore);
      seen.push(scope.ops.length);
      expect(scope.ops.every((op, i) => i === 0 || op.seq === scope.ops[i - 1]!.seq + 1)).toBe(
        true,
      );
      expect(scope.ops[0]!.seq).toBe(cursors[scopeA]! + 1);
      cursors[scopeA] = scope.ops.at(-1)!.seq;
      // Other scopes return nothing new and never B.
      expect(result.scopes.map((entry) => entry.scopeKey)).not.toContain(scopeB);
    }
    expect(seen).toEqual([200, 200, 50]);
    expect(flags).toEqual([true, true, false]);
    expect(cursors[scopeA]).toBe(headA + 450);

    // A cursor ahead of the scope is current: nothing, no error, no reconcile.
    const ahead = await pull(alice, start.accessVersion, {
      ...start.heads,
      [scopeA]: headA + 10_000,
    });
    expect(ahead).toMatchObject({ kind: "ok" });
    if (ahead.kind !== "ok") throw new Error("unreachable");
    expect(ahead.scopes.find((entry) => entry.scopeKey === scopeA)).toEqual({
      scopeKey: scopeA,
      ops: [],
      hasMore: false,
    });

    // A warm scope with no cursor needs a bootstrap, and its operations are not guessed from 0.
    const { [scopeA]: _dropped, ...withoutA } = start.heads;
    const missing = await pull(alice, start.accessVersion, withoutA);
    if (missing.kind !== "ok") throw new Error("unreachable");
    expect(missing.scopes.find((entry) => entry.scopeKey === scopeA)).toEqual({
      scopeKey: scopeA,
      ops: [],
      hasMore: false,
      needsBootstrap: true,
    });

    // A cursor that is not a whole number of 0 or more is VALIDATION (after the access check).
    for (const bad of [-1, 1.5, Number.NaN]) {
      await expect(
        pull(alice, start.accessVersion, { ...start.heads, [scopeA]: bad }),
      ).rejects.toMatchObject(code("VALIDATION"));
    }
    await expect(
      alice.query(api.sync.syncPull, {
        ...w,
        clientAccessVersion: start.accessVersion,
        cursors: { ws: 0 },
        workspaceId: newLogicalId(),
      }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("syncPull serves feed operations in the shape of FeedOp and never a private member field", async () => {
    const { t, s, as, heads, pull, olivia, w } = await feedSetup();
    const alice = as(s.alice);
    const start = await heads(alice);
    await olivia.mutation(api.members.suspendMember, { ...w, memberId: s.bob.memberId });
    const result = await pull(alice, start.accessVersion, { ...start.heads });
    if (result.kind !== "ok") throw new Error("unreachable");
    const ws = result.scopes.find((scope) => scope.scopeKey === "ws")!;
    expect(ws.ops).toHaveLength(1);
    expect(ws.ops[0]).toMatchObject({
      kind: "update",
      scopeKey: "ws",
      rootKind: "member",
      rootId: s.bob.memberId,
      entityKind: "member",
      actor: { kind: "member", id: s.olivia.memberId },
    });
    const bobRow = await t.run((ctx) =>
      ctx.db
        .query("members")
        .withIndex("by_logical_id", (q) => q.eq("id", s.bob.memberId))
        .first(),
    );
    expect(ws.ops[0]!.rootRev).toBe(bobRow!.rev);
    expect(ws.ops[0]).not.toHaveProperty("source");
    expect(typeof ws.ops[0]!.createdAt).toBe("number");

    // Defense in depth: a stored member patch that carries private fields is cleaned on the way out.
    await t.run(async (ctx) => {
      await appendOperationWith(
        ctx.db,
        s.workspaceId,
        { kind: "system", id: "system" },
        {
          kind: "update",
          scopeKey: "ws",
          rootKind: "member",
          rootId: s.alice.memberId,
          rootRev: 9,
          entityKind: "member",
          entityId: s.alice.memberId,
          patch: { displayName: "x", email: "leak@example.com", userId: "leak" },
        },
      );
    });
    const again = await pull(alice, start.accessVersion, { ...start.heads, ws: ws.ops[0]!.seq });
    if (again.kind !== "ok") throw new Error("unreachable");
    const patch = again.scopes.find((scope) => scope.scopeKey === "ws")!.ops[0]!.patch;
    expect(patch).toEqual({ displayName: "x" });
  });

  it("syncHeads returns warm scopes and current seq", async () => {
    const { t, s, as, heads, olivia, issue } = await feedSetup();
    await issue(olivia, s.teamB, { title: "one" });
    await issue(olivia, s.teamB, { title: "two" });

    const seqOf = async (scopeKey: string) =>
      await t.run(async (ctx) => {
        const row = await ctx.db
          .query("scopeSequences")
          .withIndex("by_ws_scope", (q) =>
            q.eq("workspaceId", s.workspaceId).eq("scopeKey", scopeKey),
          )
          .first();
        return row?.lastSeq ?? 0;
      });
    const member = (id: string) =>
      t.run((ctx) =>
        ctx.db
          .query("members")
          .withIndex("by_logical_id", (q) => q.eq("id", id))
          .first(),
      );

    // Bob is in A and B: four scopes, the user scope has no operation yet (0).
    const bob = await heads(as(s.bob));
    expect(Object.keys(bob.heads).sort()).toEqual(
      ["ws", `user:${s.bob.memberId}`, `team:${s.teamA}`, `team:${s.teamB}`].sort(),
    );
    expect(bob.heads[`user:${s.bob.memberId}`]).toBe(0);
    expect(bob.heads[`team:${s.teamB}`]).toBe(await seqOf(`team:${s.teamB}`));
    expect(bob.heads[`team:${s.teamB}`]).toBeGreaterThanOrEqual(2);
    expect(bob.heads.ws).toBe(await seqOf("ws"));
    expect(bob.accessVersion).toBe((await member(s.bob.memberId))!.accessVersion);

    // Alice (A only) and Carol (an admin in no team): no team B; an admin's other teams are not warm.
    for (const person of [s.alice, s.carol]) {
      const result = await heads(as(person));
      expect(Object.keys(result.heads)).not.toContain(`team:${s.teamB}`);
      expect(Object.keys(result.heads)).toContain("ws");
    }
    expect(Object.keys((await heads(as(s.carol))).heads).sort()).toEqual(
      ["ws", `user:${s.carol.memberId}`].sort(),
    );
    expect(Object.keys((await heads(olivia)).heads)).toHaveLength(4);
  });

  it("syncPull flags hasMore only past 200 ops and orders its checks", async () => {
    const { t, s, as, heads, pull } = await feedSetup();
    const alice = as(s.alice);
    const scopeA = `team:${s.teamA}`;
    const start = await heads(alice);
    const append = (count: number) =>
      t.run(async (ctx) => {
        for (let i = 0; i < count; i++) {
          await appendOperationWith(
            ctx.db,
            s.workspaceId,
            { kind: "system", id: "system" },
            {
              kind: "update",
              scopeKey: scopeA,
              rootKind: "issue",
              rootId: newLogicalId(),
              rootRev: 2,
              entityKind: "issue",
              entityId: newLogicalId(),
              patch: { title: "t" },
            },
          );
        }
      });
    const scopeOf = async () => {
      const result = await pull(alice, start.accessVersion, start.heads);
      if (result.kind !== "ok") throw new Error("unreachable");
      return result.scopes.find((entry) => entry.scopeKey === scopeA)!;
    };

    await append(200);
    expect(await scopeOf()).toMatchObject({ hasMore: false });
    expect((await scopeOf()).ops).toHaveLength(200);
    await append(1);
    expect(await scopeOf()).toMatchObject({ hasMore: true });
    expect((await scopeOf()).ops).toHaveLength(200);

    // Reconcile wins over a bad cursor: a stale or a newer client version, with a malformed cursor.
    for (const version of [start.accessVersion - 1, start.accessVersion + 1]) {
      expect((await pull(alice, version, { ...start.heads, [scopeA]: -1 })).kind).toBe("reconcile");
    }
    // With the right version a malformed cursor is a VALIDATION error.
    for (const bad of [-1, 1.5]) {
      await expect(
        pull(alice, start.accessVersion, { ...start.heads, [scopeA]: bad }),
      ).rejects.toMatchObject(code("VALIDATION"));
    }
  });
});
