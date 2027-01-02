import { newLogicalId } from "@rumik/domain/scope";
import presenceTest from "@convex-dev/presence/test";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { TableNames } from "../convex/_generated/dataModel";
import { createDoc, publishAgentDoc, updateDoc } from "../convex/model/docs";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { code, feedSetup } from "./feed";

// docs/features/docs-bank.md, "Undo publish".

const HOUR = 60 * 60 * 1000;
const body = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const unavailable = { data: { code: "CONFLICT", reason: "UNDO_UNAVAILABLE" } };
const insertText = (text: string) =>
  JSON.stringify({
    stepType: "replace",
    from: 1,
    to: 1,
    slice: { content: [{ type: "text", text }] },
  });

async function setup() {
  const x = await feedSetup();
  prosemirrorSyncTest.register(x.t);
  presenceTest.register(x.t);
  const { s, w, as } = x;
  const alice = as(s.alice);
  const bob = as(s.bob);
  type Who = typeof alice;
  const op = () => ({ ...w, operationId: newLogicalId() });
  const scopeA = `team:${s.teamA}`;
  const mine = `user:${s.alice.memberId}`;

  const save = (who: Who, docId: string, baseRev: number, text: string) =>
    who.mutation(api.bodies.saveBody, {
      ...op(),
      rootKind: "doc",
      rootId: docId,
      baseRev,
      content: body(text),
    });
  const comment = (who: Who, docId: string, text: string) =>
    who.mutation(api.comments.addComment, {
      ...op(),
      rootKind: "doc",
      rootId: docId,
      body: text,
    });
  const publish = (docId: string, toScopeKey = scopeA) =>
    alice.mutation(api.docs.publishDoc, { ...op(), docId, toScopeKey });
  const undo = (who: Who, docId: string) => who.mutation(api.docs.undoPublish, { ...op(), docId });
  const available = (who: Who, docId: string) =>
    who.query(api.docs.getPublishUndo, { ...w, docId });
  const get = (who: Who, docId: string) => who.query(api.docs.getDoc, { ...w, docId });
  const revisions = async (who: Who, docId: string) =>
    (await who.query(api.docs.listDocRevisions, { ...w, docId })).page;
  const comments = async (who: Who, docId: string) =>
    (await who.query(api.comments.listComments, { ...w, rootKind: "doc", rootId: docId })).map(
      (row) => row.body,
    );
  const text = async (who: Who, docId: string) =>
    JSON.stringify(await who.query(api.bodies.getBody, { ...w, rootKind: "doc", rootId: docId }));
  const all = (table: TableNames) => x.t.run((ctx) => ctx.db.query(table).collect());

  const draft = async () => {
    const folderId = newLogicalId();
    await alice.mutation(api.docFolders.createDocFolder, {
      ...op(),
      folderId,
      scopeKey: mine,
      name: "Ideas",
    });
    const docId = newLogicalId();
    await alice.mutation(api.docs.createDoc, {
      ...op(),
      docId,
      scopeKey: mine,
      title: "Plan",
      folderId,
    });
    await save(alice, docId, 0, "first secret");
    await save(alice, docId, 1, "second");
    await comment(alice, docId, "private note");
    return { docId, folderId };
  };
  return {
    ...x,
    alice,
    bob,
    op,
    scopeA,
    mine,
    save,
    comment,
    publish,
    undo,
    available,
    get,
    revisions,
    comments,
    text,
    all,
    draft,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("undo publish", () => {
  it("returns the doc to the publisher's drafts with its folder, history and comments", async () => {
    const x = await setup();
    const { docId, folderId } = await x.draft();
    await x.publish(docId);
    const until = (await x.available(x.alice, docId))!.until;
    expect(Math.abs(until - Date.now() - 24 * HOUR)).toBeLessThan(1000);

    const { otEpoch } = await x.undo(x.alice, docId);

    const view = await x.get(x.alice, docId);
    expect(view).toMatchObject({ scopeKey: x.mine, folderId, otEpoch });
    expect(view).not.toHaveProperty("publishedAt");
    expect(await x.get(x.bob, docId)).toBeNull();
    expect((await x.revisions(x.alice, docId)).map((row) => [row.source, row.rev])).toEqual([
      ["publish", 3],
      ["save", 2],
      ["save", 1],
    ]);
    expect(await x.comments(x.alice, docId)).toEqual(["private note"]);
    expect(await x.available(x.alice, docId)).toBeNull();
    expect(await x.all("docPublishUndos")).toEqual([]);
  });

  it("keeps what the publisher wrote after publishing, and the draft still saves", async () => {
    const x = await setup();
    const { docId } = await x.draft();
    await x.publish(docId);
    await x.save(x.alice, docId, 1, "third");
    await x.comment(x.alice, docId, "after");

    await x.undo(x.alice, docId);

    expect(await x.text(x.alice, docId)).toContain("third");
    expect(await x.comments(x.alice, docId)).toEqual(["private note", "after"]);
    const saved = await x.save(x.alice, docId, 4, "fourth");
    expect(saved.rev).toBe(5);
    const revs = (await x.revisions(x.alice, docId)).map((row) => row.bodyRev);
    expect(revs).toEqual([5, 4, 3, 2, 1]);
  });

  it("writes the live session's text first and ends the session", async () => {
    const x = await setup();
    const { docId } = await x.draft();
    await x.publish(docId);
    const { otEpoch } = await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.alice.mutation(api.docsCollab.submitSteps, {
      ...x.w,
      docId,
      otEpoch,
      version: 1,
      clientId: "a",
      steps: [insertText("typed live ")],
    });
    await x.undo(x.alice, docId);
    expect(await x.text(x.alice, docId)).toContain("typed live second");
    expect((await x.get(x.alice, docId))?.otSession).toBeUndefined();
  });

  it("hides the parked history and comments from the team, in reads and in the export", async () => {
    const x = await setup();
    const { docId } = await x.draft();
    const secret = (await x.revisions(x.alice, docId)).at(-1)!;
    const note = (await x.all("comments"))[0] as unknown as { id: string };
    await x.publish(docId);

    expect(await x.revisions(x.bob, docId)).toHaveLength(1);
    expect(await x.comments(x.bob, docId)).toEqual([]);
    for (const who of [x.bob, x.alice]) {
      await expect(
        who.query(api.docs.getDocRevision, { ...x.w, docId, revisionId: secret.id }),
      ).rejects.toMatchObject(code("NOT_FOUND"));
      await expect(
        who.mutation(api.comments.deleteComment, { ...x.op(), commentId: note.id }),
      ).rejects.toMatchObject(code("NOT_FOUND"));
    }
    expect(await x.available(x.bob, docId)).toBeNull();
    await expect(x.undo(x.bob, docId)).rejects.toMatchObject(unavailable);

    const [{ id: undoId }] = (await x.all("docPublishUndos")) as unknown as [{ id: string }];
    for (const table of ["docRevisions", "docRevisionBodies", "comments", "docPublishUndos"]) {
      const first = { workspaceId: x.s.workspaceId, table, cursor: null };
      const exports = {
        workspace: await x.t.query(internal.workspaceExport.exportPage, first),
        teammate: await x.t.query(internal.accountExport.exportPage, {
          ...first,
          memberId: x.s.bob.memberId,
        }),
      };
      for (const [name, page] of Object.entries(exports)) {
        expect(page.isDone, `${name} ${table}`).toBe(true);
        expect(page.lines.join("\n"), `${name} ${table}`).not.toMatch(
          new RegExp(`${undoId}|private note|first secret`),
        );
      }
      const publisher = await x.t.query(internal.accountExport.exportPage, {
        ...first,
        memberId: x.s.alice.memberId,
      });
      expect(publisher.lines.join("\n"), `publisher ${table}`).toContain(
        table === "docRevisionBodies" ? "first secret" : undoId,
      );
    }
    const exported = await x.t.query(internal.workspaceExport.exportPage, {
      workspaceId: x.s.workspaceId,
      table: "docRevisions",
      cursor: null,
    });
    expect(exported.lines).toHaveLength(1);
  });

  it("is a replay by operationId, also after the doc was published again", async () => {
    const x = await setup();
    const { docId } = await x.draft();
    await x.publish(docId);
    const args = { ...x.op(), docId };
    const first = await x.alice.mutation(api.docs.undoPublish, args);
    expect(await x.alice.mutation(api.docs.undoPublish, args)).toEqual(first);
    await x.publish(docId);
    expect(await x.alice.mutation(api.docs.undoPublish, args)).toEqual(first);
    expect((await x.get(x.alice, docId))?.scopeKey).toBe(x.scopeA);
    await x.undo(x.alice, docId);
    expect(await x.comments(x.alice, docId)).toEqual(["private note"]);
    const revs = (await x.revisions(x.alice, docId)).map((row) => row.bodyRev);
    expect(revs).toEqual([4, 3, 2, 1]);
  });

  it("falls back to the root when the draft's folder is gone", async () => {
    const x = await setup();
    const { docId, folderId } = await x.draft();
    await x.publish(docId);
    await x.alice.mutation(api.docFolders.archiveDocFolder, { ...x.op(), folderId });
    await x.undo(x.alice, docId);
    expect(await x.get(x.alice, docId)).not.toHaveProperty("folderId");
  });

  it("lets the member undo what their agent published", async () => {
    const x = await setup();
    const agent = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.s.alice.memberId,
      scopes: ["read", "drafts:write", "publish"],
    });
    const docId = newLogicalId();
    await runAsAgent(x.t, agent.keyHash, async (ctx) => {
      await createDoc(ctx, ctx.access, {
        operationId: newLogicalId(),
        docId,
        scopeKey: x.mine,
        title: "By the agent",
      });
      await publishAgentDoc(ctx, ctx.access, {
        operationId: newLogicalId(),
        docId,
        toScopeKey: x.scopeA,
      });
      await updateDoc(ctx, ctx.access, {
        operationId: newLogicalId(),
        docId,
        patch: { title: "Renamed by the agent" },
      });
    });
    expect(await x.available(x.alice, docId)).not.toBeNull();
    await x.undo(x.alice, docId);
    expect((await x.get(x.alice, docId))?.scopeKey).toBe(x.mine);
  });
});

