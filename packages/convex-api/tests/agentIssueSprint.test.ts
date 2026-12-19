import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace } from "./helpers";

// `sprintId` in the patch of `issues.update`, through the HTTP transport (docs/features/sprints.md).

afterEach(() => {
  vi.useRealTimers();
});

describe("issues.update: sprintId in the patch", () => {
  it("assigns an open sprint of the issue's team and clears it with null", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
      scopes: ["read", "drafts:write", "publish", "lease"],
    });
    const call = async (name: string, body: unknown) => {
      const response = await t.fetch(`/agent/v1/${name}`, {
        method: "POST",
        headers: { authorization: `Bearer ${agent.key}` },
        body: JSON.stringify(body),
      });
      return { status: response.status, json: JSON.parse(await response.text()) };
    };
    const sprint = (
      await olivia.mutation(api.sprints.createSprint, {
        workspaceId: s.workspaceId,
        operationId: newLogicalId(),
        teamId: s.teamA,
        startsOn: "2026-01-05",
        endsOn: "2026-01-18",
      })
    ).sprintId;
    const issueId = newLogicalId();
    const created = await call("issues.create", {
      operationId: newLogicalId(),
      issueId,
      teamKey: "TMA",
      title: "Plan me",
    });
    const key = (created.json.data ?? created.json).key as string;
    const sprintOf = () =>
      t.run(async (ctx) => {
        const row = await ctx.db
          .query("issues")
          .withIndex("by_logical_id", (q) => q.eq("id", issueId))
          .first();
        return row?.sprintId ?? null;
      });

    const assigned = await call("issues.update", {
      key,
      operationId: newLogicalId(),
      patch: { sprintId: sprint },
    });
    expect(assigned.status).toBe(200);
    expect(await sprintOf()).toBe(sprint);

    const cleared = await call("issues.update", {
      key,
      operationId: newLogicalId(),
      patch: { sprintId: null },
    });
    expect(cleared.status).toBe(200);
    expect(await sprintOf()).toBeNull();
  });
});
