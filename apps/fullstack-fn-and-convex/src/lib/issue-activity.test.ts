import { describe, expect, it } from "vitest";
import { describeChange, describeDocRemoval, type DocRemoval } from "./issue-activity";

const lookup = {
  statuses: [{ id: "s1", name: "In Progress" }],
  members: [{ memberId: "m1", displayName: "Ada", status: "active" }],
  sprints: [{ id: "sp1", label: "Sprint 1" }],
  issueTeamName: "Dev",
};

describe("describeDocRemoval", () => {
  it("says which team stopped sharing the document", () => {
    expect(
      describeDocRemoval(
        { title: "Sync states and messages", reason: "unshared", teamName: "Design" },
        "Dev",
      ),
    ).toBe(
      'Design stopped sharing "Sync states and messages" with Dev, so it was removed from this issue.',
    );
  });

  it.each([
    ["archived", '"Sync states and messages" was archived, so it was removed from this issue.'],
    ["deleted", '"Sync states and messages" was deleted, so it was removed from this issue.'],
    ["moved", '"Sync states and messages" was moved, so it was removed from this issue.'],
  ] as const)("names a %s document", (reason, sentence) => {
    expect(
      describeDocRemoval({ title: "Sync states and messages", reason, teamName: "Design" }, "Dev"),
    ).toBe(sentence);
  });

  it("falls back when the source or issue team name is an empty string", () => {
    expect(describeDocRemoval({ title: "Runbook", reason: "unshared", teamName: "" }, "Dev")).toBe(
      'A team stopped sharing "Runbook" with Dev, so it was removed from this issue.',
    );
    expect(
      describeDocRemoval({ title: "Runbook", reason: "unshared", teamName: "Design" }, ""),
    ).toBe(
      'Design stopped sharing "Runbook" with the issue\'s team, so it was removed from this issue.',
    );
  });

  it.each([
    ["unshared", "A team stopped sharing a document with Dev, so it was removed from this issue."],
    ["archived", "A document was archived, so it was removed from this issue."],
    ["deleted", "A document was deleted, so it was removed from this issue."],
    ["moved", "A document was moved, so it was removed from this issue."],
  ] as const)("reads well after a purge for %s", (reason, sentence) => {
    expect(describeDocRemoval({ title: "", reason }, "Dev")).toBe(sentence);
  });
});

describe("describeChange", () => {
  const entry = (docRemoval?: DocRemoval) => ({
    kind: "update",
    patch: { docIds: null },
    ...(docRemoval === undefined ? {} : { docRemoval }),
  });

  it("reads an entry with docRemoval as its own sentence", () => {
    expect(
      describeChange(entry({ title: "Runbook", reason: "deleted", teamName: "Design" }), lookup),
    ).toBe('"Runbook" was deleted, so it was removed from this issue.');
  });

  it("reads an old entry without docRemoval as changed documents or spec", () => {
    expect(describeChange({ kind: "update", patch: { docIds: null } }, lookup)).toBe(
      "changed documents",
    );
    expect(describeChange({ kind: "update", patch: { specDocId: null } }, lookup)).toBe(
      "changed spec",
    );
    expect(
      describeChange(
        { kind: "update", patch: { specDocId: "d2", docIds: ["d1"], statusId: "s1" } },
        lookup,
      ),
    ).toBe("changed spec, documents, status to In Progress");
  });

  it("names a move and dropped documents", () => {
    expect(
      describeChange(
        {
          kind: "move",
          patch: {
            fromTeam: { id: "a", name: "Team A" },
            toTeam: { id: "b", name: "Team B" },
            docs: { dropped: [{ id: "d1" }] },
          },
        },
        lookup,
      ),
    ).toBe("moved the issue from Team A to Team B: dropped 1 linked document");
  });
});
