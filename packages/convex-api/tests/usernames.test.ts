import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import { freeUsername } from "../convex/lib/usernames";
import { code, feedSetup } from "./feed";

type Setup = Awaited<ReturnType<typeof feedSetup>>;

const member = (x: Setup, memberId: string) =>
  x.t.run((ctx) =>
    ctx.db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", memberId))
      .first(),
  );

const memberOps = async (x: Setup, memberId: string) =>
  (await x.operations()).filter((op) => op.entityKind === "member" && op.entityId === memberId);

const rename = (x: Setup, who: ReturnType<Setup["as"]>, username: string) =>
  who.mutation(api.members.setMyUsername, { ...x.w, username });

afterEach(() => vi.useRealTimers());

describe("setMyUsername", () => {
  it("stores the caller's handle, raises the row once and sends it to the workspace feed", async () => {
    const x = await feedSetup();
    const before = (await member(x, x.s.alice.memberId))!;
    await rename(x, x.as(x.s.alice), " @Ali.Ce ");
    const after = (await member(x, x.s.alice.memberId))!;
    expect(after).toMatchObject({
      username: "ali.ce",
      rev: before.rev + 1,
      accessVersion: before.accessVersion,
    });
    expect((await memberOps(x, after.id)).at(-1)).toMatchObject({
      kind: "update",
      scopeKey: "ws",
      rootRev: after.rev,
      patch: { username: "ali.ce" },
    });
    const count = (await memberOps(x, after.id)).length;
    await rename(x, x.as(x.s.alice), "ali.ce");
    expect(await memberOps(x, after.id)).toHaveLength(count);
  });

  it("refuses a malformed handle and one somebody else holds", async () => {
    const x = await feedSetup();
    await rename(x, x.as(x.s.alice), "ace");
    await expect(rename(x, x.as(x.s.bob), "ana maria")).rejects.toMatchObject(code("VALIDATION"));
    await expect(rename(x, x.as(x.s.bob), "ACE")).rejects.toMatchObject(code("CONFLICT"));
  });

  it("gives a removed member's handle back to the workspace", async () => {
    const x = await feedSetup();
    await rename(x, x.as(x.s.alice), "ace");
    await x.olivia.mutation(api.members.removeMember, { ...x.w, memberId: x.s.alice.memberId });
    await rename(x, x.as(x.s.bob), "ace");
    expect((await member(x, x.s.bob.memberId))?.username).toBe("ace");
  });
});

it("numbers a default handle the workspace already has", async () => {
  const x = await feedSetup();
  await rename(x, x.as(x.s.alice), "ana.diaz");
  await rename(x, x.as(x.s.bob), "ana.diaz2");
  expect(await x.t.run((ctx) => freeUsername(ctx.db, x.w.workspaceId, "Ana Díaz"))).toBe(
    "ana.diaz3",
  );
});

describe("the username backfill", () => {
  it("names every member without one, keeps the ones chosen and adds nothing on a second run", async () => {
    vi.useFakeTimers();
    const x = await feedSetup();
    await rename(x, x.as(x.s.bob), "alice");
    const run = async () => {
      await x.t.mutation(internal.usernameBackfill.fillUsernames, {});
      await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    };
    await run();
    const names = async () =>
      Promise.all(
        [x.s.alice, x.s.bob, x.s.carol].map(
          async ({ memberId }) => (await member(x, memberId))?.username,
        ),
      );
    expect(await names()).toEqual(["alice2", "alice", "carol"]);
    const count = (await x.operations()).length;
    await run();
    expect(await names()).toEqual(["alice2", "alice", "carol"]);
    expect(await x.operations()).toHaveLength(count);
  });
});

describe("mentioning in an issue comment", () => {
  const scene = async () => {
    const x = await feedSetup();
    const issueId = newLogicalId();
    await x.as(x.s.alice).mutation(api.issues.createIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId,
      teamId: x.s.teamA,
      title: "An issue",
    });
    await rename(x, x.as(x.s.bob), "bobby");
    const comment = (body: string) =>
      x.as(x.s.alice).mutation(api.comments.addComment, {
        ...x.w,
        operationId: newLogicalId(),
        rootKind: "issue",
        rootId: issueId,
        body,
      });
    const kindsFor = async (memberId: string) =>
      (await x.t.run((ctx) => ctx.db.query("notifications").collect()))
        .filter((row) => row.recipientMemberId === memberId)
        .map((row) => `${row.kind}/${row.bucket}`);
    return { ...x, comment, kindsFor };
  };

  it("notifies a team member who is neither assignee nor creator, typed or picked", async () => {
    const x = await scene();
    await x.comment("nothing for anyone");
    expect(await x.kindsFor(x.s.bob.memberId)).toEqual([]);
    await x.comment("over to @Bobby.");
    await x.comment(`[@Bob](rumik-member:${x.s.bob.memberId}) and @bobby again`);
    expect(await x.kindsFor(x.s.bob.memberId)).toEqual(["mentioned/waiting", "mentioned/waiting"]);
  });

  it("notifies nobody for an unknown id or handle, for code, or for the author", async () => {
    const x = await scene();
    const before = (await x.t.run((ctx) => ctx.db.query("notifications").collect())).length;
    await x.comment(
      `@nobody [@x](rumik-member:nope) \`@bobby\` [@me](rumik-member:${x.s.alice.memberId})`,
    );
    expect(await x.t.run((ctx) => ctx.db.query("notifications").collect())).toHaveLength(before);
  });
});
