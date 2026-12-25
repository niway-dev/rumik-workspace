import { describe, expect, it, vi } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { discardedChangesetsOf, docProposalsOf, finishChangesetDoc } from "../doc-proposals";
import { mergeReviewCopy } from "../offline-doc-merge";

const row = (id: string, data: Record<string, unknown>): LocalRow =>
  ({ id, table: "x", scopeKey: "user:m1", data }) as unknown as LocalRow;
const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});
const changeset = (id: string, extra: Record<string, unknown> = {}) =>
  row(id, { status: "open", source: "cli", name: `docs push ${id}`, updatedAt: 5, ...extra });
const op = (id: string, changesetId: string, patch: unknown, extra: Record<string, unknown> = {}) =>
  row(id, {
    changesetId,
    seq: 1,
    opType: "update",
    targetKind: "doc",
    targetId: "d1",
    targetScopeKey: "team:t1",
    baseRev: 3,
    patch,
    ...extra,
  });

describe("docProposalsOf", () => {
  it("reads an agent's body proposal with its base text and property edits", () => {
    const proposals = docProposalsOf(
      [changeset("c1")],
      [
        op("o1", "c1", {
          contentJson: JSON.stringify(doc("mine")),
          baseContentJson: JSON.stringify(doc("base")),
          title: "New title",
        }),
      ],
      "d1",
    );
    expect(proposals).toEqual([
      expect.objectContaining({
        changesetId: "c1",
        source: "cli",
        scopeKey: "team:t1",
        baseRev: 3,
        content: doc("mine"),
        baseContent: doc("base"),
        metaKeys: ["title"],
      }),
    ]);
  });

  it("dates a draft replaced in place by its last save, not by when it was made", () => {
    const [proposal] = docProposalsOf(
      [changeset("c1", { source: "app", updatedAt: 900 })],
      [
        op(
          "o1",
          "c1",
          { contentJson: JSON.stringify(doc("mine")) },
          { createdAt: 100, savedAt: 900 },
        ),
      ],
      "d1",
    );
    expect(proposal?.savedAt).toBe(900);
  });

  it("has no base text when the agent sent none", () => {
    const [proposal] = docProposalsOf(
      [changeset("c1")],
      [op("o1", "c1", { contentJson: JSON.stringify(doc("mine")) })],
      "d1",
    );
    expect(proposal?.baseContent).toBeNull();
  });

  it("skips other docs, property-only ops, bad JSON, closed changesets and rejected writes", () => {
    const body = { contentJson: JSON.stringify(doc("x")) };
    const proposals = docProposalsOf(
      [
        changeset("other-doc"),
        changeset("props"),
        changeset("bad"),
        changeset("closed", { status: "published" }),
        changeset("archived", { archivedAt: 9 }),
        changeset("rejected-cs", { pendingOperationId: "op-bad-cs" }),
        changeset("rejected-op"),
      ],
      [
        op("a", "other-doc", body, { targetId: "d2" }),
        op("b", "props", { title: "Only a title" }),
        op("c", "bad", { contentJson: "{nope" }),
        op("d", "closed", body),
        op("e", "archived", body),
        op("f", "rejected-cs", body),
        op("g", "rejected-op", body, { pendingOperationId: "op-bad-row" }),
      ],
      "d1",
      new Set(["op-bad-cs", "op-bad-row"]),
    );
    expect(proposals).toEqual([]);
  });

  it("accepts app, file, cli and mcp sources with savedAt, and reads each doc of an old mixed changeset", () => {
    const one = (text: string) => ({ contentJson: JSON.stringify(doc(text)) });
    const rows = [
      changeset("file-cs", { source: "file", name: "DOC-1 Launch", updatedAt: 10 }),
      changeset("app-cs", { source: "app", name: "DOC-1 Launch", updatedAt: 20 }),
      changeset("mix-cs", { source: "file", name: "File edits 2026-12-01", updatedAt: 5 }),
    ];
    const ops = [
      op("o1", "file-cs", one("from file"), { createdAt: 15 }),
      op("o2", "app-cs", one("from app"), { createdAt: 25 }),
      op("o3", "mix-cs", one("mix d1"), { seq: 1, targetId: "d1", createdAt: 7 }),
      op("o4", "mix-cs", one("mix d2"), { seq: 2, targetId: "d2", createdAt: 8 }),
    ];
    const d1Proposals = docProposalsOf(rows, ops, "d1");
    expect(d1Proposals.map((p) => [p.changesetId, p.source, p.savedAt])).toEqual([
      ["app-cs", "app", 25],
      ["file-cs", "file", 15],
      ["mix-cs", "file", 7],
    ]);
    const d2Proposals = docProposalsOf(rows, ops, "d2");
    expect(d2Proposals.map((p) => [p.changesetId, p.source, p.savedAt])).toEqual([
      ["mix-cs", "file", 8],
    ]);
  });

  it("uses the last op of a changeset and lists the newest changeset first", () => {
    const one = (text: string) => ({ contentJson: JSON.stringify(doc(text)) });
    const proposals = docProposalsOf(
      [changeset("old", { updatedAt: 1 }), changeset("new", { updatedAt: 9, source: "mcp" })],
      [
        op("o1", "old", one("first"), { seq: 1 }),
        op("o2", "old", one("second"), { seq: 2 }),
        op("o3", "new", one("newest")),
      ],
      "d1",
    );
    expect(proposals.map((p) => p.changesetId)).toEqual(["new", "old"]);
    expect(proposals[1]?.content).toEqual(doc("second"));
    expect(proposals[0]?.source).toBe("mcp");
  });
});

