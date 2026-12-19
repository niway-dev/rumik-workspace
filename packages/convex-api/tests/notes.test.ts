import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it } from "vitest";
import { api } from "../convex/_generated/api";
import { AGENT_ROUTES } from "../convex/lib/agentRoutes";
import { buildGuardedCtx } from "../convex/lib/guard";
import { BOOTSTRAP_TABLES, ROOT_KINDS } from "../convex/lib/rootKinds";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { code, feedSetup } from "./feed";

const MAX_BYTES = 524_288;
const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
const docOfSize = (size: number) => doc("a".repeat(size - bytes(doc(""))));

async function setup() {
  const x = await feedSetup();
  const { s, w, t, as } = x;
  const alice = as(s.alice);
  const bob = as(s.bob);
  const carol = as(s.carol); // an admin in no team
  const olivia = as(s.olivia); // the owner
  const aliceScope = `user:${s.alice.memberId}`;

  const create = (
    who: typeof alice,
    noteId = newLogicalId(),
    extra: Record<string, unknown> = {},
    operationId = newLogicalId(),
  ) =>
    who
      .mutation(api.notes.createNote, {
        ...w,
        operationId,
        noteId,
        title: "Standup",
        mode: "quick",
        ...extra,
      })
      .then((result) => ({ ...result, noteId, operationId }));
  const save = (
    who: typeof alice,
    noteId: string,
    content: unknown,
    baseRev: number,
    operationId = newLogicalId(),
  ) => who.mutation(api.notes.saveNoteBody, { ...w, operationId, noteId, baseRev, content });
  const noteRows = () => t.run((ctx) => ctx.db.query("notes").collect());
  const bodyRows = () => t.run((ctx) => ctx.db.query("noteBodies").collect());
  const opsOf = (scope: string) =>
    t.run(async (ctx) =>
      (await ctx.db.query("operations").collect()).filter((op) => op.scopeKey === scope),
    );
  return { ...x, alice, bob, carol, olivia, aliceScope, create, save, noteRows, bodyRows, opsOf };
}

describe("notes: registries", () => {
  it("registers note as its own root kind and bootstraps only the notes table, never bodies", () => {
    expect(ROOT_KINDS.note.table).toBe("notes");
    expect(BOOTSTRAP_TABLES.user).toContain("notes");
    expect(BOOTSTRAP_TABLES.ws).not.toContain("notes");
    expect(BOOTSTRAP_TABLES.team).not.toContain("notes");
    const everyBootstrapTable: string[] = Object.values(BOOTSTRAP_TABLES).flat();
    expect(everyBootstrapTable).not.toContain("noteBodies");
    expect(Object.values(ROOT_KINDS).map((kind) => kind.table)).not.toContain("noteBodies");
  });

  it("does not widen the root kind of bodies: a body of a note is not an issue or doc child", async () => {
    const { w, alice, create } = await setup();
    const { noteId } = await create(alice);
    await expect(
      alice.mutation(api.bodies.saveBody, {
        ...w,
        operationId: newLogicalId(),
        rootKind: "note",
        rootId: noteId,
        baseRev: 0,
        content: doc("x"),
      }),
    ).rejects.toThrow();
  });
});

