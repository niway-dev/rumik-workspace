import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { identityFor, newTest, type TestConvex } from "./helpers";

const OLIVIA = identityFor("Olivia@Example.com");

const validArgs = {
  name: "Rumik Studio",
  slug: "rumik",
  issuePrefix: "RMK",
  timezone: "UTC",
  displayName: "Olivia",
  firstTeam: { name: "Team A", key: "TMA" },
};

type Args = typeof validArgs;

function create(t: TestConvex, overrides: Partial<Args> = {}) {
  return t.withIdentity(OLIVIA).mutation(api.workspaces.createWorkspace, {
    ...validArgs,
    ...overrides,
  });
}

describe("createWorkspace", () => {
  it("createWorkspace creates the owner and the first team", async () => {
    const t = newTest();
    const { workspaceId, slug } = await create(t);
    expect(slug).toBe("rumik");

    const rows = await t.run(async (ctx) => ({
      workspaces: await ctx.db.query("workspaces").collect(),
      counters: await ctx.db.query("issueCounters").collect(),
      members: await ctx.db.query("members").collect(),
      teams: await ctx.db.query("teams").collect(),
      teamMembers: await ctx.db.query("teamMembers").collect(),
      operations: await ctx.db.query("operations").collect(),
    }));

    expect(rows.workspaces).toHaveLength(1);
    expect(rows.workspaces[0]).toMatchObject({
      id: workspaceId,
      workspaceId,
      scopeKey: "ws",
      rev: 1,
      name: "Rumik Studio",
      slug: "rumik",
      issuePrefix: "RMK",
      previousPrefixes: [],
      timezone: "UTC",
    });
    expect(rows.counters).toMatchObject([{ workspaceId, next: 1 }]);

    expect(rows.members).toHaveLength(1);
    const member = rows.members[0];
    expect(member).toMatchObject({
      workspaceId,
      role: "owner",
      status: "active",
      accessVersion: 1,
      displayName: "Olivia",
      email: "olivia@example.com",
      userId: OLIVIA.tokenIdentifier,
    });

    expect(rows.teams).toHaveLength(1);
    const team = rows.teams[0];
    expect(team).toMatchObject({ workspaceId, name: "Team A", key: "TMA", scopeKey: "ws" });

    expect(rows.teamMembers).toHaveLength(1);
    const teamMember = rows.teamMembers[0];
    expect(teamMember).toMatchObject({
      workspaceId,
      teamId: team.id,
      memberId: member.id,
      role: "lead",
      scopeKey: `team:${team.id}`,
    });

    // 3 roots + the 7 default statuses of the first team (issue 11).
    expect(rows.operations).toHaveLength(10);
    expect(rows.operations.filter((o) => o.rootKind === "status")).toHaveLength(7);
    const ops = rows.operations
      .filter((o) => o.rootKind !== "status")
      .toSorted((a, b) => a.rootKind.localeCompare(b.rootKind));
    expect(ops.map((o) => [o.rootKind, o.scopeKey, o.kind, o.rootId, o.rootRev])).toEqual([
      ["member", "ws", "create", member.id, 1],
      ["team", "ws", "create", team.id, 1],
      ["teamMember", `team:${team.id}`, "create", teamMember.id, 1],
    ]);
    for (const op of ops) {
      expect(op.actor).toEqual({ kind: "member", id: member.id });
      expect(op.workspaceId).toBe(workspaceId);
      expect(op.source).toBe("app");
    }
    const memberOp = ops.find((o) => o.rootKind === "member");
    expect(memberOp?.patch).not.toHaveProperty("email");
    expect(memberOp?.patch).not.toHaveProperty("userId");
    expect(memberOp?.patch).toMatchObject({ role: "owner", displayName: "Olivia" });
    expect(new Set(ops.map((o) => o.operationId)).size).toBe(3);
  });

  it("createWorkspace refuses a taken slug with CONFLICT", async () => {
    const t = newTest();
    await create(t);
    await expect(
      t.withIdentity(identityFor("bob@example.com")).mutation(api.workspaces.createWorkspace, {
        ...validArgs,
        firstTeam: { name: "B", key: "BB" },
      }),
    ).rejects.toMatchObject({ data: { code: "CONFLICT" } });
    const count = await t.run(async (ctx) => (await ctx.db.query("workspaces").collect()).length);
    expect(count).toBe(1);
  });

  it("createWorkspace refuses each invalid field with VALIDATION", async () => {
    const invalid: Partial<Args>[] = [
      { name: "   " },
      { name: "x".repeat(81) },
      { slug: "ab" },
      { slug: "Has-Upper" },
      { slug: "a".repeat(33) },
      { issuePrefix: "R" },
      { issuePrefix: "rmk" },
      { issuePrefix: "ABCDEF" },
      { timezone: "Mars/Base" },
      { displayName: "  " },
      { displayName: "x".repeat(81) },
      { firstTeam: { name: "", key: "TMA" } },
      { firstTeam: { name: "Team", key: "tma" } },
      { firstTeam: { name: "Team", key: "T" } },
    ];
    for (const overrides of invalid) {
      const t = newTest();
      await expect(create(t, overrides), JSON.stringify(overrides)).rejects.toMatchObject({
        data: { code: "VALIDATION" },
      });
      const count = await t.run(async (ctx) => (await ctx.db.query("workspaces").collect()).length);
      expect(count).toBe(0);
    }
  });

  it("createWorkspace requires a verified identity", async () => {
    const t = newTest();
    await expect(t.mutation(api.workspaces.createWorkspace, validArgs)).rejects.toMatchObject({
      data: { code: "UNAUTHENTICATED" },
    });
  });
});

