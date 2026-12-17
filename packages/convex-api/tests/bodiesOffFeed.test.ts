import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { code, feedSetup } from "./feed";

export const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

const MAX_BYTES = 524_288;
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
/** A document whose JSON is exactly `size` bytes of UTF-8 (`filler` must be one byte per char). */
function docOfSize(size: number, filler = "a") {
  const overhead = bytes(doc(""));
  return doc(filler.repeat(size - overhead));
}

async function setup() {
  const x = await feedSetup();
  const { s, w, as } = x;
  const bob = as(s.bob);
  const alice = as(s.alice);
  const carol = as(s.carol);
  const issueId = await x.issue(bob, s.teamA);
  const save = (
    who: typeof bob,
    content: unknown,
    baseRev: number,
    extra: Record<string, unknown> = {},
    id = issueId,
  ) =>
    who.mutation(api.bodies.saveBody, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: id,
      baseRev,
      content,
      ...extra,
    });
  const get = (who: typeof bob, id = issueId) =>
    who.query(api.bodies.getBody, { ...w, rootKind: "issue", rootId: id });
  const comment = (who: typeof bob, body: string, extra: Record<string, unknown> = {}) =>
    who.mutation(api.comments.addComment, {
      ...w,
      operationId: newLogicalId(),
      rootKind: "issue",
      rootId: issueId,
      body,
      ...extra,
    });
  const issueRow = () =>
    x.t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
  return { ...x, bob, alice, carol, issueId, save, get, comment, issueRow };
}