describe("notes: createNote", () => {
  it("creates the note in the caller's user scope and allocates no DOC-N", async () => {
    const { t, s, alice, aliceScope, create, noteRows } = await setup();
    const countersBefore = await t.run((ctx) => ctx.db.query("docCounters").collect());
    const docsBefore = await t.run((ctx) => ctx.db.query("docs").collect());

    const { noteId, rev } = await create(alice, undefined, { tags: ["Idea", "idea", "work"] });

    expect(rev).toBe(1);
    const rows = await noteRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: noteId,
      workspaceId: s.workspaceId,
      scopeKey: aliceScope,
      rev: 1,
      title: "Standup",
      mode: "quick",
      tags: ["idea", "work"],
      createdBy: { kind: "member", id: s.alice.memberId },
    });
    // No document number was drawn and no doc row exists.
    expect(await t.run((ctx) => ctx.db.query("docCounters").collect())).toEqual(countersBefore);
    expect(await t.run((ctx) => ctx.db.query("docs").collect())).toEqual(docsBefore);
  });

  it("appends one create operation whose patch is the full row, in the user scope", async () => {
    const { alice, aliceScope, create, opsOf, noteRows } = await setup();
    const { noteId, operationId } = await create(alice);
    const ops = await opsOf(aliceScope);
    expect(ops).toHaveLength(1);
    expect(ops[0]).toMatchObject({
      kind: "create",
      rootKind: "note",
      rootId: noteId,
      entityKind: "note",
      entityId: noteId,
      rootRev: 1,
      operationId,
    });
    const [row] = await noteRows();
    const { _id, _creationTime, ...logical } = row!;
    expect(ops[0]!.patch).toEqual(logical);
  });

  it("replays idempotently by operationId", async () => {
    const { alice, aliceScope, create, noteRows, opsOf } = await setup();
    const first = await create(alice);
    const again = await create(alice, first.noteId, {}, first.operationId);
    expect(again).toMatchObject({ noteId: first.noteId, rev: 1 });
    expect(await noteRows()).toHaveLength(1);
    expect(await opsOf(aliceScope)).toHaveLength(1);
  });

  it("refuses a reused operationId for another note and a noteId owned by someone else", async () => {
    const { alice, bob, create } = await setup();
    const first = await create(alice);
    await expect(create(alice, newLogicalId(), {}, first.operationId)).rejects.toMatchObject(
      code("CONFLICT"),
    );
    // Bob cannot learn that the id exists, he only cannot use it.
    await expect(create(bob, first.noteId)).rejects.toMatchObject(code("CONFLICT"));
  });

  it("validates ids, title, mode and tags", async () => {
    const { w, alice, create, noteRows } = await setup();
    await expect(create(alice, "not-a-uuid")).rejects.toMatchObject(code("VALIDATION"));
    await expect(create(alice, newLogicalId(), {}, "not-a-uuid")).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(create(alice, newLogicalId(), { title: "x".repeat(201) })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(create(alice, newLogicalId(), { tags: ["bad tag!"] })).rejects.toMatchObject(
      code("VALIDATION"),
    );
    await expect(create(alice, newLogicalId(), { mode: "huddle" })).rejects.toThrow();
    // An empty title is allowed: the UI falls back to a timestamp.
    await create(alice, newLogicalId(), { title: "  " });
    expect((await noteRows()).map((row) => row.title)).toEqual([""]);
    void w;
  });

  it("never accepts a scope from the client", async () => {
    const { s, w, alice, bob, noteRows } = await setup();
    await expect(
      alice.mutation(api.notes.createNote, {
        ...w,
        operationId: newLogicalId(),
        noteId: newLogicalId(),
        title: "x",
        mode: "quick",
        scopeKey: `user:${s.bob.memberId}`,
      }),
    ).rejects.toThrow();
    expect(await noteRows()).toEqual([]);
    void bob;
  });

  it("the policy layer refuses a note row in any scope but the caller's own user scope", async () => {
    const { t, s, noteRows } = await setup();
    const identity = {
      tokenIdentifier: s.alice.identity.tokenIdentifier,
      email: s.alice.identity.email,
      name: null,
    };
    const row = (scopeKey: string) => ({
      id: newLogicalId(),
      workspaceId: s.workspaceId,
      scopeKey,
      rev: 1,
      createdAt: 1,
      updatedAt: 1,
      createdBy: { kind: "member" as const, id: s.alice.memberId },
      title: "",
      mode: "quick" as const,
      tags: [],
    });
    for (const scope of ["ws", `team:${s.teamA}`, `user:${s.bob.memberId}`]) {
      await expect(
        t.run(async (ctx) => {
          const guarded = await buildGuardedCtx(ctx, identity, s.workspaceId);
          await guarded.db.insert("notes", row(scope));
        }),
      ).rejects.toMatchObject(code("FORBIDDEN"));
    }
    expect(await noteRows()).toEqual([]);
  });
});