describe("undo publish ends when someone else used the doc", () => {
  type World = Awaited<ReturnType<typeof setup>>;
  const cases: [string, (x: World, docId: string) => Promise<unknown>][] = [
    ["saves it", (x, docId) => x.save(x.bob, docId, 1, "bob's")],
    ["comments on it", (x, docId) => x.comment(x.bob, docId, "hi")],
    [
      "renames it",
      (x, docId) =>
        x.bob.mutation(api.docs.updateDoc, { ...x.op(), docId, patch: { title: "Ours" } }),
    ],
    [
      "types in it live",
      async (x, docId) => {
        const { otEpoch } = await x.bob.mutation(api.docsCollab.enterOt, { ...x.w, docId });
        await x.bob.mutation(api.docsCollab.submitSteps, {
          ...x.w,
          docId,
          otEpoch,
          version: 1,
          clientId: "b",
          steps: [insertText("bob ")],
        });
      },
    ],
    [
      "merges into a live session",
      async (x, docId) => {
        await x.alice.mutation(api.docsCollab.enterOt, { ...x.w, docId });
        await x.bob.mutation(api.docsCollab.mergeIncoming, {
          ...x.w,
          docId,
          baseBodyRev: 1,
          content: body("second, by bob"),
        });
      },
    ],
    [
      "has a draft of it",
      async (x, docId) => {
        await x.alice.mutation(api.docs.setDocEditMode, { ...x.op(), docId, mode: "publish" });
        await x.bob.mutation(api.changesets.saveDocDraft, {
          ...x.op(),
          changesetId: newLogicalId(),
          docId,
          baseRev: 1,
          contentJson: JSON.stringify(body("waiting")),
        });
      },
    ],
    ["links it to an issue", (x, docId) => x.issue(x.bob, x.s.teamA, { specDocId: docId })],
    [
      "links it to an issue as another document",
      (x, docId) => x.issue(x.bob, x.s.teamA, { docIds: [docId] }),
    ],
  ];
  it.each(cases)("a teammate %s", async (_name, act) => {
    const x = await setup();
    const { docId } = await x.draft();
    await x.publish(docId);
    await act(x, docId);
    expect(await x.available(x.alice, docId)).toBeNull();
    await expect(x.undo(x.alice, docId)).rejects.toMatchObject(unavailable);
    expect((await x.get(x.bob, docId))?.scopeKey).toBe(x.scopeA);
  });

  it("but not when a teammate only opens it", async () => {
    const x = await setup();
    const { docId } = await x.draft();
    await x.publish(docId);
    await x.bob.mutation(api.docsCollab.enterOt, { ...x.w, docId });
    await x.undo(x.alice, docId);
    expect(await x.get(x.bob, docId)).toBeNull();
  });

  it("and not once the teammate discarded their draft of it", async () => {
    const x = await setup();
    const { docId } = await x.draft();
    await x.publish(docId);
    await x.alice.mutation(api.docs.setDocEditMode, { ...x.op(), docId, mode: "publish" });
    const changesetId = newLogicalId();
    await x.bob.mutation(api.changesets.saveDocDraft, {
      ...x.op(),
      changesetId,
      docId,
      baseRev: 1,
      contentJson: JSON.stringify(body("waiting")),
    });
    expect(await x.available(x.alice, docId)).toBeNull();
    await x.bob.mutation(api.changesets.discardChangeset, { ...x.op(), changesetId });
    expect(await x.available(x.alice, docId)).not.toBeNull();
    await x.undo(x.alice, docId);
    expect(await x.get(x.bob, docId)).toBeNull();
  });

  it("waits for the publisher's own unpublished changes", async () => {
    const x = await setup();
    const { docId } = await x.draft();
    await x.publish(docId);
    await x.alice.mutation(api.docs.setDocEditMode, { ...x.op(), docId, mode: "publish" });
    await x.alice.mutation(api.changesets.saveDocDraft, {
      ...x.op(),
      changesetId: newLogicalId(),
      docId,
      baseRev: 1,
      contentJson: JSON.stringify(body("waiting")),
    });
    await expect(x.undo(x.alice, docId)).rejects.toMatchObject({
      data: { code: "CONFLICT", reason: "UNPUBLISHED_DRAFT" },
    });
  });
});