describe("bodiesOffFeed", () => {
  it("bodiesOffFeed pointers carry no content", async () => {
    const { s, heads, pull, bob, alice, issueId, save, comment, issueRow } = await setup();
    const scopeA = `team:${s.teamA}`;
    const secretBody = "SECRET-BODY-TEXT";
    const secretComment = "SECRET-COMMENT-TEXT";

    const saved = await save(bob, doc(secretBody), 0);
    const { commentId } = await comment(bob, secretComment);
    const root = (await issueRow())!;

    for (const who of [bob, alice]) {
      const h = await heads(who);
      const result = await pull(who, h.accessVersion, { ...h.heads, [scopeA]: 0 });
      if (result.kind !== "ok") throw new Error("expected ok");
      const ops = result.scopes.find((scope) => scope.scopeKey === scopeA)!.ops;
      const pointers = ops.filter((op) => op.kind === "pointer");
      expect(pointers).toHaveLength(2);
      expect(pointers.map((op) => [op.entityKind, op.entityId, op.patch.child])).toEqual([
        ["body", issueId, "body"],
        ["comment", commentId, "comments"],
      ]);
      for (const op of pointers) {
        expect(op.rootKind).toBe("issue");
        expect(op.rootId).toBe(issueId);
        // The child operation names the root's current rev; it does not bump it.
        expect(op.rootRev).toBe(root.rev);
        expect(Object.keys(op.patch).sort()).toEqual(["child", "headRev"]);
        expect(op.patch.headRev).toBe(op.seq);
      }
      expect(JSON.stringify(ops)).not.toContain(secretBody);
      expect(JSON.stringify(ops)).not.toContain(secretComment);
    }
    expect(saved).toEqual({ rev: 1 });
    // The body row records the pointer's seq as its head.
    const body = await bob.query(api.bodies.getBody, {
      workspaceId: s.workspaceId,
      rootKind: "issue",
      rootId: issueId,
    });
    expect(body?.headRev).toBeGreaterThan(0);
  });

  it("bodiesOffFeed children follow the root", async () => {
    const x = await setup();
    const { s, w, t, bob, alice, carol, olivia, issueId, save, get, comment } = x;
    await save(bob, doc("hello"), 0);
    const { commentId } = await comment(bob, "first");
    const listArgs = { ...w, rootKind: "issue" as const, rootId: issueId };

    // Alice is in A and reads both; Carol (admin, no team) reads, too.
    expect((await get(alice))?.content).toEqual(doc("hello"));
    expect((await get(carol))?.scopeKey).toBe(`team:${s.teamA}`);
    expect(await alice.query(api.comments.listComments, listArgs)).toHaveLength(1);

    const childRows = () =>
      t.run(async (ctx) => ({
        bodies: await ctx.db.query("bodies").collect(),
        comments: await ctx.db.query("comments").collect(),
      }));
    const before = await childRows();

    // Move the issue to team B: Alice (not in B) loses it; Bob (in B) keeps reading it.
    await olivia.mutation(api.issues.moveIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      toTeamId: s.teamB,
    });

    expect(await get(alice)).toBeNull();
    expect(await alice.query(api.comments.listComments, listArgs)).toEqual([]);
    const moved = await get(bob);
    expect(moved).toMatchObject({ rootId: issueId, rev: 1, scopeKey: `team:${s.teamB}` });
    expect(moved?.content).toEqual(doc("hello"));
    const comments = await bob.query(api.comments.listComments, listArgs);
    expect(comments.map((c) => c.id)).toEqual([commentId]);
    expect((await get(olivia))?.scopeKey).toBe(`team:${s.teamB}`);
    // No comment and no body text was rewritten; only the body's head moved, onto a pointer that
    // the new scope logged (heads are seqs of one scope's log, and the old value is not valid in B).
    const after = await childRows();
    expect(after.comments).toEqual(before.comments);
    expect(after.bodies).toHaveLength(1);
    const { headRev: oldHead, ...oldBody } = before.bodies[0]!;
    const { headRev: newHead, ...newBody } = after.bodies[0]!;
    expect(newBody).toEqual(oldBody);
    const bScope = `team:${s.teamB}`;
    const bOps = await t.run((ctx) =>
      ctx.db
        .query("operations")
        .withIndex("by_ws_scope_seq", (q) =>
          q.eq("workspaceId", s.workspaceId).eq("scopeKey", bScope),
        )
        .collect(),
    );
    const pointer = bOps.find((op) => op.kind === "pointer" && op.entityKind === "body");
    expect(pointer?.seq).toBe(newHead);
    expect(bOps.find((op) => op.kind === "enter")!.seq).toBeLessThan(newHead);
    // (`oldHead` is a seq of team A's log: it need not differ from `newHead` numerically.)
    expect(oldHead).toBeGreaterThan(0);
    expect(moved?.headRev).toBe(newHead);
  });

  it("bodiesOffFeed a body is stored as JSON text, so deep documents fit", async () => {
    const { bob, t, save, get } = await setup();
    // Three nested bullet lists: about 20 JSON levels, over Convex's 16 for a stored document.
    let inner: unknown = { type: "paragraph", content: [{ type: "text", text: "deep" }] };
    for (let level = 0; level < 4; level += 1) {
      inner = {
        type: "bulletList",
        content: [{ type: "listItem", content: [{ type: "paragraph" }, inner] }],
      };
    }
    const deep = { type: "doc", content: [inner] };
    expect(await save(bob, deep, 0)).toEqual({ rev: 1 });
    expect((await get(bob))?.content).toEqual(deep);
    const rows = await t.run((ctx) => ctx.db.query("bodies").collect());
    expect(typeof rows[0]!.contentJson).toBe("string");
    expect(JSON.parse(rows[0]!.contentJson)).toEqual(deep);
  });

  it("bodiesOffFeed content JSON cannot hold is a VALIDATION error", async () => {
    const { bob, save } = await setup();
    await expect(save(bob, { type: "doc", n: 1n }, 0)).rejects.toMatchObject(code("VALIDATION"));
  });

  it("bodiesOffFeed a malformed child is handled as before, never an internal error", async () => {
    const { bob, save } = await setup();
    // `content` is untyped: the mention clean-up must not throw on a null child or odd marks.
    const odd = { type: "doc", content: [null, { type: "text", text: "x", marks: "link" }] };
    expect(await save(bob, odd, 0)).toEqual({ rev: 1 });
    await expect(save(bob, [null], 1)).rejects.toMatchObject(code("VALIDATION"));
  });

  it("bodiesOffFeed outsiders cannot write or read", async () => {
    const { s, w, as, alice, save, get } = await setup();
    const bobInB = as(s.bob);
    // An issue of team B: Alice is not in B.
    const issueB = await (async () => {
      const id = newLogicalId();
      await bobInB.mutation(api.issues.createIssue, {
        ...w,
        operationId: newLogicalId(),
        issueId: id,
        teamId: s.teamB,
        title: "B only",
      });
      return id;
    })();
    await save(bobInB, doc("b"), 0, {}, issueB);
    expect(await get(alice, issueB)).toBeNull();
    await expect(save(alice, doc("x"), 0, {}, issueB)).rejects.toMatchObject(code("NOT_FOUND"));
    await expect(
      alice.mutation(api.comments.addComment, {
        ...w,
        operationId: newLogicalId(),
        rootKind: "issue",
        rootId: issueB,
        body: "hi",
      }),
    ).rejects.toMatchObject(code("NOT_FOUND"));
  });

  it("bodiesOffFeed body limits", async () => {
    const { s, w, bob, alice, carol, save, get, t } = await setup();
    const ops = () => t.run((ctx) => ctx.db.query("operations").collect());

    // A baseRev ahead of the stored one conflicts too: the client cannot name a rev that never was.
    await expect(save(bob, doc("ahead"), 5)).rejects.toMatchObject({
      data: { code: "CONFLICT", currentRev: 0 },
    });
    // The first save is rev 1; a second with the same baseRev conflicts with currentRev.
    expect(await save(bob, doc("one"), 0)).toEqual({ rev: 1 });
    await expect(save(bob, doc("two"), 0)).rejects.toMatchObject({
      data: { code: "CONFLICT", currentRev: 1 },
    });
    await expect(save(alice, doc("two"), 0)).rejects.toMatchObject({
      data: { code: "CONFLICT", currentRev: 1 },
    });
    expect(await save(alice, doc("two"), 1)).toEqual({ rev: 2 });
    expect((await get(bob))?.content).toEqual(doc("two"));

    // A failed save leaves no operation and no new rev.
    const opsBefore = (await ops()).length;
    await expect(save(bob, doc("three"), 1)).rejects.toMatchObject(code("CONFLICT"));
    expect((await ops()).length).toBe(opsBefore);
    expect((await get(bob))?.rev).toBe(2);

    // Size: exactly 512 KiB passes, one byte more is VALIDATION.
    expect(bytes(docOfSize(MAX_BYTES))).toBe(MAX_BYTES);
    expect(await save(bob, docOfSize(MAX_BYTES), 2)).toEqual({ rev: 3 });
    await expect(save(bob, docOfSize(MAX_BYTES + 1), 3)).rejects.toMatchObject(code("VALIDATION"));
    // The limit counts UTF-8 bytes, not characters: 300 000 two-byte characters is 600 KB.
    const wide = doc("é".repeat(300_000));
    expect(wide.content[0]!.content[0]!.text.length).toBeLessThan(MAX_BYTES);
    await expect(save(bob, wide, 3)).rejects.toMatchObject(code("VALIDATION"));
    // VALIDATION runs before the baseRev check: an oversized body with a stale baseRev.
    await expect(save(bob, docOfSize(600 * 1024), 0)).rejects.toMatchObject(code("VALIDATION"));
    // A document must be a ProseMirror doc.
    for (const content of [{ type: "paragraph" }, { content: [] }, "text", null, [1]]) {
      await expect(save(bob, content, 3)).rejects.toMatchObject(code("VALIDATION"));
    }
    expect((await get(bob))?.rev).toBe(3);

    // Error order: NOT_FOUND, FORBIDDEN, VALIDATION, CONFLICT.
    await expect(save(bob, doc("x"), 3, {}, newLogicalId())).rejects.toMatchObject(
      code("NOT_FOUND"),
    );
    // Carol (admin, not in team A) reads the issue but may not write it: FORBIDDEN before VALIDATION.
    await expect(save(carol, doc("x"), 3)).rejects.toMatchObject(code("FORBIDDEN"));
    await expect(save(carol, docOfSize(600 * 1024), 99)).rejects.toMatchObject(code("FORBIDDEN"));
    expect(w.workspaceId).toBe(s.workspaceId);
  });

  it("bodiesOffFeed saveBody replays by operationId", async () => {
    const { w, bob, issueId, save, get, t } = await setup();
    const operationId = newLogicalId();
    const args = {
      ...w,
      operationId,
      rootKind: "issue" as const,
      rootId: issueId,
      baseRev: 0,
      content: doc("once"),
    };
    expect(await bob.mutation(api.bodies.saveBody, args)).toEqual({ rev: 1 });
    // A replay returns before the baseRev check, even after a later save moved the rev.
    expect(await save(bob, doc("later"), 1)).toEqual({ rev: 2 });
    expect(await bob.mutation(api.bodies.saveBody, args)).toEqual({ rev: 2 });
    expect((await get(bob))?.content).toEqual(doc("later"));
    const pointers = await t.run((ctx) =>
      ctx.db
        .query("operations")
        .withIndex("by_operation_id", (q) => q.eq("operationId", operationId))
        .collect(),
    );
    expect(pointers).toHaveLength(1);
  });

  it("bodiesOffFeed getBody is null before the first save and for a missing root", async () => {
    const { bob, get } = await setup();
    expect(await get(bob)).toBeNull();
    expect(await get(bob, newLogicalId())).toBeNull();
  });
});