describe("notes: saveNoteBody and getNoteBody", () => {
  it("saves the first body as rev 1 and the next as rev 2, readable by the owner", async () => {
    const { alice, w, create, save, bodyRows, noteRows } = await setup();
    const { noteId } = await create(alice);

    expect(await save(alice, noteId, doc("one"), 0)).toEqual({ rev: 1 });
    expect(await save(alice, noteId, doc("two"), 1)).toEqual({ rev: 2 });

    const body = await alice.query(api.notes.getNoteBody, { ...w, noteId });
    expect(body).toMatchObject({ noteId, rev: 2, content: doc("two") });
    const rows = await bodyRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: noteId, noteId, rev: 2 });
    expect(JSON.parse(rows[0]!.contentJson)).toEqual(doc("two"));
    // Each save bumps the note's own rev: create 1, then two saves.
    expect((await noteRows())[0]!.rev).toBe(3);
  });

  it("getNoteBody is null before the first save", async () => {
    const { alice, w, create } = await setup();
    const { noteId } = await create(alice);
    expect(await alice.query(api.notes.getNoteBody, { ...w, noteId })).toBeNull();
  });

  it("refreshes the excerpt with at most 240 characters of plain text", async () => {
    const { alice, create, save, noteRows } = await setup();
    const { noteId } = await create(alice);
    const content = {
      type: "doc",
      content: [
        { type: "heading", attrs: { level: 1 }, content: [{ type: "text", text: "Plan" }] },
        { type: "paragraph", content: [{ type: "text", text: "b".repeat(400) }] },
      ],
    };
    await save(alice, noteId, content, 0);
    const excerpt = (await noteRows())[0]!.excerpt!;
    expect(excerpt.startsWith("Plan bbb")).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(240);
    expect(excerpt.length).toBeGreaterThan(200);
  });

  it("rejects a stale baseRev with CONFLICT and keeps the stored body", async () => {
    const { alice, create, save, bodyRows } = await setup();
    const { noteId } = await create(alice);
    await save(alice, noteId, doc("one"), 0);
    await expect(save(alice, noteId, doc("stale"), 0)).rejects.toMatchObject({
      data: { code: "CONFLICT", currentRev: 1 },
    });
    await expect(save(alice, noteId, doc("ahead"), 5)).rejects.toMatchObject(code("CONFLICT"));
    expect(JSON.parse((await bodyRows())[0]!.contentJson)).toEqual(doc("one"));
  });

  it("replays idempotently by operationId, even after the body moved on", async () => {
    const { alice, aliceScope, create, save, bodyRows, opsOf } = await setup();
    const { noteId } = await create(alice);
    const operationId = newLogicalId();
    expect(await save(alice, noteId, doc("one"), 0, operationId)).toEqual({ rev: 1 });
    const opsAfterFirst = (await opsOf(aliceScope)).length;
    expect(await save(alice, noteId, doc("one"), 0, operationId)).toEqual({ rev: 1 });
    expect((await opsOf(aliceScope)).length).toBe(opsAfterFirst);
    expect((await bodyRows())[0]!.rev).toBe(1);

    // Once another save moved the body on, the replay must not hand back that save's revision.
    await save(alice, noteId, doc("two"), 1);
    await expect(save(alice, noteId, doc("one"), 0, operationId)).rejects.toMatchObject({
      data: { code: "CONFLICT", currentRev: 2 },
    });
    expect((await bodyRows())[0]!.rev).toBe(2);
  });

  it("carries updatedAt on the metadata operations so replicas sort by the last edit", async () => {
    const { alice, aliceScope, create, save, opsOf } = await setup();
    const { noteId } = await create(alice);
    await save(alice, noteId, doc("one"), 0);
    const ops = await opsOf(aliceScope);
    const meta = ops.filter((op) => op.entityKind === "note" && op.kind === "update");
    expect(meta.length).toBeGreaterThan(0);
    for (const op of meta)
      expect(typeof (op.patch as { updatedAt?: unknown }).updatedAt).toBe("number");
  });

  it("rejects an operationId used by another operation", async () => {
    const { alice, create, save } = await setup();
    const a = await create(alice);
    const b = await create(alice);
    const operationId = newLogicalId();
    await save(alice, a.noteId, doc("one"), 0, operationId);
    await expect(save(alice, b.noteId, doc("one"), 0, operationId)).rejects.toMatchObject(
      code("CONFLICT"),
    );
  });

  it("accepts exactly 512 KiB and rejects one byte more", async () => {
    const { alice, create, save, bodyRows } = await setup();
    const { noteId } = await create(alice);
    expect(bytes(docOfSize(MAX_BYTES))).toBe(MAX_BYTES);
    await expect(save(alice, noteId, docOfSize(MAX_BYTES + 1), 0)).rejects.toMatchObject(
      code("VALIDATION"),
    );
    expect(await bodyRows()).toEqual([]);
    expect(await save(alice, noteId, docOfSize(MAX_BYTES), 0)).toEqual({ rev: 1 });
  });

  it("rejects content that is not a ProseMirror document", async () => {
    const { alice, create, save } = await setup();
    const { noteId } = await create(alice);
    for (const bad of ["text", null, [], { type: "paragraph" }]) {
      await expect(save(alice, noteId, bad, 0)).rejects.toMatchObject(code("VALIDATION"));
    }
    await expect(save(alice, noteId, doc("x"), -1)).rejects.toMatchObject(code("VALIDATION"));
  });

  it("does not reserve workspaceStorage bytes", async () => {
    const { t, alice, create, save } = await setup();
    const before = await t.run((ctx) => ctx.db.query("workspaceStorage").collect());
    const { noteId } = await create(alice);
    await save(alice, noteId, docOfSize(100_000), 0);
    expect(await t.run((ctx) => ctx.db.query("workspaceStorage").collect())).toEqual(before);
  });
});

