import { describe, expect, it } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import { docRowOf } from "../docs";

const row = (data: Record<string, unknown>): LocalRow => ({
  table: "docs",
  id: "d1",
  scopeKey: "ws",
  rev: 1,
  data: { id: "d1", number: 1, title: "Spec", status: "draft", ownerMemberId: "M", ...data },
});

describe("docRowOf: inlineTags", () => {
  it("keeps the manual tags and the projected inline tags apart", () => {
    const doc = docRowOf(row({ tags: ["launch"], inlineTags: ["launch", "q4"] }));
    expect(doc.tags).toEqual(["launch"]);
    expect(doc.inlineTags).toEqual(["launch", "q4"]);
  });

  it("a legacy row has no inlineTags key at all, and its manual tags are unchanged", () => {
    const doc = docRowOf(row({ tags: ["old"] }));
    expect(doc.tags).toEqual(["old"]);
    expect("inlineTags" in doc).toBe(false);
  });

  it("an empty projection is kept (the last tag was deleted), junk is dropped", () => {
    expect(docRowOf(row({ tags: [], inlineTags: [] })).inlineTags).toEqual([]);
    expect(docRowOf(row({ tags: [], inlineTags: ["a", 3, null, "b"] })).inlineTags).toEqual([
      "a",
      "b",
    ]);
    expect("inlineTags" in docRowOf(row({ tags: [], inlineTags: "not-a-list" }))).toBe(false);
  });
});
