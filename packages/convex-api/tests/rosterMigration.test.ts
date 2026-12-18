import { applyOp } from "@rumik/application/sync";
import type { FeedOp, LocalRow } from "@rumik/domain/repositories";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { feedSetup } from "./feed";

/** AC3 and AC4: the migration that moves existing roster rows from `team:<id>` to `ws`. */

type Setup = Awaited<ReturnType<typeof feedSetup>>;
type Caller = ReturnType<Setup["as"]>;
type Row = Awaited<ReturnType<typeof rosterRows>>[number];

const rosterRows = (x: Setup) => x.t.run((ctx) => ctx.db.query("teamMembers").collect());

/** Puts every roster row back where layer 0 to 3b stored it: in its team's scope. */
async function makeLegacy(x: Setup) {
  await x.t.run(async (ctx) => {
    for (const row of await ctx.db.query("teamMembers").collect()) {
      await ctx.db.patch(row._id, { scopeKey: `team:${row.teamId}` });
    }
  });
}

/** What a client that bootstrapped `team:<id>` held before the migration. */
const legacyReplica = (rows: Row[], teams: string[]) => {
  const replica = new Map<string, LocalRow>();
  for (const { _id, _creationTime, ...row } of rows) {
    if (!teams.includes(row.teamId)) continue;
    replica.set(row.id, {
      table: "teamMembers",
      id: row.id,
      scopeKey: `team:${row.teamId}`,
      rev: row.rev,
      data: { ...row, scopeKey: `team:${row.teamId}` },
    });
  }
  return replica;
};

function apply(replica: Map<string, LocalRow>, ops: FeedOp[]) {
  for (const op of ops) {
    if (op.rootKind !== "teamMember") continue;
    const { batch } = applyOp(op, replica.get(op.entityId) ?? null);
    for (const row of batch.upserts) replica.set(row.id, row);
    for (const gone of batch.deletes) replica.delete(gone.id);
  }
}

/** The operations a member pulls after `cursors`, per scope. */
async function pullAfter(x: Setup, who: Caller, cursors: Record<string, number>) {
  const { accessVersion } = await x.heads(who);
  const result = await x.pull(who, accessVersion, cursors);
  if (result.kind !== "ok") throw new Error("expected ok");
  return Object.fromEntries(result.scopes.map((scope) => [scope.scopeKey, scope.ops]));
}

const migrate = async (x: Setup) => {
  vi.useFakeTimers();
  await x.t.mutation(internal.teamRosterMigration.moveTeamMembersToWs, {});
  await x.t.finishAllScheduledFunctions(vi.runAllTimers);
  vi.useRealTimers();
};

const settled = (replica: Map<string, LocalRow>) =>
  [...replica.values()].map((row) => `${row.id}@${row.scopeKey}`).sort();

afterEach(() => vi.useRealTimers());

