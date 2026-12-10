import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { formatIssueKey, parseIssueKey } from "../convex/lib/issueKey";
import { newTest, seedWorkspace } from "./helpers";

describe("issueKey", () => {
  it("formats and parses keys", () => {
    expect(formatIssueKey("RMK", 12)).toBe("RMK-12");
    expect(parseIssueKey("RMK-12")).toEqual({ prefix: "RMK", number: 12 });
    expect(parseIssueKey("RMK-01")).toBeNull();
    expect(parseIssueKey("RMK-0")).toBeNull();
    expect(parseIssueKey("rmk-1")).toBeNull();
    expect(parseIssueKey("R-1")).toBeNull();
    expect(parseIssueKey("RMKABC-1")).toBeNull();
    expect(parseIssueKey("RMK-1x")).toBeNull();
    expect(parseIssueKey("RMK-")).toBeNull();
  });
});

describe("issueKeys", () => {
  it("issueKeys are unique and idempotent", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const olivia = t.withIdentity(s.olivia.identity);
    const w = { workspaceId: s.workspaceId };

    // convex-test runs mutations one after another and does not model write conflicts, so this
    // proves the allocated numbers are consecutive and distinct, not isolation (issue 13's AC4).
    const created: { number: number; key: string }[] = [];
    for (let i = 0; i < 10; i++) {
      created.push(
        await olivia.mutation(api.issues.createIssue, {
          ...w,
          operationId: newLogicalId(),
          issueId: newLogicalId(),
          teamId: i % 2 === 0 ? s.teamA : s.teamB,
          title: `Issue ${i}`,
        }),
      );
    }
    expect(created.map((c) => c.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(new Set(created.map((c) => c.key)).size).toBe(10);
    expect(created[0]!.key).toBe("RMK-1");

    const replayIds = { operationId: newLogicalId(), issueId: newLogicalId() };
    const first = await olivia.mutation(api.issues.createIssue, {
      ...w,
      ...replayIds,
      teamId: s.teamA,
      title: "Once",
    });
    const second = await olivia.mutation(api.issues.createIssue, {
      ...w,
      ...replayIds,
      teamId: s.teamA,
      title: "Once, but different",
    });
    expect(second).toEqual(first);
    const rows = await t.run((ctx) => ctx.db.query("issues").collect());
    expect(rows).toHaveLength(11);
    expect(rows.find((r) => r.id === replayIds.issueId)?.title).toBe("Once");
    const counter = await t.run((ctx) => ctx.db.query("issueCounters").first());
    expect(counter?.next).toBe(12);

    const keyed = await olivia.query(api.issues.getIssueByKey, { ...w, key: first.key });
    expect(keyed).toMatchObject({ id: replayIds.issueId, key: first.key, number: first.number });
  });
});