describe("listMyWorkspaces, getWorkspace and updateWorkspace", () => {
  it("listMyWorkspaces lists only the caller's active memberships", async () => {
    const t = newTest();
    const { workspaceId } = await create(t);
    await t.withIdentity(identityFor("bob@example.com")).mutation(api.workspaces.createWorkspace, {
      ...validArgs,
      name: "Alpha",
      slug: "alpha",
      displayName: "Bob",
    });
    const mine = await t.withIdentity(OLIVIA).query(api.workspaces.listMyWorkspaces, {});
    expect(mine).toEqual([{ workspaceId, name: "Rumik Studio", slug: "rumik", role: "owner" }]);
  });

  it("getWorkspace returns the workspace and the caller's member", async () => {
    const t = newTest();
    const { workspaceId } = await create(t);
    const result = await t.withIdentity(OLIVIA).query(api.workspaces.getWorkspace, { workspaceId });
    expect(result).toMatchObject({
      workspaceId,
      name: "Rumik Studio",
      slug: "rumik",
      issuePrefix: "RMK",
      timezone: "UTC",
      me: { role: "owner", accessVersion: 1, displayName: "Olivia" },
    });
  });

  it("updateWorkspace patches name and timezone, writes one operation and skips no-ops", async () => {
    const t = newTest();
    const { workspaceId } = await create(t);
    const as = t.withIdentity(OLIVIA);
    const opCount = () => t.run(async (ctx) => (await ctx.db.query("operations").collect()).length);

    await as.mutation(api.workspaces.updateWorkspace, { workspaceId, name: "Renamed" });
    expect(await opCount()).toBe(11);
    const op = await t.run(async (ctx) =>
      (await ctx.db.query("operations").collect()).find((o) => o.rootKind === "workspace"),
    );
    expect(op).toMatchObject({
      kind: "update",
      scopeKey: "ws",
      rootId: workspaceId,
      rootRev: 2,
      patch: { name: "Renamed" },
    });

    await as.mutation(api.workspaces.updateWorkspace, { workspaceId, name: "Renamed" });
    expect(await opCount()).toBe(11);

    await expect(
      as.mutation(api.workspaces.updateWorkspace, { workspaceId, timezone: "Mars/Base" }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });
    await expect(
      as.mutation(api.workspaces.updateWorkspace, { workspaceId, name: " " }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });
  });

  it("updateWorkspace refuses a plain member", async () => {
    const t = newTest();
    const { workspaceId } = await create(t);
    const bob = identityFor("bob@example.com");
    await t.run(async (ctx) => {
      await ctx.db.insert("members", {
        id: "01900000-0000-7000-8000-0000000000b0",
        workspaceId,
        scopeKey: "ws",
        rev: 1,
        createdAt: 0,
        updatedAt: 0,
        createdBy: { kind: "system", id: "system" },
        userId: bob.tokenIdentifier,
        email: bob.email,
        role: "member",
        status: "active",
        accessVersion: 1,
        displayName: "Bob",
      });
    });
    await expect(
      t.withIdentity(bob).mutation(api.workspaces.updateWorkspace, { workspaceId, name: "Nope" }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  });
});

describe("branchNameTemplate", () => {
  it("is absent by default, set by an admin, synced as an operation and cleared with null", async () => {
    const t = newTest();
    const { workspaceId } = await create(t);
    const as = t.withIdentity(OLIVIA);
    const read = () => as.query(api.workspaces.getWorkspace, { workspaceId });
    const wsOps = () =>
      t.run(async (ctx) =>
        (await ctx.db.query("operations").collect()).filter((o) => o.rootKind === "workspace"),
      );

    expect((await read()).branchNameTemplate).toBeNull();

    await as.mutation(api.workspaces.updateWorkspace, {
      workspaceId,
      branchNameTemplate: "{team}/{KEY}-{slug}",
    });
    expect((await read()).branchNameTemplate).toBe("{team}/{KEY}-{slug}");
    const ops = await wsOps();
    expect(ops.at(-1)).toMatchObject({
      kind: "update",
      scopeKey: "ws",
      patch: { branchNameTemplate: "{team}/{KEY}-{slug}" },
    });

    // Same value again: no new operation.
    const before = (await wsOps()).length;
    await as.mutation(api.workspaces.updateWorkspace, {
      workspaceId,
      branchNameTemplate: "{team}/{KEY}-{slug}",
    });
    expect((await wsOps()).length).toBe(before);

    await as.mutation(api.workspaces.updateWorkspace, { workspaceId, branchNameTemplate: null });
    expect((await read()).branchNameTemplate).toBeNull();
    expect((await wsOps()).at(-1)).toMatchObject({ patch: { branchNameTemplate: null } });
    const stored = await t.run(async (ctx) => (await ctx.db.query("workspaces").first())!);
    expect("branchNameTemplate" in stored).toBe(false);
  });

  it.each([
    ["{type}/{slug}", "{key}"],
    ["", "1 to"],
    ["{key}-{unknown}", "Unknown placeholder"],
    ["{key} {slug}", "letters"],
    ["{key}-{slug}-{slug}", "once"],
  ])("updateWorkspace rejects the template %j", async (template, message) => {
    const t = newTest();
    const { workspaceId } = await create(t);
    const as = t.withIdentity(OLIVIA);
    const error = await as
      .mutation(api.workspaces.updateWorkspace, { workspaceId, branchNameTemplate: template })
      .catch((e: unknown) => e);
    expect(error).toMatchObject({ data: { code: "VALIDATION", field: "branchNameTemplate" } });
    expect(JSON.stringify((error as { data: unknown }).data)).toContain(message);
  });

  it("a plain member cannot change the template", async () => {
    const t = newTest();
    const { workspaceId } = await create(t);
    const bob = identityFor("bob@example.com");
    await t.run(async (ctx) => {
      await ctx.db.insert("members", {
        id: "01900000-0000-7000-8000-0000000000b1",
        workspaceId,
        scopeKey: "ws",
        rev: 1,
        createdAt: 0,
        updatedAt: 0,
        createdBy: { kind: "system", id: "system" },
        userId: bob.tokenIdentifier,
        email: bob.email,
        role: "member",
        status: "active",
        accessVersion: 1,
        displayName: "Bob",
      });
    });
    await expect(
      t
        .withIdentity(bob)
        .mutation(api.workspaces.updateWorkspace, { workspaceId, branchNameTemplate: "{key}" }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
  });
});