describe("the roster migration", () => {
  it("moves every row in its own transaction: one exit, one enter, a new rev, no pointer", async () => {
    const x = await feedSetup();
    await makeLegacy(x);
    const before = await rosterRows(x);
    const opsBefore = (await x.operations()).length;
    await migrate(x);

    const after = await rosterRows(x);
    expect(after).toHaveLength(before.length);
    for (const row of after) {
      const old = before.find((entry) => entry.id === row.id)!;
      expect(row.scopeKey).toBe("ws");
      expect(row.rev).toBe(old.rev + 1);
    }
    const added = (await x.operations()).slice(opsBefore);
    expect(added).toHaveLength(before.length * 2);
    expect(new Set(added.map((op) => op.operationId)).size).toBe(added.length);
    expect(added.some((op) => op.kind === "pointer")).toBe(false);
    for (const row of after) {
      const exit = added.find((op) => op.rootId === row.id && op.kind === "exit")!;
      const enter = added.find((op) => op.rootId === row.id && op.kind === "enter")!;
      expect(exit).toMatchObject({
        scopeKey: `team:${row.teamId}`,
        fromScopeKey: `team:${row.teamId}`,
        rootRev: row.rev,
        patch: {},
      });
      expect(enter).toMatchObject({
        scopeKey: "ws",
        fromScopeKey: `team:${row.teamId}`,
        rootRev: row.rev,
      });
      const { _id, _creationTime, ...logical } = row;
      expect(enter.patch).toEqual(logical);
    }
  });

  it("converges to one copy in ws whichever of exit and enter a client applies first", async () => {
    for (const order of ["exit first", "enter first"] as const) {
      const x = await feedSetup();
      const { s, as } = x;
      await makeLegacy(x);
      const alice = as(s.alice);
      const cursors = (await x.heads(alice)).heads;
      const replica = legacyReplica(await rosterRows(x), [s.teamA]);
      expect(replica.size).toBe(3);

      await migrate(x);
      const feed = await pullAfter(x, alice, cursors);
      const [exits, enters] = [feed[`team:${s.teamA}`] ?? [], feed.ws ?? []];
      expect(exits.every((op) => op.kind === "exit")).toBe(true);
      apply(replica, order === "exit first" ? [...exits, ...enters] : [...enters, ...exits]);

      // Her three rows of A moved, and the two of B (a team she never held) arrived: five, once.
      const rows = await rosterRows(x);
      expect(settled(replica), order).toEqual(rows.map((row) => `${row.id}@ws`).sort());
    }
  });

  it("gives a member who never held the team scope the rows by enter alone", async () => {
    const x = await feedSetup();
    const { s, as } = x;
    await makeLegacy(x);
    const carol = as(s.carol); // an admin in no team
    const cursors = (await x.heads(carol)).heads;
    const replica = new Map<string, LocalRow>();

    await migrate(x);
    const feed = await pullAfter(x, carol, cursors);
    expect(Object.keys(feed)).not.toContain(`team:${s.teamA}`);
    apply(replica, feed.ws ?? []);
    expect(settled(replica)).toEqual((await rosterRows(x)).map((row) => `${row.id}@ws`).sort());
  });

  it("keeps an archived row archived, in ws", async () => {
    const x = await feedSetup();
    const { s, w, as, olivia } = x;
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.bob.memberId,
    });
    await makeLegacy(x);
    const cursors = (await x.heads(as(s.olivia))).heads;
    const replica = legacyReplica(await rosterRows(x), [s.teamA, s.teamB]);

    await migrate(x);
    apply(replica, (await pullAfter(x, as(s.olivia), cursors))["ws"] ?? []);
    const archived = (await rosterRows(x)).find(
      (row) => row.teamId === s.teamB && row.memberId === s.bob.memberId,
    )!;
    expect(archived.archivedAt).toBeTypeOf("number");
    expect(replica.get(archived.id)).toMatchObject({ scopeKey: "ws" });
    expect(replica.get(archived.id)!.data.archivedAt).toBe(archived.archivedAt);
    // It is not a current member anywhere.
    const roster = await as(s.alice).query(api.teams.listTeamMembers, { ...w, teamId: s.teamB });
    expect(roster.map((row) => row.memberId)).toEqual([s.olivia.memberId]);
  });

  it("is idempotent: a second run, and a second call for one row, change nothing", async () => {
    const x = await feedSetup();
    await makeLegacy(x);
    await migrate(x);
    const rows = await rosterRows(x);
    const ops = (await x.operations()).length;

    await migrate(x);
    for (const row of rows) {
      await x.t.mutation(internal.teamRosterMigration.moveTeamMemberToWs, { rowId: row.id });
    }
    expect(await rosterRows(x)).toEqual(rows);
    expect((await x.operations()).length).toBe(ops);
    // An unknown row id is a no-op too.
    await x.t.mutation(internal.teamRosterMigration.moveTeamMemberToWs, { rowId: "nope" });
  });

  it("serves a member who leaves the team before catching up: no orphan, one archived copy", async () => {
    const x = await feedSetup();
    const { s, w, as, olivia } = x;
    await makeLegacy(x);
    const bob = as(s.bob);
    const cursors = (await x.heads(bob)).heads;
    const replica = legacyReplica(await rosterRows(x), [s.teamA, s.teamB]);

    await migrate(x);
    // Bob is removed from B before he pulls anything: he reconciles and purges `team:B`.
    await olivia.mutation(api.teams.removeTeamMember, {
      ...w,
      teamId: s.teamB,
      memberId: s.bob.memberId,
    });
    for (const [id, row] of replica) if (row.scopeKey === `team:${s.teamB}`) replica.delete(id);

    const { accessVersion, heads } = await x.heads(bob);
    expect(Object.keys(heads)).not.toContain(`team:${s.teamB}`);
    const warm = Object.fromEntries(Object.keys(heads).map((key) => [key, cursors[key] ?? 0]));
    const result = await x.pull(bob, accessVersion, warm);
    if (result.kind !== "ok") throw new Error("expected ok");
    for (const scope of result.scopes) apply(replica, scope.ops);

    const rows = await rosterRows(x);
    expect(settled(replica)).toEqual(rows.map((row) => `${row.id}@ws`).sort());
    const own = rows.find((row) => row.teamId === s.teamB && row.memberId === s.bob.memberId)!;
    expect(replica.get(own.id)!.data.archivedAt).toBe(own.archivedAt);
  });

  it("does not widen the guard: after the migration a non-member still reads none of the team's work (AC4)", async () => {
    const x = await feedSetup();
    const { s, w, as, olivia } = x;
    const issueId = await x.issue(olivia, s.teamB, { title: "only B" });
    await makeLegacy(x);
    await migrate(x);

    const alice = as(s.alice);
    await expect(
      alice.query(api.issues.listTeamIssues, { ...w, teamId: s.teamB }),
    ).rejects.toMatchObject({
      data: { code: "FORBIDDEN" },
    });
    await expect(
      alice.query(api.statuses.listStatuses, { ...w, teamId: s.teamB }),
    ).rejects.toMatchObject({
      data: { code: "FORBIDDEN" },
    });
    await expect(x.bootstrap(alice, `team:${s.teamB}`)).rejects.toMatchObject({
      data: { code: "ACCESS_LOST" },
    });
    const everything = JSON.stringify(
      (await x.bootstrapAll(alice, "ws")).rows.concat(
        (await x.bootstrapAll(alice, `team:${s.teamA}`)).rows,
      ),
    );
    expect(everything).not.toContain(issueId);
    // Members and admins keep the access their rows give them.
    for (const who of [s.bob, s.carol, s.olivia]) {
      const issues = await as(who).query(api.issues.listTeamIssues, { ...w, teamId: s.teamB });
      expect(JSON.stringify(issues)).toContain(issueId);
    }
    // The roster is the one thing a non-member reads.
    expect(
      (await alice.query(api.teams.listTeamMembers, { ...w, teamId: s.teamB }))
        .map((row) => row.memberId)
        .sort(),
    ).toEqual([s.bob.memberId, s.olivia.memberId].sort());
  });
});
