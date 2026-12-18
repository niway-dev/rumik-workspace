import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { code, feedSetup } from "./feed";
import { identityFor } from "./helpers";

async function setup() {
  const x = await feedSetup();
  const { s, w, as } = x;
  const olivia = as(s.olivia);
  const alice = as(s.alice);
  const bob = as(s.bob);
  const carol = as(s.carol);
  const op = () => ({ ...w, operationId: newLogicalId() });
  const scopeA = `team:${s.teamA}`;
  const scopeB = `team:${s.teamB}`;
  const doc = async (who: typeof olivia, scopeKey: string, title = "Spec") => {
    const docId = newLogicalId();
    await who.mutation(api.docs.createDoc, { ...op(), docId, scopeKey, title });
    return docId;
  };
  const issue = (who: typeof olivia, teamId: string, extra: Record<string, unknown> = {}) =>
    x.issue(who, teamId, extra);
  const issueRow = (issueId: string) =>
    x.t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
  const docRow = (docId: string) =>
    x.t.run((ctx) =>
      ctx.db
        .query("docs")
        .withIndex("by_logical_id", (q) => q.eq("id", docId))
        .first(),
    );
  return { ...x, olivia, alice, bob, carol, op, scopeA, scopeB, doc, issue, issueRow, docRow };
}

