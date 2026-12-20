import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { newTest, seedWorkspace } from "./helpers";

// `createIssue` accepts `sprintId`: the New menu prefills the team's current sprint (docs/features/sprints.md).

const code = (c: string) => ({ data: { code: c } });

async function setup() {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const sprint = async (teamId: string) =>
    (
      await olivia.mutation(api.sprints.createSprint, {
        ...w,
        operationId: newLogicalId(),
        teamId,
        startsOn: "2026-01-05",
        endsOn: "2026-01-18",
      })
    ).sprintId;
  const create = (teamId: string, extra: Record<string, unknown>) =>
    olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId: newLogicalId(),
      teamId,
      title: "Planned",
      ...extra,
    });
  const sprintOf = (issueId: string) =>
    t.run(async (ctx) => {
      const row = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first();
      return row?.sprintId ?? null;
    });
  return { t, s, w, olivia, sprint, create, sprintOf };
}

describe("createIssue: sprintId", () => {
  it("creates the issue inside an open sprint of its team", async () => {
    const { s, sprint, create, sprintOf } = await setup();
    const open = await sprint(s.teamA);
    const issueId = newLogicalId();
    await create(s.teamA, { issueId, sprintId: open });
    expect(await sprintOf(issueId)).toBe(open);
  });

  it("creates the issue outside any sprint when none is given", async () => {
    const { s, create, sprintOf } = await setup();
    const issueId = newLogicalId();
    await create(s.teamA, { issueId });
    expect(await sprintOf(issueId)).toBeNull();
  });

  it("refuses a missing sprint and a sprint of another team", async () => {
    const { s, sprint, create } = await setup();
    const other = await sprint(s.teamB);
    for (const sprintId of [newLogicalId(), other]) {
      await expect(create(s.teamA, { sprintId })).rejects.toMatchObject(code("VALIDATION"));
    }
  });

  it("creates the issue outside any sprint when its sprint is no longer open", async () => {
    // The prefill was the current sprint; it was archived before the (maybe offline) create synced.
    const { s, w, olivia, sprint, create, sprintOf } = await setup();
    const archived = await sprint(s.teamA);
    await olivia.mutation(api.sprints.archiveSprint, {
      ...w,
      operationId: newLogicalId(),
      sprintId: archived,
    });
    const issueId = newLogicalId();
    await create(s.teamA, { issueId, sprintId: archived });
    expect(await sprintOf(issueId)).toBeNull();
  });
});
