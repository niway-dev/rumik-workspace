import { describe, expect, it } from "vitest";
import { LOGICAL_ID_PATTERN, newLogicalId } from "../ids";

describe("logical ids", () => {
  it("newLogicalId is a monotonic UUIDv7", () => {
    const ids = Array.from({ length: 1000 }, () => newLogicalId());

    for (const id of ids) {
      expect(id).toMatch(LOGICAL_ID_PATTERN);
    }
    expect(new Set(ids).size).toBe(1000);
    expect(ids).toEqual([...ids].sort());
  });
});
