import { newLogicalId } from "@rumik/domain/scope";
import { allIssuesPreset } from "@rumik/domain/views";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { code, feedSetup } from "./feed";

const display = { layout: "list", groupBy: "none", orderBy: "manual" } as const;

/** A seeded workspace plus helpers to write views as any seeded person. */
async function setup() {
  const f = await feedSetup();
  const { t, s, w } = f;
  type Caller = ReturnType<typeof f.as>;
  const createView = async (
    who: Caller,
    scopeKey: string,
    extra: { name?: string; filters?: unknown; display?: unknown; viewId?: string } = {},
  ) => {
    const viewId = extra.viewId ?? newLogicalId();
    const operationId = newLogicalId();
    await who.mutation(api.views.createView, {
      ...w,
      operationId,
      viewId,
      scopeKey,
      name: extra.name ?? "A view",
      filters: extra.filters ?? { v: 1 },
      display: extra.display ?? display,
    });
    return { viewId, operationId };
  };
  const teamFilters = (teamId: string, more: Record<string, unknown> = {}) => ({
    v: 1,
    teams: [teamId],
    ...more,
  });
  const ownScope = (p: { memberId: string }) => `user:${p.memberId}`;
  const viewRow = (viewId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("views")
        .withIndex("by_logical_id", (q) => q.eq("id", viewId))
        .first(),
    );
  const opsOf = async (viewId: string) =>
    (await f.operations())
      .filter((op) => op.rootId === viewId)
      .sort((a, b) => a.createdAt - b.createdAt || a.seq - b.seq);
  return { ...f, createView, teamFilters, ownScope, viewRow, opsOf, code, display, w };
}

