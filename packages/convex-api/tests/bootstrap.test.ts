import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { toLogicalRow } from "../convex/lib/rootKinds";
import { code, feedSetup } from "./feed";

const SYSTEM = { kind: "system", id: "system" } as const;

describe("bootstrapScope", () => {
  it("bootstrapScope pages and records startSeq", async () => {
    const { t, s, w, as, olivia, bootstrap, bootstrapAll, pull, heads } = await feedSetup();
    const alice = as(s.alice);

    // 450 workspace labels force the `labels` table onto three pages.
    const inserted = await t.run(async (ctx) => {
      const ids: string[] = [];
      for (let i = 0; i < 450; i++) {
        const id = newLogicalId();
        ids.push(id);
        await ctx.db.insert("labels", {
          id,
          workspaceId: s.workspaceId,
          scopeKey: "ws",
          rev: 1,
          createdAt: 1,
          updatedAt: 1,
          createdBy: SYSTEM,
          name: `label ${i}`,
          color: "#000000",
        });
      }
      return ids;
    });

    // Every page is one table, at most 200 rows; `next` is null only after the last table.
    const pages: { table: string; count: number }[] = [];
    let page: { tableIndex: number; cursor: string | null } | undefined;
    const first = await bootstrap(alice, "ws");
    const startSeq = first.startSeq;
    let result = first;
    for (;;) {
      const tables = new Set(result.rows.map((entry) => entry.table));
      expect(tables.size).toBeLessThanOrEqual(1);
      expect(result.rows.length).toBeLessThanOrEqual(200);
      pages.push({ table: [...tables][0] ?? "(empty)", count: result.rows.length });
      if (result.next === null) break;
      page = result.next;
      result = await bootstrap(alice, "ws", page);
    }
    expect(pages.filter((entry) => entry.table === "labels").map((entry) => entry.count)).toEqual([
      200, 200, 50,
    ]);
    // Tables come in the order of BOOTSTRAP_TABLES.ws.
    const order = [...new Set(pages.map((entry) => entry.table).filter((n) => n !== "(empty)"))];
    expect(order).toEqual(["workspaces", "members", "teams", "labels"]);

    const all = await bootstrapAll(alice, "ws");
    expect(all.startSeq).toBe(startSeq);
    const byTable = (table: string) => all.rows.filter((entry) => entry.table === table);
    expect(byTable("workspaces")).toHaveLength(1);
    expect(byTable("workspaces")[0]!.row).toMatchObject({
      id: s.workspaceId,
      workspaceId: s.workspaceId,
    });
    expect(byTable("labels").map((entry) => entry.row.id)).toEqual(
      expect.arrayContaining(inserted),
    );
    expect(byTable("teams")).toHaveLength(2);
    expect(byTable("members")).toHaveLength(4);

    // Member privacy: no row of `members` carries an email or a user id; nothing carries `_id`.
    for (const { row } of byTable("members")) {
      expect(row).not.toHaveProperty("email");
      expect(row).not.toHaveProperty("userId");
      expect(row).toHaveProperty("displayName");
    }
    for (const { row } of all.rows) {
      expect(row).not.toHaveProperty("_id");
      expect(row).not.toHaveProperty("_creationTime");
    }
    // Nothing from a team scope and nothing of another workspace.
    expect(all.rows.some((entry) => entry.table === "issues")).toBe(false);

    // A row written after the first page shows up on a later page and again as an op after startSeq.
    const firstPage = await bootstrap(alice, "ws");
    const { labelId } = await olivia.mutation(api.labels.createLabel, {
      ...w,
      operationId: newLogicalId(),
      scopeKey: "ws",
      name: "late",
      color: "#ffffff",
    });
    const rest = await bootstrapAll(alice, "ws");
    expect(rest.startSeq).toBeGreaterThan(firstPage.startSeq);
    const late = rest.rows.find((entry) => entry.row.id === labelId)!;
    expect(late.table).toBe("labels");
    const { accessVersion } = await heads(alice);
    const delta = await pull(alice, accessVersion, {
      ws: firstPage.startSeq,
      [`user:${s.alice.memberId}`]: 0,
      [`team:${s.teamA}`]: 0,
    });
    if (delta.kind !== "ok") throw new Error("unreachable");
    const create = delta.scopes
      .find((scope) => scope.scopeKey === "ws")!
      .ops.find((op) => op.kind === "create" && op.rootId === labelId)!;
    expect(create.rootRev).toBeLessThanOrEqual(late.row.rev as number);
    // The create op carries the same row the bootstrap returns (the client can apply either).
    expect(create.patch).toEqual(late.row);
  });

  it("bootstrapScope refuses a scope that is not warm and bad pages", async () => {
    const { s, as, bootstrap } = await feedSetup();
    const alice = as(s.alice);
    const carol = as(s.carol);
    const bad = (p: Promise<unknown>, c: string) => expect(p).rejects.toMatchObject(code(c));

    // Not warm: another team, an admin's non-member team, someone else's user scope, garbage.
    await bad(bootstrap(alice, `team:${s.teamB}`), "ACCESS_LOST");
    await bad(bootstrap(carol, `team:${s.teamB}`), "ACCESS_LOST");
    await bad(bootstrap(carol, `team:${s.teamA}`), "ACCESS_LOST");
    await bad(bootstrap(alice, `user:${s.bob.memberId}`), "ACCESS_LOST");
    await bad(bootstrap(alice, "nonsense"), "ACCESS_LOST");
    await bad(bootstrap(alice, `team:${newLogicalId()}`), "ACCESS_LOST");
    // The access check wins over a bad page.
    await bad(bootstrap(alice, `team:${s.teamB}`, { tableIndex: 99, cursor: null }), "ACCESS_LOST");

    // A warm scope with a bad tableIndex or cursor is VALIDATION.
    for (const tableIndex of [-1, 5, 9, 1.5, Number.NaN]) {
      await bad(bootstrap(alice, `team:${s.teamA}`, { tableIndex, cursor: null }), "VALIDATION");
    }
    await bad(bootstrap(alice, "ws", { tableIndex: 6, cursor: null }), "VALIDATION");
    await bad(
      bootstrap(alice, `user:${s.alice.memberId}`, { tableIndex: 2, cursor: null }),
      "VALIDATION",
    );
    await bad(bootstrap(alice, "ws", { tableIndex: 1, cursor: "not-a-cursor" }), "VALIDATION");
  });

  it("bootstrapScope returns the rows of one team, archived ones included, without lease secrets", async () => {
    const { t, s, w, as, olivia, bootstrapAll, issue } = await feedSetup();
    const alice = as(s.alice);
    const keep = await issue(olivia, s.teamA, { title: "keep" });
    const gone = await issue(olivia, s.teamA, { title: "archived" });
    await olivia.mutation(api.issues.archiveIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: gone,
    });
    await issue(olivia, s.teamB, { title: "in B" });
    await t.run(async (ctx) => {
      const row = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", keep))
        .first();
      await ctx.db.patch(row!._id, {
        lease: {
          agentId: "agent-1",
          tokenHash: "secret-hash",
          expiresAt: 5,
          runUrl: "https://x.test/run",
        },
      });
      await ctx.db.insert("externalIdentities", {
        id: newLogicalId(),
        workspaceId: s.workspaceId,
        scopeKey: "ws",
        rev: 1,
        createdAt: 1,
        updatedAt: 1,
        createdBy: SYSTEM,
        memberId: s.alice.memberId,
        provider: "github",
        externalUserId: "42",
        login: "alice-gh",
      });
    });

    const team = await bootstrapAll(alice, `team:${s.teamA}`);
    const issues = team.rows.filter((entry) => entry.table === "issues").map((entry) => entry.row);
    expect(issues.map((row) => row.id).sort()).toEqual([keep, gone].sort());
    expect(issues.find((row) => row.id === gone)).toMatchObject({ archivedAt: expect.any(Number) });
    expect(issues.find((row) => row.id === keep)!.lease).toEqual({
      agentId: "agent-1",
      expiresAt: 5,
      runUrl: "https://x.test/run",
    });
    expect(JSON.stringify(team.rows)).not.toContain("secret-hash");
    // Statuses and team members of A come with it; B's rows do not.
    expect(team.rows.filter((entry) => entry.table === "statuses")).toHaveLength(7);
    expect(team.rows.filter((entry) => entry.table === "teamMembers")).toHaveLength(3);
    expect(team.rows.every((entry) => entry.row.scopeKey === `team:${s.teamA}`)).toBe(true);

    // A provider login stays whole: the workspace may read it.
    const ws = await bootstrapAll(alice, "ws");
    expect(ws.rows.find((entry) => entry.table === "externalIdentities")!.row).toMatchObject({
      memberId: s.alice.memberId,
      provider: "github",
      externalUserId: "42",
      login: "alice-gh",
    });

    // The owner's own scope holds her changesets and their ops; it starts empty.
    const empty = await bootstrapAll(olivia, `user:${s.olivia.memberId}`);
    expect(empty.rows).toEqual([]);
    expect(empty.startSeq).toBe(0);
    const changesetId = newLogicalId();
    await olivia.mutation(api.changesets.createChangeset, {
      ...w,
      operationId: newLogicalId(),
      changesetId,
      name: "draft",
    });
    const targetId = newLogicalId();
    await olivia.mutation(api.changesets.appendChangesetOp, {
      ...w,
      operationId: newLogicalId(),
      changesetId,
      op: {
        opType: "create",
        targetKind: "issue",
        targetId,
        targetScopeKey: `team:${s.teamA}`,
        patch: { issueId: targetId, teamId: s.teamA, title: "Drafted" },
      },
    });
    const user = await bootstrapAll(olivia, `user:${s.olivia.memberId}`);
    expect(user.rows.map((entry) => entry.table)).toEqual(["changesets", "changesetOps"]);
    expect(user.rows[0]!.row).toMatchObject({ id: changesetId, opCount: 1 });
    expect(user.rows[1]!.row).toMatchObject({ changesetId, targetId });
    expect(user.startSeq).toBe(2);
  });
});