describe("notes: updateNote, archiveNote and the lists", () => {
  it("updates title, tags and mode, replays, and ignores a no-op", async () => {
    const { w, alice, aliceScope, create, noteRows, opsOf } = await setup();
    const { noteId } = await create(alice);
    const operationId = newLogicalId();
    const patch = { title: " Retro ", tags: ["Team"], mode: "meeting" as const };
    expect(
      await alice.mutation(api.notes.updateNote, { ...w, operationId, noteId, patch }),
    ).toEqual({ rev: 2 });
    expect(
      await alice.mutation(api.notes.updateNote, { ...w, operationId, noteId, patch }),
    ).toEqual({ rev: 2 });
    expect((await noteRows())[0]).toMatchObject({
      title: "Retro",
      tags: ["team"],
      mode: "meeting",
      rev: 2,
    });
    expect((await opsOf(aliceScope)).map((op) => op.kind)).toEqual(["create", "update"]);
    // Same values again change nothing and append nothing.
    expect(
      await alice.mutation(api.notes.updateNote, {
        ...w,
        operationId: newLogicalId(),
        noteId,
        patch: { title: "Retro" },
      }),
    ).toEqual({ rev: 2 });
    expect((await opsOf(aliceScope)).length).toBe(2);
    await expect(
      alice.mutation(api.notes.updateNote, {
        ...w,
        operationId: newLogicalId(),
        noteId,
        patch: {},
      }),
    ).rejects.toMatchObject(code("VALIDATION"));
  });

  it("archives a note: it leaves the list, takes no body save and the archive replays", async () => {
    const { w, alice, aliceScope, create, save, noteRows, opsOf } = await setup();
    const keep = await create(alice);
    const gone = await create(alice);
    const operationId = newLogicalId();
    const archive = () =>
      alice.mutation(api.notes.archiveNote, { ...w, operationId, noteId: gone.noteId });
    expect(await archive()).toBeNull();
    expect(await archive()).toBeNull();
    const archived = (await noteRows()).find((row) => row.id === gone.noteId)!;
    expect(archived.archivedAt).toBeTypeOf("number");
    expect((await opsOf(aliceScope)).filter((op) => op.kind === "archive")).toHaveLength(1);

    const listed = await alice.query(api.notes.listNotes, w);
    expect(listed.map((row) => row.id)).toEqual([keep.noteId]);
    await expect(save(alice, gone.noteId, doc("late"), 0)).rejects.toMatchObject(code("CONFLICT"));
  });

  it("getNote and listNotes return the caller's own notes without system fields", async () => {
    const { w, alice, create } = await setup();
    const { noteId } = await create(alice);
    const note = await alice.query(api.notes.getNote, { ...w, noteId });
    expect(note).toMatchObject({ id: noteId, title: "Standup" });
    expect(note).not.toHaveProperty("_id");
    expect((await alice.query(api.notes.listNotes, w)).map((row) => row.id)).toEqual([noteId]);
  });
});