describe("the end of the undo window", () => {
  it("is 24 hours: the undo goes and the draft's history and comments are deleted", async () => {
    const x = await setup();
    const { docId } = await x.draft();
    await x.publish(docId);

    await vi.advanceTimersByTimeAsync(23 * HOUR);
    expect(await x.available(x.alice, docId)).not.toBeNull();
    vi.setSystemTime(Date.now() + 2 * HOUR);
    expect(await x.available(x.alice, docId)).toBeNull();
    await expect(x.undo(x.alice, docId)).rejects.toMatchObject(unavailable);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(await x.all("docPublishUndos")).toEqual([]);
    expect(await x.all("comments")).toEqual([]);
    expect(await x.all("docRevisions")).toHaveLength(1);
    const payloads = await x.all("docRevisionBodies");
    expect(payloads).toHaveLength(1);
    expect(JSON.stringify(payloads)).not.toContain("first secret");
  });

  it("does not touch a draft that was taken back", async () => {
    const x = await setup();
    const { docId } = await x.draft();
    await x.publish(docId);
    await x.undo(x.alice, docId);
    await x.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await x.comments(x.alice, docId)).toEqual(["private note"]);
    expect(await x.revisions(x.alice, docId)).toHaveLength(3);
  });

  it("is closed while the doc is in the Trash, and open again once restored", async () => {
    const x = await setup();
    const { docId } = await x.draft();
    await x.publish(docId);
    await x.alice.mutation(api.docs.deleteDoc, { ...x.op(), docId });
    expect(await x.available(x.alice, docId)).toBeNull();
    await expect(x.undo(x.alice, docId)).rejects.toMatchObject(unavailable);
    await x.alice.mutation(api.docs.restoreDoc, { ...x.op(), docId });
    expect(await x.available(x.alice, docId)).not.toBeNull();
  });

  it("goes at once when the doc is deleted for good", async () => {
    const x = await setup();
    const { docId } = await x.draft();
    await x.publish(docId);
    await x.alice.mutation(api.docs.deleteDoc, { ...x.op(), docId });
    await x.olivia.mutation(api.docs.purgeDoc, { ...x.op(), docId });
    for (let round = 0; round < 10; round += 1) {
      await vi.advanceTimersByTimeAsync(1000);
      await x.t.finishInProgressScheduledFunctions();
    }
    for (const table of ["docs", "docPublishUndos", "comments", "docRevisionBodies"] as const) {
      expect(await x.all(table), table).toEqual([]);
    }
  });

  it("parks a removed image with the draft and deletes it at the end", async () => {
    const x = await setup();
    const { docId } = await x.draft();
    const id = newLogicalId();
    await x.t.run(async (ctx) => {
      const storageId = await ctx.storage.store(new Blob(["x"]));
      await ctx.db.insert("attachments", {
        id,
        workspaceId: x.s.workspaceId,
        rootKind: "doc",
        rootId: docId,
        storageId,
        contentType: "image/png",
        size: 1,
        sha256: "x",
        uploadedBy: { kind: "member", id: x.s.alice.memberId },
        state: "orphaned",
        createdAt: Date.now(),
        orphanedAt: Date.now(),
      });
    });
    const rootOf = async () =>
      ((await x.all("attachments"))[0] as unknown as { rootId: string } | undefined)?.rootId;
    await x.publish(docId);
    expect(await rootOf()).not.toBe(docId);
    await x.undo(x.alice, docId);
    expect(await rootOf()).toBe(docId);
    await x.publish(docId);
    const [undo] = (await x.all("docPublishUndos")) as unknown as { id: string }[];
    await x.t.mutation(internal.trashRetention.dropPublishUndo, {
      workspaceId: x.s.workspaceId,
      undoId: undo!.id,
    });
    expect(await x.all("attachments")).toEqual([]);
  });
});
