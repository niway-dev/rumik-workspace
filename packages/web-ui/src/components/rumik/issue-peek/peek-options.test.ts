import { describe, expect, it } from "vitest";
import { peekLabelChange } from "./peek-options";

const labels = [
  { id: "bug", name: "Bug", color: "#f00" },
  { id: "ux", name: "UX", color: "#0f0" },
];

describe("peekLabelChange", () => {
  it("keeps the label ids the picker does not list when the picker reports a change", () => {
    // "old" is an archived label: the picker cannot show it, but the issue still carries it.
    expect(peekLabelChange(["bug", "old"], labels, ["bug", "ux"])).toEqual(["old", "bug", "ux"]);
  });

  it("drops a listed label the picker removed", () => {
    expect(peekLabelChange(["bug", "ux", "old"], labels, ["ux"])).toEqual(["old", "ux"]);
  });

  it("saves a just-created label once while the list does not hold it yet", () => {
    // "fresh" was created in the picker and already saved on the issue, but the label list has not
    // caught up, so it is both an unlisted id of the issue and a chosen id.
    expect(peekLabelChange(["bug", "fresh"], labels, ["bug", "fresh", "ux"])).toEqual([
      "bug",
      "fresh",
      "ux",
    ]);
  });
});
