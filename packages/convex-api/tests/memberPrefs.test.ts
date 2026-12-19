import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { BOOTSTRAP_TABLES, ROOT_KINDS } from "../convex/lib/rootKinds";
import { code, feedSetup } from "./feed";

async function setup() {
  const f = await feedSetup();
  const { s, w, t, as } = f;
  const prefsOf = (memberId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("memberPrefs")
        .withIndex("by_ws_member", (q) =>
          q.eq("workspaceId", s.workspaceId).eq("memberId", memberId),
        )
        .collect(),
    );
  const write = (who: typeof s.alice, args: Record<string, unknown> = {}, operationId?: string) =>
    as(who).mutation(api.memberPrefs.updateMemberPrefs, {
      ...w,
      operationId: operationId ?? newLogicalId(),
      ...args,
    });
  return { ...f, prefsOf, write };
}

describe("AC5 root kinds and bootstrap tables", () => {
  it("registers views and memberPrefs as root kinds and bootstraps them from the right scopes", () => {
    expect(ROOT_KINDS.view.table).toBe("views");
    expect(ROOT_KINDS.memberPrefs.table).toBe("memberPrefs");
    expect(BOOTSTRAP_TABLES.user).toEqual(expect.arrayContaining(["views", "memberPrefs"]));
    expect(BOOTSTRAP_TABLES.team).toContain("views");
    expect(BOOTSTRAP_TABLES.ws).not.toContain("views");
    expect(BOOTSTRAP_TABLES.ws).not.toContain("memberPrefs");
  });

  it("bootstrapScope returns a member's views and prefs from their user scope, and a team's views from the team", async () => {
    const { s, as, w, bootstrapAll, createViewFor } = await setupWithViews();
    const alice = as(s.alice);
    await alice.mutation(api.memberPrefs.updateMemberPrefs, {
      ...w,
      operationId: newLogicalId(),
      weekStartsOn: 7,
    });
    await createViewFor(alice, `user:${s.alice.memberId}`, "Mine");
    await createViewFor(alice, `team:${s.teamA}`, "Shared", { teams: [s.teamA] });

    const user = await bootstrapAll(alice, `user:${s.alice.memberId}`);
    expect(user.rows.map((r) => r.table).sort()).toEqual(["memberPrefs", "views"]);
    expect(user.rows.find((r) => r.table === "views")!.row).not.toHaveProperty("_id");
    const team = await bootstrapAll(alice, `team:${s.teamA}`);
    expect(team.rows.filter((r) => r.table === "views").map((r) => r.row.name)).toEqual(["Shared"]);
    // A teammate bootstraps the team view but not Alice's private one or prefs.
    const bobTeam = await bootstrapAll(as(s.bob), `team:${s.teamA}`);
    expect(bobTeam.rows.filter((r) => r.table === "views")).toHaveLength(1);
  });
});

async function setupWithViews() {
  const f = await feedSetup();
  const createViewFor = (
    who: ReturnType<typeof f.as>,
    scopeKey: string,
    name: string,
    filters: Record<string, unknown> = {},
  ) =>
    who.mutation(api.views.createView, {
      ...f.w,
      operationId: newLogicalId(),
      viewId: newLogicalId(),
      scopeKey,
      name,
      filters: { v: 1, ...filters },
      display: { layout: "list", groupBy: "none", orderBy: "manual" },
    });
  return { ...f, createViewFor };
}

