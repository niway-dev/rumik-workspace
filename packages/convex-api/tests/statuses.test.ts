import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

const DEFAULTS = [
  ["Backlog", "backlog"],
  ["Todo", "unstarted"],
  ["Spec Review", "unstarted"],
  ["In Progress", "started"],
  ["In Review", "review"],
  ["Done", "completed"],
  ["Canceled", "canceled"],
];

const opsOf = (t: TestConvex) => t.run((ctx) => ctx.db.query("operations").collect());

describe("statuses", () => {
  it("new teams get default statuses", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const w = { workspaceId: s.workspaceId };

    // The first team (createWorkspace) and a later one (createTeam, in the seed) both have them.
    for (const teamId of [s.teamA, s.teamB]) {
      const statuses = await olivia.query(api.statuses.listStatuses, { ...w, teamId });
      expect(statuses.map((x) => [x.name, x.category])).toEqual(DEFAULTS);
      expect(statuses.map((x) => x.position)).toEqual([0, 1, 2, 3, 4, 5, 6]);
      expect(statuses[0]).not.toHaveProperty("_id");
      const teams = await olivia.query(api.teams.listTeams, w);
      expect(teams.find((team) => team.teamId === teamId)?.defaultStatusId).toBe(statuses[0]!.id);
    }

    // createWorkspace and createTeam each write 10 operations (3 + 7 status creates).
    const before = (await opsOf(t)).length;
    await olivia.mutation(api.teams.createTeam, { ...w, name: "Team C", key: "TMC" });
    const written = (await opsOf(t)).slice(before);
    expect(written).toHaveLength(10);
    const statusOps = written.filter((o) => o.rootKind === "status");
    expect(statusOps).toHaveLength(7);
    for (const op of statusOps) {
      expect(op).toMatchObject({ kind: "create", rootRev: 1, entityKind: "status" });
      expect(op.scopeKey).toMatch(/^team:/);
    }
  });

  it("creates and renames statuses under the team lead's rules", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const w = { workspaceId: s.workspaceId };
    const olivia = t.withIdentity(s.olivia.identity);
    const alice = t.withIdentity(s.alice.identity);
    const carol = t.withIdentity(s.carol.identity);

    const { statusId } = await olivia.mutation(api.statuses.createStatus, {
      ...w,
      operationId: newLogicalId(),
      teamId: s.teamA,
      name: "  QA  ",
      category: "review",
    });
    const list = await olivia.query(api.statuses.listStatuses, { ...w, teamId: s.teamA });
    expect(list.at(-1)).toMatchObject({ id: statusId, name: "QA", position: 7, rev: 1 });

    // A member who is not a lead: FORBIDDEN. An admin outside the team may manage statuses.
    await expect(
      alice.mutation(api.statuses.createStatus, {
        ...w,
        operationId: newLogicalId(),
        teamId: s.teamA,
        name: "Nope",
        category: "started",
      }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await carol.mutation(api.statuses.createStatus, {
      ...w,
      operationId: newLogicalId(),
      teamId: s.teamB,
      name: "Triage",
      category: "backlog",
    });
    // Alice cannot read team B at all.
    await expect(
      alice.mutation(api.statuses.updateStatus, {
        ...w,
        operationId: newLogicalId(),
        statusId: (await olivia.query(api.statuses.listStatuses, { ...w, teamId: s.teamB }))[0]!.id,
        name: "x1",
      }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });

    // Case-insensitive name twin, NaN position and a missing team.
    await expect(
      olivia.mutation(api.statuses.createStatus, {
        ...w,
        operationId: newLogicalId(),
        teamId: s.teamA,
        name: "done",
        category: "completed",
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });
    await expect(
      olivia.mutation(api.statuses.updateStatus, {
        ...w,
        operationId: newLogicalId(),
        statusId,
        position: Number.NaN,
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION" } });
    await expect(
      olivia.mutation(api.statuses.createStatus, {
        ...w,
        operationId: newLogicalId(),
        teamId: newLogicalId(),
        name: "Ghost",
        category: "started",
      }),
    ).rejects.toMatchObject({ data: { code: "NOT_FOUND" } });

    // Rename and reposition, then replay the same operation id.
    const op = newLogicalId();
    await olivia.mutation(api.statuses.updateStatus, {
      ...w,
      operationId: op,
      statusId,
      name: "Quality",
      position: 1.5,
    });
    const before = (await opsOf(t)).length;
    await olivia.mutation(api.statuses.updateStatus, {
      ...w,
      operationId: op,
      statusId,
      name: "Other",
    });
    expect((await opsOf(t)).length).toBe(before);
    const after = await olivia.query(api.statuses.listStatuses, { ...w, teamId: s.teamA });
    expect(after.map((x) => x.name).slice(0, 3)).toEqual(["Backlog", "Todo", "Quality"]);
    expect(after.find((x) => x.id === statusId)).toMatchObject({ rev: 2, position: 1.5 });
  });
});