describe("notes: nobody else reads or writes a member's notes", () => {
  it("a teammate and a workspace admin get nothing and cannot write", async () => {
    const { w, alice, bob, carol, olivia, create, save, noteRows, bodyRows } = await setup();
    const { noteId } = await create(alice);
    await save(alice, noteId, doc("private thought"), 0);

    for (const other of [bob, carol, olivia]) {
      expect(await other.query(api.notes.listNotes, w)).toEqual([]);
      await expect(other.query(api.notes.getNote, { ...w, noteId })).rejects.toMatchObject(
        code("NOT_FOUND"),
      );
      expect(await other.query(api.notes.getNoteBody, { ...w, noteId })).toBeNull();
      await expect(save(other, noteId, doc("hijack"), 1)).rejects.toMatchObject(code("NOT_FOUND"));
      await expect(
        other.mutation(api.notes.updateNote, {
          ...w,
          operationId: newLogicalId(),
          noteId,
          patch: { title: "mine now" },
        }),
      ).rejects.toMatchObject(code("NOT_FOUND"));
      await expect(
        other.mutation(api.notes.archiveNote, { ...w, operationId: newLogicalId(), noteId }),
      ).rejects.toMatchObject(code("NOT_FOUND"));
    }
    expect((await noteRows())[0]).toMatchObject({ title: "Standup", rev: 2 });
    expect(JSON.parse((await bodyRows())[0]!.contentJson)).toEqual(doc("private thought"));
  });

  it("the policy layer hides both tables from a teammate and an admin and refuses their writes", async () => {
    const { t, s, alice, create, save } = await setup();
    const { noteId } = await create(alice);
    await save(alice, noteId, doc("private thought"), 0);
    for (const other of [s.bob, s.carol, s.olivia]) {
      const identity = {
        tokenIdentifier: other.identity.tokenIdentifier,
        email: other.identity.email,
        name: null,
      };
      await t.run(async (ctx) => {
        const guarded = await buildGuardedCtx(ctx, identity, s.workspaceId);
        expect(await guarded.db.query("notes").collect()).toEqual([]);
        expect(await guarded.db.query("noteBodies").collect()).toEqual([]);
        await expect(
          guarded.db.insert("noteBodies", {
            id: newLogicalId(),
            workspaceId: s.workspaceId,
            scopeKey: `user:${s.alice.memberId}`,
            noteId,
            rev: 1,
            contentJson: "{}",
            updatedAt: 1,
            headRev: 1,
          }),
        ).rejects.toMatchObject(code("FORBIDDEN"));
      });
    }
  });
});