describe("memberPrefs", () => {
  it("AC7: the first write inserts one row whose id is the member id; later writes patch it", async () => {
    const { s, write, prefsOf, operations } = await setup();
    await write(s.alice, {
      timezone: "America/Lima",
      weekStartsOn: 7,
      autoStartOnBranchCopy: true,
    });
    let rows = await prefsOf(s.alice.memberId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: s.alice.memberId,
      memberId: s.alice.memberId,
      scopeKey: `user:${s.alice.memberId}`,
      rev: 1,
      timezone: "America/Lima",
      weekStartsOn: 7,
      autoStartOnBranchCopy: true,
      pins: [],
      defaultViewsByTeam: {},
      createdBy: { kind: "member", id: s.alice.memberId },
    });

    await write(s.alice, { weekStartsOn: 1 });
    rows = await prefsOf(s.alice.memberId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ rev: 2, weekStartsOn: 1, timezone: "America/Lima" });
    const ops = (await operations()).filter(
      (op) => op.rootKind === "memberPrefs" && op.rootId === s.alice.memberId,
    );
    expect(ops.map((op) => op.kind)).toEqual(["create", "update"]);
    expect(ops[1]).toMatchObject({
      rootKind: "memberPrefs",
      entityKind: "memberPrefs",
      scopeKey: `user:${s.alice.memberId}`,
      rootRev: 2,
      patch: { weekStartsOn: 1 },
    });
  });

  it("AC7: two devices writing for the first time at once leave one row", async () => {
    const { s, write, prefsOf } = await setup();
    await Promise.all([
      write(s.alice, { timezone: "Asia/Tokyo" }),
      write(s.alice, { weekStartsOn: 3 }),
      write(s.alice, { autoStartOnBranchCopy: false }),
    ]);
    const rows = await prefsOf(s.alice.memberId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: s.alice.memberId,
      timezone: "Asia/Tokyo",
      weekStartsOn: 3,
      autoStartOnBranchCopy: false,
    });
  });

  it("is idempotent for a retried operationId, refuses another call's id, and ignores a no-op", async () => {
    const { s, write, prefsOf, operations } = await setup();
    const first = newLogicalId();
    await write(s.alice, { weekStartsOn: 2 }, first);
    await write(s.alice, { weekStartsOn: 2 }, first); // retry of the create
    await write(s.alice, { weekStartsOn: 2 }); // nothing changes
    await write(s.alice, { weekStartsOn: 4 }, first).catch(() => undefined);
    expect((await prefsOf(s.alice.memberId))[0]).toMatchObject({ rev: 1, weekStartsOn: 2 });
    expect(
      (await operations()).filter(
        (op) => op.rootKind === "memberPrefs" && op.rootId === s.alice.memberId,
      ),
    ).toHaveLength(1);
    // Another member reusing the id is a conflict, not a replay.
    await expect(write(s.bob, { weekStartsOn: 5 }, first)).rejects.toMatchObject(code("CONFLICT"));
  });

  it("clears timezone and week start with null", async () => {
    const { s, write, prefsOf, operations } = await setup();
    await write(s.alice, { timezone: "Europe/Madrid", weekStartsOn: 6 });
    await write(s.alice, { timezone: null, weekStartsOn: null });
    const [row] = await prefsOf(s.alice.memberId);
    expect(row?.timezone).toBeUndefined();
    expect(row?.weekStartsOn).toBeUndefined();
    const ops = (await operations()).filter(
      (op) => op.rootKind === "memberPrefs" && op.rootId === s.alice.memberId,
    );
    expect(ops.at(-1)?.patch).toEqual({ timezone: null, weekStartsOn: null });
  });

  it("validates the zone, the week start and the pins", async () => {
    const { s, write } = await setup();
    const view = newLogicalId();
    await expect(write(s.alice, { timezone: "Not/AZone" })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    for (const weekStartsOn of [0, 8, 1.5]) {
      await expect(write(s.alice, { weekStartsOn })).rejects.toMatchObject(code("VALIDATION"));
    }
    await expect(write(s.alice, { pins: [{ kind: "nope" }] })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(
      write(s.alice, {
        pins: [
          { kind: "view", id: view },
          { kind: "view", id: view },
        ],
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
    await expect(
      write(s.alice, {
        pins: Array.from({ length: 51 }, () => ({ kind: "view", id: newLogicalId() })),
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
    await expect(
      write(s.alice, { defaultViewsByTeam: { [s.teamA]: { kind: "team", teamId: s.teamA } } }),
    ).rejects.toMatchObject(code("VALIDATION"));
    await expect(write(s.alice, {}, "not-a-uuid")).rejects.toMatchObject(code("VALIDATION"));
  });

  it("replaces pins whole and merges defaultViewsByTeam by key, null removing one", async () => {
    const { s, write, prefsOf } = await setup();
    const a = { kind: "view", id: newLogicalId() };
    const b = { kind: "preset", id: "today" };
    const c = { kind: "team", teamId: s.teamA };
    await write(s.alice, {
      pins: [a, b],
      defaultViewsByTeam: {
        [s.teamA]: { kind: "preset", id: "active", teamId: s.teamA },
        [s.teamB]: { kind: "view", id: a.id },
      },
    });
    await write(s.alice, {
      pins: [c, a],
      defaultViewsByTeam: { [s.teamB]: null },
    });
    const [row] = await prefsOf(s.alice.memberId);
    // The target need not exist or be readable: it is stored and hidden on read.
    expect(row?.pins).toEqual([c, a]);
    expect(row?.defaultViewsByTeam).toEqual({
      [s.teamA]: { kind: "preset", id: "active", teamId: s.teamA },
    });
    expect(row?.rev).toBe(2);
  });

  it("each member has their own row, and nobody reads another's", async () => {
    const { s, write, prefsOf, fetchRoot, as } = await setup();
    await write(s.alice, { weekStartsOn: 2 });
    await write(s.bob, { weekStartsOn: 3 });
    expect((await prefsOf(s.alice.memberId))[0]?.weekStartsOn).toBe(2);
    expect((await prefsOf(s.bob.memberId))[0]?.weekStartsOn).toBe(3);
    expect(await fetchRoot(as(s.alice), "memberPrefs", s.alice.memberId)).toMatchObject({
      kind: "ok",
    });
    for (const other of [s.bob, s.olivia, s.carol]) {
      expect(await fetchRoot(as(other), "memberPrefs", s.alice.memberId)).toEqual({ kind: "gone" });
    }
  });

  it("ifUnset sets the toggle only when no value is stored", async () => {
    const { s, write, prefsOf, operations } = await setup();
    await write(s.alice, { autoStartOnBranchCopy: true, ifUnset: true }); // creates the row
    await write(s.alice, { autoStartOnBranchCopy: false, ifUnset: true }); // already stored
    expect((await prefsOf(s.alice.memberId))[0]).toMatchObject({
      autoStartOnBranchCopy: true,
      rev: 1,
    });
    await write(s.alice, { timezone: "Asia/Tokyo" });
    await write(s.alice, { autoStartOnBranchCopy: false, ifUnset: true });
    expect((await prefsOf(s.alice.memberId))[0]).toMatchObject({ autoStartOnBranchCopy: true });
    // A row that exists without the field takes it.
    await write(s.bob, { timezone: "Asia/Tokyo" });
    await write(s.bob, { autoStartOnBranchCopy: false, ifUnset: true });
    expect((await prefsOf(s.bob.memberId))[0]).toMatchObject({ autoStartOnBranchCopy: false });
    expect(
      (await operations()).filter((op) => op.rootKind === "memberPrefs").map((op) => op.kind),
    ).toEqual(["create", "update", "create", "update"]);
  });

  it("bounds defaultViewsByTeam: ids must be logical ids and at most 200 keys", async () => {
    const { s, write } = await setup();
    await expect(
      write(s.alice, { defaultViewsByTeam: { "not-an-id": null } }),
    ).rejects.toMatchObject(code("VALIDATION"));
    const many = Object.fromEntries(
      Array.from({ length: 201 }, () => [newLogicalId(), { kind: "preset", id: "active" }]),
    );
    await expect(write(s.alice, { defaultViewsByTeam: many })).rejects.toMatchObject(
      code("VALIDATION"),
    );
  });
});

// An agent never reaches these writes: `memberPrefs:updateMemberPrefs` is a governance function
// (`lib/functionClasses.ts`), refused for agents before its handler runs.
describe("gettingStarted (AC1)", () => {
  it("seeds on the first write and merges done and skipped as unions, done winning", async () => {
    const { s, write, prefsOf, operations } = await setup();
    await write(s.alice, { gettingStarted: { role: "design", done: ["workspace", "teams"] } });
    const [seeded] = await prefsOf(s.alice.memberId);
    expect(seeded?.gettingStarted).toMatchObject({
      role: "design",
      done: ["workspace", "teams"],
      skipped: [],
      hidden: false,
      boardTipsDone: false,
    });
    expect(seeded?.gettingStarted?.startedAt).toBeGreaterThan(0);

    // Two devices: one skips the agent step, the other finishes keys; then the agent is done.
    await write(s.alice, { gettingStarted: { skipped: ["agent", "github"] } });
    await write(s.alice, { gettingStarted: { done: ["keys"] } });
    await write(s.alice, { gettingStarted: { done: ["agent"], hidden: true } });
    const [row] = await prefsOf(s.alice.memberId);
    expect(row?.gettingStarted).toMatchObject({
      role: "design",
      done: ["workspace", "teams", "keys", "agent"],
      skipped: ["github"],
      hidden: true,
    });
    expect(row?.gettingStarted?.startedAt).toBe(seeded?.gettingStarted?.startedAt);
    const ops = (await operations()).filter(
      (op) => op.rootKind === "memberPrefs" && op.rootId === s.alice.memberId,
    );
    expect(ops.at(-1)?.patch).toEqual({ gettingStarted: row?.gettingStarted });
  });

  it("adds gettingStarted to an existing row and writes nothing for a no-op", async () => {
    const { s, write, prefsOf, operations } = await setup();
    await write(s.alice, { weekStartsOn: 3 });
    await write(s.alice, { gettingStarted: { done: ["workspace"] } });
    await write(s.alice, { gettingStarted: { done: ["workspace"] } });
    const [row] = await prefsOf(s.alice.memberId);
    expect(row).toMatchObject({ rev: 2, weekStartsOn: 3 });
    expect(row?.gettingStarted?.done).toEqual(["workspace"]);
    const ops = (await operations()).filter(
      (op) => op.rootKind === "memberPrefs" && op.rootId === s.alice.memberId,
    );
    expect(ops).toHaveLength(2);
  });

  it("refuses an unknown item or role, and touches nobody else's row", async () => {
    const { s, write, prefsOf } = await setup();
    await expect(write(s.alice, { gettingStarted: { done: ["coffee"] } })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(write(s.alice, { gettingStarted: { role: "ceo" } })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await write(s.alice, { gettingStarted: { done: ["workspace"] } });
    expect(await prefsOf(s.bob.memberId)).toHaveLength(0);
  });
});
