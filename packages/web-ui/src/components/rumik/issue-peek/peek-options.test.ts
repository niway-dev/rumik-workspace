import { describe, expect, it } from "vitest";
import { peekLabelChange, peekSprintOptions } from "./peek-options";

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

describe("peekSprintOptions", () => {
  const sprints = [
    { id: "a", label: "Sprint 1", open: false },
    { id: "b", label: "Sprint 2", open: true },
    { id: "c", label: "Sprint 3: Hardening", open: true },
  ];

  it("offers No sprint and the open sprints only", () => {
    expect(peekSprintOptions(sprints, null).map((option) => option.label)).toEqual([
      "No sprint",
      "Sprint 2",
      "Sprint 3: Hardening",
    ]);
  });

  it("keeps the closed sprint an issue sits in, under its own name", () => {
    expect(peekSprintOptions(sprints, "a").map((option) => option.label)).toEqual([
      "No sprint",
      "Sprint 2",
      "Sprint 3: Hardening",
      "Sprint 1",
    ]);
  });

  it("names a sprint that is not listed any more", () => {
    expect(peekSprintOptions(sprints, "gone").at(-1)).toEqual({
      value: "gone",
      label: "Archived sprint",
    });
  });
});
