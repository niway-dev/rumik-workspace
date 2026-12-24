import { describe, expect, it } from "vitest";
import type { DocRow } from "@rumik/domain/docs";
import { replicaDocView } from "../index";

const baseRow: DocRow = {
  id: "doc-1",
  number: 7,
  scopeKey: "team:t1",
  title: "Offline spec",
  status: "draft",
  ownerMemberId: "m1",
  tags: ["sync"],
  rev: 4,
};

describe("replicaDocView", () => {
  it("marks a doc with an offline draft as writable and formats its key", () => {
    expect(replicaDocView(baseRow, true)).toEqual({
      ...baseRow,
      key: "DOC-7",
      access: "write",
    });
  });

  it("marks a doc without an offline draft as read-only view", () => {
    expect(replicaDocView(baseRow, false)).toEqual({
      ...baseRow,
      key: "DOC-7",
      access: "view",
    });
  });
});
