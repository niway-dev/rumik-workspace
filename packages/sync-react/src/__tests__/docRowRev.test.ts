import { describe, expect, it } from "vitest";
import type { LocalRow } from "@rumik/domain/repositories";
import { docRowOf } from "../docs";

describe("docRowOf: rev", () => {
  it("carries the revision of the replica row", () => {
    const row: LocalRow = {
      table: "docs",
      id: "d1",
      scopeKey: "ws",
      rev: 7,
      data: { id: "d1", number: 1, title: "Spec", status: "draft", ownerMemberId: "M", tags: [] },
    };
    expect(docRowOf(row).rev).toBe(7);
  });
});