describe("views", () => {
  it("creates a private view in the caller's own scope and a team view in a team they write", async () => {
    const { s, as, createView, viewRow, teamFilters, ownScope, opsOf } = await setup();
    const alice = as(s.alice);

    const mine = await createView(alice, ownScope(s.alice), { name: "  Mine  " });
    const row = await viewRow(mine.viewId);
    expect(row).toMatchObject({
      id: mine.viewId,
      scopeKey: ownScope(s.alice),
      name: "Mine",
      rev: 1,
      createdBy: { kind: "member", id: s.alice.memberId },
      filters: { v: 1 },
    });
    expect(row?.teamId).toBeUndefined();

    const shared = await createView(alice, `team:${s.teamA}`, {
      filters: teamFilters(s.teamA, { priority: [1] }),
    });
    expect(await viewRow(shared.viewId)).toMatchObject({
      scopeKey: `team:${s.teamA}`,
      teamId: s.teamA,
    });
    const [create] = await opsOf(shared.viewId);
    expect(create).toMatchObject({
      kind: "create",
      rootKind: "view",
      entityKind: "view",
      scopeKey: `team:${s.teamA}`,
    });
  });

  it("refuses a view in someone else's scope, in the workspace scope, or in a team the caller cannot write", async () => {
    const { s, as, w, createView, teamFilters, ownScope, code } = await setup();
    const alice = as(s.alice);
    await expect(createView(alice, ownScope(s.bob))).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(createView(alice, "ws")).rejects.toMatchObject(code("VALIDATION"));
    await expect(
      createView(alice, `team:${s.teamB}`, { filters: teamFilters(s.teamB) }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    // A non-member admin cannot write the team, as for issues.
    await expect(
      createView(as(s.carol), `team:${s.teamA}`, { filters: teamFilters(s.teamA) }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(
      alice.mutation(api.views.createView, {
        ...w,
        operationId: "not-a-uuid",
        viewId: newLogicalId(),
        scopeKey: `user:${s.alice.memberId}`,
        name: "x",
        filters: { v: 1 },
        display: { layout: "list", groupBy: "none", orderBy: "manual" },
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
  });

  it("validates name, filters and display", async () => {
    const { s, as, createView, ownScope, code } = await setup();
    const alice = as(s.alice);
    const scope = ownScope(s.alice);
    await expect(createView(alice, scope, { name: "   " })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(createView(alice, scope, { filters: { v: 1, bogus: 1 } })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(createView(alice, scope, { filters: { v: 2 } })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(
      createView(alice, scope, {
        display: { layout: "board", groupBy: "none", orderBy: "manual" },
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
    await expect(
      createView(alice, scope, {
        display: { layout: "timeline", groupBy: "none", orderBy: "manual" },
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
  });

  it("is idempotent for a retried operationId and refuses a reused viewId", async () => {
    const { s, as, w, createView, ownScope, code, t } = await setup();
    const alice = as(s.alice);
    const first = await createView(alice, ownScope(s.alice));
    await alice.mutation(api.views.createView, {
      ...w,
      operationId: first.operationId,
      viewId: first.viewId,
      scopeKey: ownScope(s.alice),
      name: "A view",
      filters: { v: 1 },
      display: { layout: "list", groupBy: "none", orderBy: "manual" },
    });
    const rows = await t.run((ctx) => ctx.db.query("views").collect());
    expect(rows.filter((row) => row.id === first.viewId)).toHaveLength(1);
    await expect(
      createView(alice, ownScope(s.alice), { viewId: first.viewId }),
    ).rejects.toMatchObject(code("CONFLICT"));
  });

  describe("AC1 visibility", () => {
    it("a private view never reaches another member, admins included; a team view reaches its team", async () => {
      const { s, as, w, createView, teamFilters, ownScope, fetchRoot, pull, heads } = await setup();
      const alice = as(s.alice);
      const priv = await createView(alice, ownScope(s.alice), { name: "Private" });
      const shared = await createView(alice, `team:${s.teamA}`, {
        name: "Shared",
        filters: teamFilters(s.teamA),
      });

      // The feed: nobody else warms Alice's user scope, and fetchRoot hides the row.
      for (const other of [s.olivia, s.bob, s.carol]) {
        const who = as(other);
        expect(await fetchRoot(who, "view", priv.viewId)).toEqual({ kind: "gone" });
        const head = await heads(who);
        expect(Object.keys(head.heads)).not.toContain(ownScope(s.alice));
        await expect(
          pull(who, head.accessVersion, { [ownScope(s.alice)]: 0 }),
        ).resolves.toMatchObject({ kind: "reconcile" });
      }
      expect(await fetchRoot(alice, "view", priv.viewId)).toMatchObject({ kind: "ok" });

      // listTeamViews: a team's readers see the team view and never a private one.
      const names = async (who: { memberId: string; identity: never } | any, teamId: string) =>
        (await as(who).query(api.views.listTeamViews, { ...w, teamId })).map((v) => v.name);
      expect(await names(s.bob, s.teamA)).toEqual(["Shared"]);
      expect(await names(s.olivia, s.teamA)).toEqual(["Shared"]);
      // An admin reads a team they have not joined, read-only.
      expect(await names(s.carol, s.teamA)).toEqual(["Shared"]);
      expect(await fetchRoot(as(s.carol), "view", shared.viewId)).toMatchObject({ kind: "ok" });
      expect(await fetchRoot(as(s.bob), "view", shared.viewId)).toMatchObject({ kind: "ok" });
    });

    it("listTeamViews is NOT_FOUND for a team the caller cannot read and omits archived views", async () => {
      const { s, as, w, createView, teamFilters, code } = await setup();
      const bob = as(s.bob);
      const { viewId } = await createView(bob, `team:${s.teamB}`, {
        filters: teamFilters(s.teamB),
      });
      await expect(
        as(s.alice).query(api.views.listTeamViews, { ...w, teamId: s.teamB }),
      ).rejects.toMatchObject(code("NOT_FOUND"));
      await expect(
        as(s.alice).query(api.views.listTeamViews, { ...w, teamId: newLogicalId() }),
      ).rejects.toMatchObject(code("NOT_FOUND"));
      expect(await bob.query(api.views.listTeamViews, { ...w, teamId: s.teamB })).toHaveLength(1);
      await bob.mutation(api.views.archiveView, { ...w, operationId: newLogicalId(), viewId });
      expect(await bob.query(api.views.listTeamViews, { ...w, teamId: s.teamB })).toHaveLength(0);
    });
  });

  describe("AC2 team filters are validated against the team", () => {
    async function foreign() {
      const ctx = await setup();
      const { s, as, w, t } = ctx;
      const olivia = as(s.olivia);
      const statusB = await t.run(
        async (c) =>
          (
            await c.db
              .query("statuses")
              .withIndex("by_ws_team", (q) =>
                q.eq("workspaceId", s.workspaceId).eq("teamId", s.teamB),
              )
              .first()
          )?.id,
      );
      const labelB = await olivia.mutation(api.labels.createLabel, {
        ...w,
        operationId: newLogicalId(),
        scopeKey: `team:${s.teamB}`,
        name: "b only",
        color: "#123456",
      });
      const labelWs = await olivia.mutation(api.labels.createLabel, {
        ...w,
        operationId: newLogicalId(),
        scopeKey: "ws",
        name: "everywhere",
        color: "#654321",
      });
      const projectB = await olivia.mutation(api.projects.createProject, {
        ...w,
        operationId: newLogicalId(),
        scopeKey: `team:${s.teamB}`,
        name: "B project",
      });
      const statusA = await t.run(
        async (c) =>
          (
            await c.db
              .query("statuses")
              .withIndex("by_ws_team", (q) =>
                q.eq("workspaceId", s.workspaceId).eq("teamId", s.teamA),
              )
              .first()
          )?.id,
      );
      return { ...ctx, statusA: statusA!, statusB: statusB!, labelB, labelWs, projectB };
    }
    const idOf = (value: unknown) =>
      typeof value === "string"
        ? value
        : ((value as { labelId?: string; projectId?: string }).labelId ??
          (value as { projectId: string }).projectId);

    it("rejects another team, a foreign status, label, project or unknown assignee on create", async () => {
      const f = await foreign();
      const { s, as, createView, teamFilters, code, statusB, labelB, projectB, labelWs, statusA } =
        f;
      const alice = as(s.alice);
      const scope = `team:${s.teamA}`;
      const bad = (filters: unknown) =>
        expect(createView(alice, scope, { filters })).rejects.toMatchObject(code("VALIDATION"));
      await bad({ v: 1 }); // a team view must name its team
      await bad({ v: 1, teams: [s.teamB] });
      await bad({ v: 1, teams: [s.teamA, s.teamB] });
      await bad(teamFilters(s.teamA, { statusIds: [statusB] }));
      await bad(teamFilters(s.teamA, { labels: [idOf(labelB)] }));
      await bad(teamFilters(s.teamA, { project: [idOf(projectB)] }));
      await bad(teamFilters(s.teamA, { assignee: [newLogicalId()] }));
      // Valid ids and tokens pass: the team's own status, a ws label, `me` and `none`.
      await createView(alice, scope, {
        filters: teamFilters(s.teamA, {
          statusIds: [statusA],
          labels: [idOf(labelWs)],
          assignee: ["me", "none", s.bob.memberId],
          project: ["none"],
        }),
      });
    });

    it("rejects the same filters on update and on a move to a team", async () => {
      const f = await foreign();
      const { s, as, w, createView, teamFilters, code, statusB, ownScope } = f;
      const alice = as(s.alice);
      const { viewId } = await createView(alice, `team:${s.teamA}`, {
        filters: teamFilters(s.teamA),
      });
      await expect(
        alice.mutation(api.views.updateView, {
          ...w,
          operationId: newLogicalId(),
          viewId,
          filters: teamFilters(s.teamA, { statusIds: [statusB] }),
        }),
      ).rejects.toMatchObject(code("VALIDATION"));

      // A private view with a foreign status is fine privately but not in a team.
      const priv = await createView(alice, ownScope(s.alice), {
        filters: { v: 1, statusIds: [statusB] },
      });
      await expect(
        alice.mutation(api.views.moveView, {
          ...w,
          operationId: newLogicalId(),
          viewId: priv.viewId,
          toScopeKey: `team:${s.teamA}`,
        }),
      ).rejects.toMatchObject(code("VALIDATION"));
    });
  });

  describe("update and archive", () => {
    it("updates the changed fields and bumps rev; a no-op writes nothing", async () => {
      const { s, as, w, createView, ownScope, viewRow, opsOf } = await setup();
      const alice = as(s.alice);
      const { viewId } = await createView(alice, ownScope(s.alice));
      const operationId = newLogicalId();
      await alice.mutation(api.views.updateView, {
        ...w,
        operationId,
        viewId,
        name: "Renamed",
        filters: { v: 1, priority: [1] },
      });
      expect(await viewRow(viewId)).toMatchObject({
        name: "Renamed",
        rev: 2,
        filters: { v: 1, priority: [1] },
      });
      const ops = await opsOf(viewId);
      expect(ops.at(-1)).toMatchObject({
        kind: "update",
        rootRev: 2,
        patch: { name: "Renamed", filters: { v: 1, priority: [1] } },
      });
      // Same call again: a replay. Same values under a new id: nothing to write.
      await alice.mutation(api.views.updateView, { ...w, operationId, viewId, name: "Renamed" });
      await alice.mutation(api.views.updateView, {
        ...w,
        operationId: newLogicalId(),
        viewId,
        name: "Renamed",
      });
      expect((await viewRow(viewId))?.rev).toBe(2);
      expect(await opsOf(viewId)).toHaveLength(2);
    });

    it("only the owner touches a private view (it is not even visible to others)", async () => {
      const { s, as, w, createView, ownScope, code } = await setup();
      const { viewId } = await createView(as(s.alice), ownScope(s.alice));
      for (const other of [s.bob, s.olivia, s.carol]) {
        await expect(
          as(other).mutation(api.views.updateView, {
            ...w,
            operationId: newLogicalId(),
            viewId,
            name: "stolen",
          }),
        ).rejects.toMatchObject(code("NOT_FOUND"));
        await expect(
          as(other).mutation(api.views.archiveView, { ...w, operationId: newLogicalId(), viewId }),
        ).rejects.toMatchObject(code("NOT_FOUND"));
      }
    });

    it("a team view is edited and archived by its creator, a lead or an admin with team write access", async () => {
      const { s, as, w, createView, teamFilters, code, viewRow } = await setup();
      // Olivia leads team A; Alice and Bob are plain members; Carol is an admin outside the team.
      await as(s.olivia).mutation(api.teams.setTeamMemberRole, {
        workspaceId: s.workspaceId,
        teamId: s.teamA,
        memberId: s.olivia.memberId,
        role: "lead",
      });
      const rename = (who: typeof s.alice, viewId: string, name: string) =>
        as(who).mutation(api.views.updateView, { ...w, operationId: newLogicalId(), viewId, name });
      const { viewId } = await createView(as(s.alice), `team:${s.teamA}`, {
        filters: teamFilters(s.teamA),
      });
      await rename(s.alice, viewId, "by creator");
      await rename(s.olivia, viewId, "by lead");
      await expect(rename(s.bob, viewId, "by a peer")).rejects.toMatchObject(code("FORBIDDEN"));
      // An admin outside the team has no write access to it.
      await expect(rename(s.carol, viewId, "by admin")).rejects.toMatchObject(code("FORBIDDEN"));
      expect((await viewRow(viewId))?.name).toBe("by lead");

      await expect(
        as(s.bob).mutation(api.views.archiveView, { ...w, operationId: newLogicalId(), viewId }),
      ).rejects.toMatchObject(code("FORBIDDEN"));
      await as(s.olivia).mutation(api.views.archiveView, {
        ...w,
        operationId: newLogicalId(),
        viewId,
      });
      expect((await viewRow(viewId))?.archivedAt).toEqual(expect.any(Number));
    });

    it("an admin who is also a team member edits a team view", async () => {
      const { s, as, w, createView, teamFilters, viewRow } = await setup();
      await as(s.olivia).mutation(api.teams.addTeamMember, {
        workspaceId: s.workspaceId,
        teamId: s.teamB,
        memberId: s.carol.memberId,
      });
      const { viewId } = await createView(as(s.bob), `team:${s.teamB}`, {
        filters: teamFilters(s.teamB),
      });
      await as(s.carol).mutation(api.views.updateView, {
        ...w,
        operationId: newLogicalId(),
        viewId,
        name: "by admin member",
      });
      expect((await viewRow(viewId))?.name).toBe("by admin member");
    });

    it("archiving writes an archive operation and is idempotent; an archived view cannot be edited or moved", async () => {
      const { s, as, w, createView, ownScope, opsOf, code, viewRow } = await setup();
      const alice = as(s.alice);
      const { viewId } = await createView(alice, ownScope(s.alice));
      const operationId = newLogicalId();
      await alice.mutation(api.views.archiveView, { ...w, operationId, viewId });
      await alice.mutation(api.views.archiveView, { ...w, operationId, viewId });
      await alice.mutation(api.views.archiveView, { ...w, operationId: newLogicalId(), viewId });
      expect(await opsOf(viewId)).toHaveLength(2);
      expect((await opsOf(viewId)).at(-1)).toMatchObject({
        kind: "archive",
        rootRev: 2,
        patch: { archivedAt: expect.any(Number) },
      });
      expect((await viewRow(viewId))?.rev).toBe(2);
      await expect(
        alice.mutation(api.views.updateView, {
          ...w,
          operationId: newLogicalId(),
          viewId,
          name: "again",
        }),
      ).rejects.toMatchObject(code("CONFLICT"));
      await expect(
        alice.mutation(api.views.moveView, {
          ...w,
          operationId: newLogicalId(),
          viewId,
          toScopeKey: `team:${s.teamA}`,
        }),
      ).rejects.toMatchObject(code("CONFLICT"));
    });
  });

  describe("AC6 a view from a newer build", () => {
    it("cannot be edited or moved, but can be archived", async () => {
      const { s, as, w, ownScope, t, code, viewRow } = await setup();
      const viewId = newLogicalId();
      await t.run((ctx) =>
        ctx.db.insert("views", {
          id: viewId,
          workspaceId: s.workspaceId,
          scopeKey: ownScope(s.alice),
          rev: 1,
          createdAt: 1,
          updatedAt: 1,
          createdBy: { kind: "member", id: s.alice.memberId },
          name: "From the future",
          filters: { v: 2, somethingNew: ["x"] },
          display: { layout: "list", groupBy: "none", orderBy: "manual" },
        }),
      );
      const alice = as(s.alice);
      await expect(
        alice.mutation(api.views.updateView, {
          ...w,
          operationId: newLogicalId(),
          viewId,
          name: "edit",
        }),
      ).rejects.toMatchObject(code("CONFLICT"));
      await expect(
        alice.mutation(api.views.moveView, {
          ...w,
          operationId: newLogicalId(),
          viewId,
          toScopeKey: `team:${s.teamA}`,
        }),
      ).rejects.toMatchObject(code("CONFLICT"));
      await alice.mutation(api.views.archiveView, { ...w, operationId: newLogicalId(), viewId });
      expect((await viewRow(viewId))?.archivedAt).toEqual(expect.any(Number));
    });
  });

  describe("AC3 and AC4 moving a view between scopes", () => {
    it("the creator moves a private view into a team and back; one exit and one enter each time", async () => {
      const { s, as, w, createView, teamFilters, ownScope, opsOf, viewRow } = await setup();
      const alice = as(s.alice);
      const { viewId } = await createView(alice, ownScope(s.alice), {
        filters: teamFilters(s.teamA),
      });
      const toTeam = newLogicalId();
      await alice.mutation(api.views.moveView, {
        ...w,
        operationId: toTeam,
        viewId,
        toScopeKey: `team:${s.teamA}`,
      });
      expect(await viewRow(viewId)).toMatchObject({
        scopeKey: `team:${s.teamA}`,
        teamId: s.teamA,
        rev: 2,
      });
      let ops = (await opsOf(viewId)).slice(1);
      expect(ops).toHaveLength(2);
      const exit = ops.find((op) => op.kind === "exit")!;
      const enter = ops.find((op) => op.kind === "enter")!;
      expect(exit).toMatchObject({
        scopeKey: ownScope(s.alice),
        fromScopeKey: ownScope(s.alice),
        rootRev: 2,
      });
      expect(enter).toMatchObject({
        operationId: toTeam,
        scopeKey: `team:${s.teamA}`,
        fromScopeKey: ownScope(s.alice),
        rootRev: 2,
      });
      expect(enter.patch).toMatchObject({ id: viewId, name: "A view", teamId: s.teamA });
      expect(enter.patch).not.toHaveProperty("_id");

      // A retry of the same call writes nothing more.
      await alice.mutation(api.views.moveView, {
        ...w,
        operationId: toTeam,
        viewId,
        toScopeKey: `team:${s.teamA}`,
      });
      expect(await opsOf(viewId)).toHaveLength(3);

      // Back to private: the team id goes with the scope.
      await alice.mutation(api.views.moveView, {
        ...w,
        operationId: newLogicalId(),
        viewId,
        toScopeKey: ownScope(s.alice),
      });
      const back = await viewRow(viewId);
      expect(back).toMatchObject({ scopeKey: ownScope(s.alice), rev: 3 });
      expect(back?.teamId).toBeUndefined();
      ops = (await opsOf(viewId)).slice(3);
      expect(ops.map((op) => op.kind).sort()).toEqual(["enter", "exit"]);
      expect(ops.find((op) => op.kind === "enter")!.patch).not.toHaveProperty("teamId");
    });

    it("another member's move, lead and admin included, is FORBIDDEN; a creator cannot move into a team they cannot write", async () => {
      const { s, as, w, createView, teamFilters, ownScope, code } = await setup();
      await as(s.olivia).mutation(api.teams.setTeamMemberRole, {
        workspaceId: s.workspaceId,
        teamId: s.teamA,
        memberId: s.olivia.memberId,
        role: "lead",
      });
      const { viewId } = await createView(as(s.alice), `team:${s.teamA}`, {
        filters: teamFilters(s.teamA),
      });
      for (const mover of [s.olivia, s.bob, s.carol]) {
        await expect(
          as(mover).mutation(api.views.moveView, {
            ...w,
            operationId: newLogicalId(),
            viewId,
            toScopeKey: ownScope(mover),
          }),
        ).rejects.toMatchObject(code("FORBIDDEN"));
      }
      // The creator may not drop a view into a scope that is not theirs or into a team they cannot write.
      await expect(
        as(s.alice).mutation(api.views.moveView, {
          ...w,
          operationId: newLogicalId(),
          viewId,
          toScopeKey: ownScope(s.bob),
        }),
      ).rejects.toMatchObject(code("FORBIDDEN"));
      await expect(
        as(s.alice).mutation(api.views.moveView, {
          ...w,
          operationId: newLogicalId(),
          viewId,
          toScopeKey: `team:${s.teamB}`,
        }),
      ).rejects.toMatchObject(code("FORBIDDEN"));
      await expect(
        as(s.alice).mutation(api.views.moveView, {
          ...w,
          operationId: newLogicalId(),
          viewId,
          toScopeKey: `team:${s.teamA}`,
        }),
      ).rejects.toMatchObject(code("VALIDATION"));
      await expect(
        as(s.alice).mutation(api.views.moveView, {
          ...w,
          operationId: newLogicalId(),
          viewId,
          toScopeKey: "ws",
        }),
      ).rejects.toMatchObject(code("VALIDATION"));
    });
  });
});
