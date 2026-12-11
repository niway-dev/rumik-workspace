import { ENTITY_TABLES } from "@rumik/application/sync";
import { describe, expect, it } from "vitest";
import { ROOT_KINDS } from "../convex/lib/rootKinds";

describe("entityTables matches ROOT_KINDS", () => {
  it("maps every root kind to the same table", () => {
    for (const [kind, { table }] of Object.entries(ROOT_KINDS)) {
      expect(ENTITY_TABLES[kind]).toBe(table);
    }
  });

  it("has no entry that is not a root kind except changesetOp", () => {
    const extra = Object.keys(ENTITY_TABLES).filter(
      (kind) => !Object.keys(ROOT_KINDS).includes(kind),
    );
    expect(extra).toEqual(["changesetOp"]);
    expect(ENTITY_TABLES.changesetOp).toBe("changesetOps");
  });
});
