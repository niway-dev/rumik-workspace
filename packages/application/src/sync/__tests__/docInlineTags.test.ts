import { describe, expect, it } from "vitest";
import { applyOp } from "../apply";
import { localRow, op } from "./helpers";

// AC7: the server projects a doc's `#tags` into `docs.inlineTags` and puts the change on the doc's
// scope feed as an ordinary `update`. The replica applies it with the rules every root row has.

const docOp = (patch: Record<string, unknown>, rootRev: number) =>
  op({
    seq: 7,
    scopeKey: "team:A",
    rootKind: "doc",
    rootId: "d1",
    entityKind: "doc",
    entityId: "d1",
    patch,
    rootRev,
    createdAt: 99,
  });

const docRow = (rev: number, extra: Record<string, unknown> = {}) =>
  localRow("docs", "d1", "team:A", rev, { tags: ["manual"], title: "Spec", ...extra });

describe("applyOp: docs.inlineTags", () => {
  it("merges inlineTags into a row that never had them and leaves the manual tags alone", () => {
    const { batch } = applyOp(docOp({ inlineTags: ["launch"] }, 3), docRow(2));
    expect(batch.upserts).toHaveLength(1);
    expect(batch.upserts[0]!.data).toMatchObject({
      tags: ["manual"],
      inlineTags: ["launch"],
      title: "Spec",
      rev: 3,
    });
  });

  it("an empty list replaces the previous one: the last tag was deleted", () => {
    const { batch } = applyOp(docOp({ inlineTags: [] }, 4), docRow(3, { inlineTags: ["launch"] }));
    expect(batch.upserts[0]!.data.inlineTags).toEqual([]);
    expect(batch.upserts[0]!.data.tags).toEqual(["manual"]);
  });

  it("an entering row (a move or publish) carries the list with it", () => {
    const { batch } = applyOp(
      op({
        kind: "enter",
        seq: 2,
        scopeKey: "ws",
        rootKind: "doc",
        rootId: "d1",
        entityKind: "doc",
        entityId: "d1",
        rootRev: 5,
        patch: { id: "d1", title: "Spec", tags: ["manual"], inlineTags: ["from-draft"] },
      }),
      null,
    );
    expect(batch.upserts[0]!.data).toMatchObject({ tags: ["manual"], inlineTags: ["from-draft"] });
  });

  it("an update at or below the row's rev is skipped, so a stale list never wins", () => {
    const existing = docRow(5, { inlineTags: ["new"] });
    expect(applyOp(docOp({ inlineTags: ["old"] }, 5), existing).batch.upserts).toEqual([]);
    expect(applyOp(docOp({ inlineTags: ["old"] }, 4), existing).batch.upserts).toEqual([]);
  });
});
