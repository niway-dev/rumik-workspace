import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { feedSetup } from "./feed";

const SYSTEM = { kind: "system", id: "system" } as const;
const base = { rev: 1, createdAt: 1, updatedAt: 1 };
const display = { layout: "list", groupBy: "none", orderBy: "manual" } as const;

async function setup() {
  const { t, s } = await feedSetup();
  const privateId = newLogicalId();
  const teamId = newLogicalId();
  await t.run(async (ctx) => {
    const view = (id: string, scopeKey: string, createdBy: { kind: "member"; id: string }) =>
      ctx.db.insert("views", {
        ...base,
        id,
        workspaceId: s.workspaceId,
        scopeKey,
        createdBy,
        name: id,
        filters: { v: 1 },
        display,
      });
    const alice = { kind: "member", id: s.alice.memberId } as const;
    await view(privateId, `user:${s.alice.memberId}`, alice);
    await view(teamId, `team:${s.teamA}`, alice);
    await ctx.db.insert("memberPrefs", {
      ...base,
      id: s.alice.memberId,
      workspaceId: s.workspaceId,
      scopeKey: `user:${s.alice.memberId}`,
      memberId: s.alice.memberId,
      createdBy: SYSTEM,
      pins: [],
      defaultViewsByTeam: {},
      timezone: "UTC",
    });
  });
  return { t, s, privateId, teamId };
}

describe("views and memberPrefs under an agent", () => {
  it.each([false, true])(
    "an agent (personalScope %s) of the owner reads the team views, never the private ones or the prefs",
    async (personalScope) => {
      const { t, s, teamId } = await setup();
      const { keyHash } = await seedAgent(t, {
        workspaceId: s.workspaceId,
        memberId: s.alice.memberId,
        personalScope,
      });
      await runAsAgent(t, keyHash, async ({ db }) => {
        expect((await db.query("views").collect()).map((row) => row.id)).toEqual([teamId]);
        expect(await db.query("memberPrefs").collect()).toEqual([]);
      });
    },
  );

  it("an agent writes neither a private view nor the delegator's prefs", async () => {
    const { t, s } = await setup();
    const { keyHash } = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
      personalScope: true,
    });
    await runAsAgent(t, keyHash, async ({ db, rawDb }) => {
      const prefs = await rawDb.query("memberPrefs").first();
      // The read rule hides the row, so the patch never gets as far as the write rule.
      await expect(db.patch(prefs!._id, { timezone: "Asia/Tokyo" })).rejects.toThrow(
        /no read access/,
      );
      await expect(
        db.insert("views", {
          ...base,
          id: newLogicalId(),
          workspaceId: s.workspaceId,
          scopeKey: `user:${s.alice.memberId}`,
          createdBy: { kind: "member", id: s.alice.memberId },
          name: "x",
          filters: { v: 1 },
          display,
        }),
      ).rejects.toMatchObject({ data: { code: "FORBIDDEN", reason: "agent" } });
    });
  });
});