describe("notes: agents", () => {
  it.each([false, true])(
    "an agent key (personalScope %s) of the owner reads and writes neither notes nor noteBodies",
    async (personalScope) => {
      const { t, s, alice, create, save } = await setup();
      const { noteId } = await create(alice);
      await save(alice, noteId, doc("private thought"), 0);
      const { keyHash } = await seedAgent(t, {
        workspaceId: s.workspaceId,
        memberId: s.alice.memberId,
        personalScope,
        scopes: ["read", "drafts:write", "publish", "lease"],
      });
      await runAsAgent(t, keyHash, async ({ db, rawDb }) => {
        expect(await db.query("notes").collect()).toEqual([]);
        expect(await db.query("noteBodies").collect()).toEqual([]);
        const note = (await rawDb.query("notes").first())!;
        const body = (await rawDb.query("noteBodies").first())!;
        await expect(db.patch(note._id, { title: "agent" })).rejects.toThrow();
        await expect(db.patch(body._id, { contentJson: "{}" })).rejects.toThrow();
        await expect(db.delete(note._id)).rejects.toThrow();
        const { _id, _creationTime, ...row } = note;
        await expect(db.insert("notes", { ...row, id: newLogicalId() })).rejects.toMatchObject({
          data: { code: "FORBIDDEN", reason: "agent" },
        });
        const { _id: _b, _creationTime: _c, ...bodyRow } = body;
        await expect(
          db.insert("noteBodies", { ...bodyRow, id: newLogicalId() }),
        ).rejects.toMatchObject({ data: { code: "FORBIDDEN", reason: "agent" } });
      });
      // The agent changed nothing.
      const rows = await t.run((ctx) => ctx.db.query("notes").collect());
      expect(rows).toHaveLength(1);
      expect(rows[0]!.title).toBe("Standup");
    },
  );

  it("no agent route, catalog entry or agent model module names notes", async () => {
    expect(JSON.stringify(AGENT_ROUTES.map((route) => route.name))).not.toMatch(/note/i);
    const sources = import.meta.glob(
      ["../convex/lib/agentRoutes.ts", "../convex/agentApi.ts", "../convex/model/agent*.ts"],
      { query: "?raw", import: "default", eager: true },
    ) as Record<string, string>;
    expect(Object.keys(sources).length).toBeGreaterThanOrEqual(5);
    for (const [path, source] of Object.entries(sources)) {
      expect(source, path).not.toMatch(/noteBodies|["'`]notes["'`]|\bnotes:/);
    }
  });
});

describe("notes: the sync feed", () => {
  it("puts the note in the owner's user bootstrap and feed, never the body rows or full text", async () => {
    const { s, alice, bob, aliceScope, create, save, bootstrapAll, pull, heads } = await setup();
    const tail = "TAIL-SECRET-PAST-THE-EXCERPT";
    const { noteId } = await create(alice);
    await save(alice, noteId, doc(`${"x".repeat(300)}${tail}`), 0);

    const boot = await bootstrapAll(alice, aliceScope);
    expect(boot.rows.map((entry) => entry.table)).toEqual(["notes"]);
    expect(boot.rows[0]!.row).toMatchObject({ id: noteId, scopeKey: aliceScope });
    expect(boot.rows[0]!.row).not.toHaveProperty("_id");
    expect(JSON.stringify(boot.rows)).not.toContain(tail);

    const h = await heads(alice);
    const result = await pull(alice, h.accessVersion, { ...h.heads, [aliceScope]: 0 });
    if (result.kind !== "ok") throw new Error("expected ok");
    const ops = result.scopes.find((scope) => scope.scopeKey === aliceScope)!.ops;
    expect(ops.map((op) => [op.kind, op.entityKind])).toEqual([
      ["create", "note"],
      ["pointer", "body"],
      ["update", "note"],
    ]);
    const pointer = ops[1]!;
    expect(Object.keys(pointer.patch).sort()).toEqual(["child", "headRev"]);
    expect(pointer.patch.child).toBe("body");
    expect(pointer.rootKind).toBe("note");
    // Only the note row's own excerpt rides the feed, never the body past it.
    expect(Object.keys(ops[2]!.patch)).toEqual(["excerpt", "updatedAt"]);
    expect(JSON.stringify(ops)).not.toContain(tail);
    expect(JSON.stringify(ops)).not.toContain("noteBodies");

    // A teammate holds no user scope of Alice's: it is not warm for them and bootstraps nothing.
    await expect(bootstrapAll(bob, aliceScope)).rejects.toMatchObject(code("ACCESS_LOST"));
    const bobHeads = await heads(bob);
    expect(Object.keys(bobHeads.heads)).not.toContain(aliceScope);
    expect(s.bob.memberId).not.toBe(s.alice.memberId);
  });

  it("an admin cannot fetch another member's note root either", async () => {
    const { w, alice, carol, create } = await setup();
    const { noteId } = await create(alice);
    expect(
      await carol.query(api.sync.fetchRoot, { ...w, rootKind: "note", rootId: noteId }),
    ).toEqual({ kind: "gone" });
    const mine = await alice.query(api.sync.fetchRoot, { ...w, rootKind: "note", rootId: noteId });
    expect(mine.kind).toBe("ok");
  });
});
