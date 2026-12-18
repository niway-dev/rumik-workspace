import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { feedSetup } from "./feed";

/** AC1: optional plain-text descriptions on a team and on the workspace. */

const team = (x: Awaited<ReturnType<typeof feedSetup>>, id: string) =>
  x.t.run((ctx) =>
    ctx.db
      .query("teams")
      .withIndex("by_logical_id", (q) => q.eq("id", id))
      .first(),
  );
const workspace = (x: Awaited<ReturnType<typeof feedSetup>>) =>
  x.t.run((ctx) =>
    ctx.db
      .query("workspaces")
      .withIndex("by_logical_id", (q) => q.eq("id", x.s.workspaceId))
      .first(),
  );

describe("team and workspace descriptions", () => {
  it("a lead sets and clears a team description; the value is trimmed", async () => {
    const x = await feedSetup();
    const { s, w, olivia } = x;
    await olivia.mutation(api.teams.updateTeam, {
      ...w,
      teamId: s.teamA,
      description: "  Builds the product.  ",
    });
    expect((await team(x, s.teamA))!.description).toBe("Builds the product.");

    const ops = (await x.operations()).filter(
      (op) => op.rootKind === "team" && op.kind === "update",
    );
    expect(ops.at(-1)!.patch).toEqual({ description: "Builds the product." });

    // Unchanged: no write, no operation.
    const before = (await x.operations()).length;
    await olivia.mutation(api.teams.updateTeam, {
      ...w,
      teamId: s.teamA,
      description: "Builds the product.",
    });
    expect((await x.operations()).length).toBe(before);

    // Empty clears it; the operation carries an explicit null.
    await olivia.mutation(api.teams.updateTeam, { ...w, teamId: s.teamA, description: "   " });
    expect((await team(x, s.teamA))!.description).toBeUndefined();
    const last = (await x.operations()).filter((op) => op.rootKind === "team").at(-1)!;
    expect(last.patch).toEqual({ description: null });

    // Clearing an absent description is a no-op.
    const count = (await x.operations()).length;
    await olivia.mutation(api.teams.updateTeam, { ...w, teamId: s.teamA, description: "" });
    expect((await x.operations()).length).toBe(count);
  });

  it("500 characters pass, 501 are VALIDATION, and the text is stored as typed", async () => {
    const x = await feedSetup();
    const { s, w, olivia } = x;
    const html = "<b>bold</b> **md**";
    await olivia.mutation(api.teams.updateTeam, { ...w, teamId: s.teamA, description: html });
    expect((await team(x, s.teamA))!.description).toBe(html);

    await olivia.mutation(api.teams.updateTeam, {
      ...w,
      teamId: s.teamA,
      description: "x".repeat(500),
    });
    await expect(
      olivia.mutation(api.teams.updateTeam, {
        ...w,
        teamId: s.teamA,
        description: "x".repeat(501),
      }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION", field: "description" } });
    await expect(
      olivia.mutation(api.workspaces.updateWorkspace, { ...w, description: "x".repeat(501) }),
    ).rejects.toMatchObject({ data: { code: "VALIDATION", field: "description" } });
  });

  it("only a team lead or an admin edits a team's; a plain member and an agent are refused", async () => {
    const x = await feedSetup();
    const { s, w, as } = x;
    const args = { ...w, teamId: s.teamA, description: "mine" };
    await expect(as(s.alice).mutation(api.teams.updateTeam, args)).rejects.toMatchObject({
      data: { code: "FORBIDDEN" },
    });
    // An admin outside the team may.
    await as(s.carol).mutation(api.teams.updateTeam, args);
    // A lead of another team may not.
    await expect(
      as(s.bob).mutation(api.teams.updateTeam, { ...args, teamId: s.teamB }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    // An agent is refused as governance by `functionClasses.test.ts`, which calls both model
    // entries with an agent `Access`.
  });

  it("only an admin edits the workspace's description; empty clears it", async () => {
    const x = await feedSetup();
    const { s, w, as, olivia } = x;
    await expect(
      as(s.alice).mutation(api.workspaces.updateWorkspace, { ...w, description: "no" }),
    ).rejects.toMatchObject({ data: { code: "FORBIDDEN" } });
    await as(s.carol).mutation(api.workspaces.updateWorkspace, {
      ...w,
      description: " Our studio ",
    });
    expect((await workspace(x))!.description).toBe("Our studio");
    await olivia.mutation(api.workspaces.updateWorkspace, { ...w, description: "" });
    expect((await workspace(x))!.description).toBeUndefined();
    const last = (await x.operations()).filter((op) => op.rootKind === "workspace").at(-1)!;
    expect(last.patch).toEqual({ description: null });
  });
});