describe("fetchRoot", () => {
  it("fetchRoot answers gone, ok and VALIDATION", async () => {
    const { s, as, olivia, fetchRoot, issue, t } = await feedSetup();
    const alice = as(s.alice);
    const inB = await issue(olivia, s.teamB, { title: "B" });
    const inA = await issue(olivia, s.teamA, { title: "A" });

    // An unknown kind is VALIDATION; an unknown id and an unreadable row are both `gone`.
    await expect(fetchRoot(alice, "doc", inA)).rejects.toMatchObject(code("VALIDATION"));
    await expect(fetchRoot(alice, "invitation", inA)).rejects.toMatchObject(code("VALIDATION"));
    await expect(fetchRoot(alice, "toString", inA)).rejects.toMatchObject(code("VALIDATION"));
    expect(await fetchRoot(alice, "issue", newLogicalId())).toEqual({ kind: "gone" });
    expect(await fetchRoot(alice, "issue", inB)).toEqual({ kind: "gone" });
    // The right id under the wrong kind is gone, not a leak.
    expect(await fetchRoot(alice, "team", inA)).toEqual({ kind: "gone" });

    const ok = await fetchRoot(alice, "issue", inA);
    if (ok.kind !== "ok") throw new Error("unreachable");
    const seq = await t.run(async (ctx) => {
      const row = await ctx.db
        .query("scopeSequences")
        .withIndex("by_ws_scope", (q) =>
          q.eq("workspaceId", s.workspaceId).eq("scopeKey", `team:${s.teamA}`),
        )
        .first();
      return row!.lastSeq;
    });
    expect(ok.asOfSeq).toBe(seq);
    expect(ok.row).toMatchObject({ id: inA, title: "A", scopeKey: `team:${s.teamA}`, rev: 1 });
    expect(ok.row).not.toHaveProperty("_id");

    // The owner reads B; a member row has no email and no user id.
    expect((await fetchRoot(olivia, "issue", inB)).kind).toBe("ok");
    const member = await fetchRoot(alice, "member", s.bob.memberId);
    if (member.kind !== "ok") throw new Error("unreachable");
    expect(member.row).toMatchObject({ id: s.bob.memberId, displayName: "Bob" });
    expect(member.row).not.toHaveProperty("email");
    expect(member.row).not.toHaveProperty("userId");
    const ws = await fetchRoot(alice, "workspace", s.workspaceId);
    if (ws.kind !== "ok") throw new Error("unreachable");
    expect(ws.asOfSeq).toBeGreaterThan(0);
  });

  it("bootstrapScope does not end until the last table is done", async () => {
    const { t, s, as, bootstrap } = await feedSetup();
    const alice = as(s.alice);
    // 450 workspace projects: `projects` is the last table of `ws`, so `next` must stay set
    // after its first and second pages, then turn null on the third.
    await t.run(async (ctx) => {
      for (let i = 0; i < 450; i++) {
        await ctx.db.insert("projects", {
          id: newLogicalId(),
          workspaceId: s.workspaceId,
          scopeKey: "ws",
          rev: 1,
          createdAt: 1,
          updatedAt: 1,
          createdBy: SYSTEM,
          name: `project ${i}`,
          state: "planned",
        });
      }
    });
    const projectsIndex = 5;
    let page: { tableIndex: number; cursor: string | null } = {
      tableIndex: projectsIndex,
      cursor: null,
    };
    const sizes: number[] = [];
    const nextKinds: string[] = [];
    for (let call = 0; call < 4; call++) {
      const result = await bootstrap(alice, "ws", page);
      sizes.push(result.rows.length);
      nextKinds.push(result.next === null ? "null" : `table ${result.next.tableIndex}`);
      if (result.next === null) break;
      page = result.next;
    }
    expect(sizes).toEqual([200, 200, 50]);
    expect(nextKinds).toEqual([`table ${projectsIndex}`, `table ${projectsIndex}`, "null"]);
  });

  it("bootstrapScope refuses an empty cursor", async () => {
    const { s, as, bootstrap } = await feedSetup();
    await expect(bootstrap(as(s.alice), "ws", { tableIndex: 1, cursor: "" })).rejects.toMatchObject(
      code("VALIDATION"),
    );
  });

  it("toLogicalRow hides secrets but keeps a cleared lease", () => {
    const row = { _id: "x", _creationTime: 1, id: "i", lease: null };
    expect(toLogicalRow("issues", row)).toEqual({ id: "i", lease: null });
    const lease = { agentId: "a", tokenHash: "secret", expiresAt: 5 };
    expect(toLogicalRow("issues", { id: "i", lease })).toEqual({
      id: "i",
      lease: { agentId: "a", expiresAt: 5 },
    });
    expect(
      toLogicalRow("members", { id: "m", email: "a@b.c", userId: "u", displayName: "A" }),
    ).toEqual({
      id: "m",
      displayName: "A",
    });
  });
});
