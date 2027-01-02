import { describe, expect, it } from "vitest";
import { describeMove } from "./issue-move-activity";

const team = (id: string, name: string) => ({ id, name });

describe("describeMove", () => {
  it("names the route, the mapped status and labels, and what was dropped", () => {
    expect(
      describeMove({
        fromTeam: team("a", "Team A"),
        toTeam: team("b", "Team B"),
        status: { from: team("s1", "In Progress"), to: team("s2", "Doing") },
        labels: {
          mapped: [{ from: team("l1", "Bug"), to: team("l2", "bug") }],
          dropped: [team("l3", "only A")],
        },
        project: { dropped: team("p", "A project") },
        assignee: { dropped: team("m", "Alice") },
        sprint: { dropped: { id: "sp" } },
        specDoc: { dropped: { id: "d-spec" } },
        docs: { dropped: [{ id: "d1" }, { id: "d2" }] },
      }),
    ).toBe(
      "moved the issue from Team A to Team B: status to Doing; labels Bug to bug; dropped label only A, project A project, assignee Alice, the sprint, the spec document, 2 linked documents",
    );
  });

  it("mentions one dropped linked document in the singular", () => {
    expect(
      describeMove({
        fromTeam: team("a", "Team A"),
        toTeam: team("b", "Team B"),
        docs: { dropped: [{ id: "d1" }] },
      }),
    ).toBe("moved the issue from Team A to Team B: dropped 1 linked document");
  });

  it("is only the route when nothing else changed", () => {
    expect(
      describeMove({
        fromTeam: team("a", "Team A"),
        toTeam: team("b", "Team B"),
        status: { from: team("s", "Done"), to: team("s", "Done") },
      }),
    ).toBe("moved the issue from Team A to Team B");
  });

  it("reads a patch without a summary", () => {
    expect(describeMove({})).toBe("moved the issue to another team");
    expect(describeMove(null)).toBe("moved the issue");
  });
});
