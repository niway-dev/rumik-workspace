import type { OfflineDocDraft, OfflineNoteDraft } from "@rumik/domain/repositories";
import { describe, expect, it } from "vitest";
import { isSqliteFull } from "../sql-db";
import { SqliteReplicaCore } from "../sqlite-replica-core";
import { openMemoryDb } from "./memoryDb";

const docDraft = (overrides: Partial<OfflineDocDraft> = {}): OfflineDocDraft => ({
  docId: "doc-1",
  scopeKey: "team:A",
  baseBodyRev: 2,
  baseContent: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "doc base" }] }],
  },
  draftContent: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "doc draft" }] }],
  },
  updatedAt: 10,
  ...overrides,
});

const noteDraft = (overrides: Partial<OfflineNoteDraft> = {}): OfflineNoteDraft => ({
  noteId: "note-1",
  scopeKey: "user:m1",
  baseBodyRev: 4,
  baseContent: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "note base" }] }],
  },
  draftContent: {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "note draft" }] }],
  },
  updatedAt: 20,
  ...overrides,
});

const replacingText = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

describe("replaceOfflineDraft", () => {
  it("replaces every column of an existing doc draft, including its scope and merge base", async () => {
    const core = SqliteReplicaCore.open(await openMemoryDb());
    await core.putOfflineDraft(docDraft());

    const replacement = docDraft({
      scopeKey: "team:B",
      baseBodyRev: 9,
      baseContent: replacingText("new base"),
      draftContent: replacingText("new draft"),
      updatedAt: 42,
    });
    await core.replaceOfflineDraft(replacement);

    expect(await core.getOfflineDraft("doc-1")).toEqual(replacement);
    expect(await core.listOfflineDrafts()).toEqual([replacement]);
  });

  it("replaces every column of an existing note draft, including its scope and merge base", async () => {
    const core = SqliteReplicaCore.open(await openMemoryDb());
    await core.putOfflineNoteDraft(noteDraft());

    const replacement = noteDraft({
      scopeKey: "user:m2",
      baseBodyRev: 7,
      baseContent: replacingText("new base"),
      draftContent: replacingText("new draft"),
      updatedAt: 84,
    });
    await core.replaceOfflineNoteDraft(replacement);

    expect(await core.getOfflineNoteDraft("note-1")).toEqual(replacement);
    expect(await core.listOfflineNoteDrafts()).toEqual([replacement]);
  });

  it("inserts the doc and note draft when the store holds no copy of it yet", async () => {
    const core = SqliteReplicaCore.open(await openMemoryDb());
    const doc = docDraft();
    const note = noteDraft();

    await core.replaceOfflineDraft(doc);
    await core.replaceOfflineNoteDraft(note);

    expect(await core.getOfflineDraft("doc-1")).toEqual(doc);
    expect(await core.getOfflineNoteDraft("note-1")).toEqual(note);
  });

  it("keeps the stored doc and note drafts intact when the replacement draft is invalid", async () => {
    const core = SqliteReplicaCore.open(await openMemoryDb());
    const storedDoc = docDraft();
    const storedNote = noteDraft();
    await core.putOfflineDraft(storedDoc);
    await core.putOfflineNoteDraft(storedNote);

    await expect(
      core.replaceOfflineDraft({ ...storedDoc, draftContent: replacingText("bad"), updatedAt: -1 }),
    ).rejects.toThrow(/updatedAt/);
    await expect(
      core.replaceOfflineDraft({
        ...storedDoc,
        draftContent: replacingText("bad"),
        baseBodyRev: 1.5,
      }),
    ).rejects.toThrow(/baseBodyRev/);
    await expect(
      core.replaceOfflineNoteDraft({
        ...storedNote,
        draftContent: replacingText("bad"),
        updatedAt: Number.NaN,
      }),
    ).rejects.toThrow(/updatedAt/);
    await expect(
      core.replaceOfflineNoteDraft({
        ...storedNote,
        draftContent: replacingText("bad"),
        baseBodyRev: -2,
      }),
    ).rejects.toThrow(/baseBodyRev/);

    expect(await core.getOfflineDraft("doc-1")).toEqual(storedDoc);
    expect(await core.getOfflineNoteDraft("note-1")).toEqual(storedNote);
  });

  it("keeps the stored doc and note drafts intact when SQLite rejects the replacement insert", async () => {
    const db = await openMemoryDb();
    const core = SqliteReplicaCore.open(db);
    const storedDoc = docDraft();
    const storedNote = noteDraft();
    await core.putOfflineDraft(storedDoc);
    await core.putOfflineNoteDraft(storedNote);
    db.exec(`CREATE TRIGGER fail_doc_replace BEFORE INSERT ON offline_doc_drafts
             BEGIN SELECT RAISE(ABORT, 'doc replacement failed'); END`);
    db.exec(`CREATE TRIGGER fail_note_replace BEFORE INSERT ON offline_note_drafts
             BEGIN SELECT RAISE(ABORT, 'note replacement failed'); END`);

    await expect(
      core.replaceOfflineDraft(docDraft({ scopeKey: "team:B", updatedAt: 99 })),
    ).rejects.toThrow(/doc replacement failed/);
    await expect(
      core.replaceOfflineNoteDraft(noteDraft({ scopeKey: "user:m2", updatedAt: 99 })),
    ).rejects.toThrow(/note replacement failed/);

    expect(await core.getOfflineDraft("doc-1")).toEqual(storedDoc);
    expect(await core.listOfflineDrafts()).toEqual([storedDoc]);
    expect(await core.getOfflineNoteDraft("note-1")).toEqual(storedNote);
    expect(await core.listOfflineNoteDrafts()).toEqual([storedNote]);
  });

  it("keeps the stored doc draft intact when the replacement hits SQLITE_FULL", async () => {
    const db = await openMemoryDb();
    const core = SqliteReplicaCore.open(db);
    const storedDoc = docDraft();
    await core.putOfflineDraft(storedDoc);
    const [pageCount] = db.exec({
      sql: "PRAGMA page_count",
      rowMode: "object",
      returnValue: "resultRows",
    }) as { page_count: number }[];
    if (pageCount === undefined) throw new Error("PRAGMA page_count returned no row");
    db.exec(`PRAGMA max_page_count = ${pageCount.page_count}`);

    const error = await core
      .replaceOfflineDraft(
        docDraft({
          scopeKey: "team:B",
          baseBodyRev: 99,
          draftContent: replacingText("x".repeat(200_000)),
          updatedAt: 99,
        }),
      )
      .then(
        () => null,
        (reason: unknown) => reason,
      );

    expect(isSqliteFull(error)).toBe(true);
    expect(await core.getOfflineDraft("doc-1")).toEqual(storedDoc);
    expect(await core.listOfflineDrafts()).toEqual([storedDoc]);
  });
});