describe("mergeReviewCopy", () => {
  it("names offline edits, published version, margin labels, reasons, intro and discard confirmation for a draft", () => {
    const copy = mergeReviewCopy({
      source: "draft",
      conflictCount: 2,
      proposalName: undefined,
      proposalMetaKeys: [],
    });
    expect(copy).toEqual({
      originLabel: "Edited offline",
      tabLabel: "Offline Conflict (2)",
      banner: "Your offline edits conflict with changes from your team.",
      action: "Review conflicts",
      mineTitle: "Your offline edits",
      theirsTitle: "Published version",
      autoMineLabel: "From you",
      autoTheirsLabel: "From your team",
      autoBothLabel: "Changed by both",
      deletedMineLabel: "Deleted by you",
      deletedTheirsLabel: "Deleted by your team",
      deletedBothLabel: "Deleted by both",
      reasonLabels: {
        "modify-modify": "Both of you edited this section",
        "delete-modify": "One side deleted what the other edited",
        "insert-insert": "Both of you added different text here",
        ambiguous: "Repeated blocks could not be matched automatically",
      },
      discardLabel: "Discard my draft",
      discardConfirmMessage:
        "Discard your offline edits? Your unsaved changes on this device will be removed.",
      intro:
        "You edited this offline while someone else saved it. Choose what stays, then publish.",
    });
  });

  it("names file and app drafts with source-specific discard confirmation", () => {
    const fileCopy = mergeReviewCopy({
      source: "proposal",
      proposalSource: "file",
      conflictCount: 1,
      proposalName: "DOC-1 Plan",
      proposalMetaKeys: [],
    });
    expect(fileCopy).toMatchObject({
      tabLabel: "File draft (1)",
      mineTitle: "Your draft",
      theirsTitle: "Published version",
      autoMineLabel: "From you",
      autoTheirsLabel: "From your team",
      autoBothLabel: "Changed by both",
      deletedMineLabel: "Deleted by you",
      deletedTheirsLabel: "Deleted by your team",
      deletedBothLabel: "Deleted by both",
      discardConfirmMessage:
        "Discard this draft? The Markdown file on your computer keeps your text.",
    });

    const appCopy = mergeReviewCopy({
      source: "proposal",
      proposalSource: "app",
      conflictCount: 0,
      proposalName: "DOC-1 Plan",
      proposalMetaKeys: [],
    });
    expect(appCopy).toMatchObject({
      tabLabel: "Doc draft",
      mineTitle: "Your draft",
      theirsTitle: "Published version",
      discardConfirmMessage: "Discard this draft? Your unpublished edits will be removed.",
    });
  });

  it("names the proposal, agent labels, reasons, unapplied property edits, and discard confirmation for an agent proposal", () => {
    const copy = mergeReviewCopy({
      source: "proposal",
      proposalSource: "cli",
      conflictCount: 0,
      proposalName: "docs push: DOC-4",
      proposalMetaKeys: ["title", "tags"],
    });
    expect(copy).toEqual({
      originLabel: "Proposed by an agent",
      tabLabel: "Agent proposal",
      banner: "An agent proposed changes to this doc (docs push: DOC-4).",
      action: "Review proposal",
      mineTitle: "Agent proposal",
      theirsTitle: "Published version",
      autoMineLabel: "From agent",
      autoTheirsLabel: "From your team",
      autoBothLabel: "Changed by both",
      deletedMineLabel: "Deleted by agent",
      deletedTheirsLabel: "Deleted by your team",
      deletedBothLabel: "Deleted by both",
      reasonLabels: {
        "modify-modify": "The agent and your team edited this section",
        "delete-modify": "One side deleted what the other edited",
        "insert-insert": "The agent and your team added different text here",
        ambiguous: "Repeated blocks could not be matched automatically",
      },
      discardLabel: "Reject proposal",
      discardConfirmMessage: "Reject this proposal? The agent's changes will be discarded.",
      intro:
        "An agent proposed this change from an earlier copy of the doc. Nothing overlaps: check the changes, then publish. It also proposes a change to the title, tags, which publishing here does not apply.",
    });
    expect(
      mergeReviewCopy({
        source: "proposal",
        conflictCount: 3,
        proposalName: undefined,
        proposalMetaKeys: [],
      }).tabLabel,
    ).toBe("Agent proposal (3)");
  });
});

describe("finishChangesetDoc", () => {
  it("keeps a draft the server saw saved again after the published text", async () => {
    const store = new MemoryLocalStore();
    const discardChangeset = vi.fn(async () => {
      throw Object.assign(new Error("moved"), { data: { reason: "DRAFT_MOVED" } });
    });
    const result = await finishChangesetDoc({
      store,
      reader: { touch: vi.fn() } as never,
      engine: { syncOnce: vi.fn(async () => {}) } as never,
      changesetId: "c1",
      docId: "d1",
      savedAt: 7,
      discardChangeset,
    });
    expect(discardChangeset).toHaveBeenCalledWith("c1", 7, undefined);
    expect(result).toEqual({ discarded: false, stale: true });
    expect(discardedChangesetsOf(store).has("c1")).toBe(false);
  });
});
