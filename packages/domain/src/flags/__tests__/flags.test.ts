import { describe, expect, it } from "vitest";
import { FEATURE_FLAGS } from "../index";

describe("the feature flag registry", () => {
  it("gives every declared flag a unique id and a label and description", () => {
    const ids = FEATURE_FLAGS.map((flag) => flag.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const flag of FEATURE_FLAGS) {
      expect(flag.label.trim()).not.toBe("");
      expect(flag.description.trim()).not.toBe("");
    }
  });
});