describe("issues.specDocId (AC6)", () => {
  it("accepts a ws doc and a doc of the issue's own team; refuses a doc the team cannot read", async () => {
    const x = await setup();
    const wsDoc = await x.doc(x.olivia, "ws");
    const ownDoc = await x.doc(x.olivia, x.scopeA);
    const otherTeamDoc = await x.doc(x.olivia, x.scopeB);
    const draft = await x.doc(x.alice, `user:${x.s.alice.memberId}`);

    expect(
      (await x.issueRow(await x.issue(x.alice, x.s.teamA, { specDocId: wsDoc })))?.specDocId,
    ).toBe(wsDoc);
    expect(
      (await x.issueRow(await x.issue(x.alice, x.s.teamA, { specDocId: ownDoc })))?.specDocId,
    ).toBe(ownDoc);
    await expect(x.issue(x.alice, x.s.teamA, { specDocId: otherTeamDoc })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(x.issue(x.alice, x.s.teamA, { specDocId: draft })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(x.issue(x.alice, x.s.teamA, { specDocId: newLogicalId() })).rejects.toMatchObject(
      code("VALIDATION"),
    );
  });

  it("a doc shared by grant is a valid spec only for the grantee team", async () => {
    const x = await setup();
    const shared = await x.doc(x.olivia, x.scopeA);
    await expect(x.issue(x.olivia, x.s.teamB, { specDocId: shared })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await x.olivia.mutation(api.docGrants.grantToTeam, {
      ...x.op(),
      grantId: newLogicalId(),
      docId: shared,
      granteeTeamId: x.s.teamB,
      role: "view",
    });
    const issueId = await x.issue(x.olivia, x.s.teamB, { specDocId: shared });
    expect((await x.issueRow(issueId))?.specDocId).toBe(shared);

    // Revoking the grant clears the link, with an update operation in the issue's team scope.
    await x.olivia.mutation(api.docGrants.revokeDocGrant, {
      ...x.w,
      docId: shared,
      granteeTeamId: x.s.teamB,
    });
    const after = await x.issueRow(issueId);
    expect(after?.specDocId).toBeUndefined();
    const ops = await x.operations();
    const last = ops.filter((o) => o.rootId === issueId && o.kind === "update").at(-1);
    expect(last).toMatchObject({ scopeKey: x.scopeB, patch: { specDocId: null } });
  });

  it("closing, cancelling or archiving the issue never touches the doc", async () => {
    const x = await setup();
    const spec = await x.doc(x.olivia, x.scopeA);
    const issueId = await x.issue(x.olivia, x.s.teamA, { specDocId: spec });
    const statuses = await x.t.run((ctx) => ctx.db.query("statuses").collect());
    for (const category of ["completed", "canceled"]) {
      const status = statuses.find((row) => row.teamId === x.s.teamA && row.category === category)!;
      await x.olivia.mutation(api.issues.updateIssue, {
        ...x.op(),
        issueId,
        patch: { statusId: status.id },
      });
    }
    await x.olivia.mutation(api.issues.archiveIssue, { ...x.op(), issueId });
    const row = await x.docRow(spec);
    expect(row?.archivedAt).toBeUndefined();
    expect(row?.rev).toBe(1);
    expect((await x.issueRow(issueId))?.specDocId).toBe(spec);
  });

  it("archiving or moving the doc out of the team clears the links that can no longer read it", async () => {
    const x = await setup();
    const archived = await x.doc(x.olivia, x.scopeA);
    const moved = await x.doc(x.olivia, x.scopeA);
    const kept = await x.doc(x.olivia, x.scopeA);
    const i1 = await x.issue(x.olivia, x.s.teamA, { specDocId: archived });
    const i2 = await x.issue(x.olivia, x.s.teamA, { specDocId: moved });
    const i3 = await x.issue(x.olivia, x.s.teamA, { specDocId: kept });

    await x.olivia.mutation(api.docs.archiveDoc, { ...x.op(), docId: archived });
    await x.olivia.mutation(api.docs.moveDoc, { ...x.op(), docId: moved, toScopeKey: x.scopeB });
    // Moving to the workspace keeps every team's read access.
    await x.olivia.mutation(api.docs.moveDoc, { ...x.op(), docId: kept, toScopeKey: "ws" });

    expect((await x.issueRow(i1))?.specDocId).toBeUndefined();
    expect((await x.issueRow(i2))?.specDocId).toBeUndefined();
    expect((await x.issueRow(i3))?.specDocId).toBe(kept);
  });

  it("moveIssue drops a spec the destination team cannot read and keeps a ws one", async () => {
    const x = await setup();
    const teamDoc = await x.doc(x.olivia, x.scopeA);
    const wsDoc = await x.doc(x.olivia, "ws");
    const a = await x.issue(x.olivia, x.s.teamA, { specDocId: teamDoc });
    const b = await x.issue(x.olivia, x.s.teamA, { specDocId: wsDoc });
    await x.olivia.mutation(api.issues.moveIssue, { ...x.op(), issueId: a, toTeamId: x.s.teamB });
    await x.olivia.mutation(api.issues.moveIssue, { ...x.op(), issueId: b, toTeamId: x.s.teamB });
    expect((await x.issueRow(a))?.specDocId).toBeUndefined();
    expect((await x.issueRow(b))?.specDocId).toBe(wsDoc);
  });

  it("updateIssue sets and clears specDocId", async () => {
    const x = await setup();
    const spec = await x.doc(x.olivia, x.scopeA);
    const issueId = await x.issue(x.olivia, x.s.teamA);
    await x.olivia.mutation(api.issues.updateIssue, {
      ...x.op(),
      issueId,
      patch: { specDocId: spec },
    });
    expect((await x.issueRow(issueId))?.specDocId).toBe(spec);
    await x.olivia.mutation(api.issues.updateIssue, {
      ...x.op(),
      issueId,
      patch: { specDocId: null },
    });
    expect((await x.issueRow(issueId))?.specDocId).toBeUndefined();
  });
});

describe('"DOC" prefix (AC7)', () => {
  it("is reserved out of the workspace issue prefix", async () => {
    const x = await setup();
    const fresh = x.t.withIdentity(identityFor("zed@example.com"));
    await expect(
      fresh.mutation(api.workspaces.createWorkspace, {
        name: "Zed",
        slug: "zed",
        issuePrefix: "DOC",
        timezone: "UTC",
        displayName: "Zed",
        firstTeam: { name: "Core", key: "COR" },
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
    await expect(
      fresh.mutation(api.workspaces.createWorkspace, {
        name: "Zed",
        slug: "zed",
        issuePrefix: "ZED",
        timezone: "UTC",
        displayName: "Zed",
        firstTeam: { name: "Core", key: "COR" },
      }),
    ).resolves.toBeDefined();
  });
});

describe("changeset doc operations (AC2)", () => {
  const newChangeset = async (x: Awaited<ReturnType<typeof setup>>) => {
    const changesetId = newLogicalId();
    await x.alice.mutation(api.changesets.createChangeset, {
      ...x.op(),
      changesetId,
      name: "Docs draft",
    });
    return changesetId;
  };
  const append = (x: Awaited<ReturnType<typeof setup>>, changesetId: string, op: unknown) =>
    x.alice.mutation(api.changesets.appendChangesetOp, {
      ...x.op(),
      changesetId,
      op: op as never,
    });

  it("stores a doc create op with JSON-text content and refuses object bodies", async () => {
    const x = await setup();
    const id = await newChangeset(x);
    const targetId = newLogicalId();
    const content = JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] });
    await append(x, id, {
      opType: "create",
      targetKind: "doc",
      targetId,
      targetScopeKey: x.scopeA,
      patch: { docId: targetId, title: "Drafted doc", contentJson: content, tags: ["a"] },
    });
    const view = await x.alice.query(api.changesets.getChangeset, { ...x.w, changesetId: id });
    expect(view.ops).toHaveLength(1);

    for (const patch of [
      { docId: targetId, title: "x", contentJson: { type: "doc" } },
      { docId: targetId, title: "x", body: "nope" },
      { docId: newLogicalId(), title: "x" },
    ]) {
      await expect(
        append(x, id, {
          opType: "create",
          targetKind: "doc",
          targetId,
          targetScopeKey: x.scopeA,
          patch,
        }),
      ).rejects.toMatchObject(code("VALIDATION"));
    }
    await expect(
      append(x, id, {
        opType: "create",
        targetKind: "doc",
        targetId: newLogicalId(),
        targetScopeKey: x.scopeA,
        patch: undefined,
      }),
    ).rejects.toThrow(/Missing required field `patch`/);
  });

  it("refuses a contentJson that is not a JSON document, on create and update alike", async () => {
    const x = await setup();
    const id = await newChangeset(x);
    const targetId = newLogicalId();
    const garbage = ["not json", "{", "null", "[]", "42", '"doc"', "{}", '{"type":"paragraph"}'];
    for (const contentJson of garbage) {
      await expect(
        append(x, id, {
          opType: "create",
          targetKind: "doc",
          targetId,
          targetScopeKey: x.scopeA,
          patch: { docId: targetId, title: "Bad", contentJson },
        }),
      ).rejects.toMatchObject(code("VALIDATION"));
      await expect(
        append(x, id, {
          opType: "update",
          targetKind: "doc",
          targetId,
          targetScopeKey: x.scopeA,
          baseRev: 1,
          patch: { contentJson },
        }),
      ).rejects.toMatchObject(code("VALIDATION"));
    }
    const view = await x.alice.query(api.changesets.getChangeset, { ...x.w, changesetId: id });
    expect(view.ops).toHaveLength(0);
  });

  it("takes doc update and archive ops on a known base or an unknown one, never both or neither", async () => {
    const x = await setup();
    const id = await newChangeset(x);
    const targetId = await x.doc(x.alice, x.scopeA);
    const valid = JSON.stringify({ type: "doc", content: [{ type: "paragraph" }] });
    const base = { targetKind: "doc", targetId, targetScopeKey: x.scopeA };
    await append(x, id, { ...base, opType: "update", baseRev: 1, patch: { contentJson: valid } });
    await append(x, id, {
      ...base,
      opType: "update",
      unknownBase: true,
      patch: { title: "Renamed", contentJson: valid },
    });
    await append(x, id, { ...base, opType: "archive", baseRev: 1, patch: {} });
    await append(x, id, { ...base, opType: "archive", unknownBase: true, patch: {} });
    const view = await x.alice.query(api.changesets.getChangeset, { ...x.w, changesetId: id });
    expect(view.ops).toHaveLength(4);

    const refused = [
      { ...base, opType: "update", patch: { title: "x" } },
      { ...base, opType: "update", baseRev: 1, unknownBase: true, patch: { title: "x" } },
      { ...base, opType: "update", baseRev: 0, patch: { title: "x" } },
      { ...base, opType: "archive", patch: {} },
      { ...base, opType: "archive", baseRev: 1, patch: { title: "x" } },
      { ...base, opType: "create", baseRev: 1, patch: { docId: targetId, title: "x" } },
    ];
    for (const op of refused) {
      await expect(append(x, id, op)).rejects.toMatchObject(code("VALIDATION"));
    }
  });

  it("takes a workspace-scope doc op from any member, and refuses it for an issue or a draft scope", async () => {
    const x = await setup();
    const targetId = newLogicalId();
    const op = {
      opType: "create",
      targetKind: "doc",
      targetId,
      targetScopeKey: "ws",
      patch: { docId: targetId, title: "Handbook" },
    };
    const mine = await newChangeset(x);
    await append(x, mine, op);
    await expect(
      append(x, mine, { ...op, targetKind: "issue", patch: { title: "x" } }),
    ).rejects.toMatchObject(code("VALIDATION"));
    await expect(append(x, mine, { ...op, targetScopeKey: "not-a-scope" })).rejects.toMatchObject(
      code("VALIDATION"),
    );
  });

  it("refuses a body larger than 512 KB and a doc op in a scope the caller does not write", async () => {
    const x = await setup();
    const id = await newChangeset(x);
    const targetId = newLogicalId();
    await expect(
      append(x, id, {
        opType: "create",
        targetKind: "doc",
        targetId,
        targetScopeKey: x.scopeA,
        patch: { docId: targetId, title: "Big", contentJson: "x".repeat(524_289) },
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
    // Another team's scope is not writable.
    await expect(
      append(x, id, {
        opType: "create",
        targetKind: "doc",
        targetId,
        targetScopeKey: x.scopeB,
        patch: { docId: targetId, title: "Other" },
      }),
    ).rejects.toMatchObject(code("FORBIDDEN"));
  });

  it("publishes a changeset with a doc create op (Layer 8b)", async () => {
    const x = await setup();
    const id = await newChangeset(x);
    const targetId = newLogicalId();
    await append(x, id, {
      opType: "create",
      targetKind: "doc",
      targetId,
      targetScopeKey: x.scopeA,
      patch: { docId: targetId, title: "Later" },
    });
    await expect(
      x.alice.mutation(api.changesets.publishChangeset, { ...x.op(), changesetId: id }),
    ).resolves.toMatchObject({ published: [{ seq: 1, targetId }] });
    expect(await x.t.run((ctx) => ctx.db.query("docs").collect())).toHaveLength(1);
  });
});

describe("sync of the new root kinds (AC2)", () => {
  it("bootstraps folders and docs with their scope and fetches a doc root with its body", async () => {
    const x = await setup();
    const folderId = newLogicalId();
    await x.alice.mutation(api.docFolders.createDocFolder, {
      ...x.op(),
      folderId,
      scopeKey: x.scopeA,
      name: "Specs",
    });
    const docId = await x.doc(x.alice, x.scopeA, "Synced");
    await x.alice.mutation(api.bodies.saveBody, {
      ...x.op(),
      rootKind: "doc",
      rootId: docId,
      baseRev: 0,
      content: { type: "doc", content: [{ type: "paragraph" }] },
    });

    const { rows } = await x.bootstrapAll(x.bob, x.scopeA);
    const tables = rows.map((r) => r.table);
    expect(tables).toContain("docFolders");
    expect(tables).toContain("docs");
    // Bodies, history and links stay off the feed.
    expect(tables).not.toContain("bodies");
    expect(tables).not.toContain("docRevisions");
    expect(tables).not.toContain("docRevisionBodies");
    const docRow = rows.find((r) => r.table === "docs")!.row;
    expect(docRow.id).toBe(docId);
    expect(docRow).not.toHaveProperty("_id");

    const fetched = await x.fetchRoot(x.bob, "doc", docId);
    expect(fetched).not.toMatchObject({ kind: "gone" });
    expect(JSON.stringify(fetched)).toContain(docId);
    // A member outside the team is refused the scope and gets no root.
    const outsider = await setupOutsider(x);
    await expect(x.bootstrapAll(outsider, x.scopeA)).rejects.toMatchObject(code("ACCESS_LOST"));
  });

  it("publishing and sharing ride the right scopes", async () => {
    const x = await setup();
    const draftId = await x.doc(x.alice, `user:${x.s.alice.memberId}`, "Draft");
    await x.alice.mutation(api.docs.publishDoc, {
      ...x.op(),
      docId: draftId,
      toScopeKey: x.scopeA,
    });
    const ops = (await x.operations()).filter((o) => o.rootId === draftId);
    expect(ops.map((o) => `${o.kind}:${o.scopeKey}`)).toEqual([
      `create:user:${x.s.alice.memberId}`,
      `exit:user:${x.s.alice.memberId}`,
      `enter:${x.scopeA}`,
    ]);
    const enter = ops.at(-1)!;
    expect(enter.fromScopeKey).toBe(`user:${x.s.alice.memberId}`);
  });
});

async function setupOutsider(x: Awaited<ReturnType<typeof setup>>) {
  // Carol is an admin in no team; a plain B-only member reads nothing of team A's feed.
  const memberId = newLogicalId();
  await x.t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("members", {
      id: memberId,
      workspaceId: x.s.workspaceId,
      scopeKey: "ws",
      rev: 1,
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: "system", id: "system" },
      userId: "test|fay@example.com",
      email: "fay@example.com",
      role: "member",
      status: "active",
      accessVersion: 1,
      displayName: "Fay",
    });
  });
  return x.t.withIdentity(identityFor("fay@example.com"));
}
