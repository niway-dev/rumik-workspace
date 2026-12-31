import { describe, expect, it } from "vitest";
import {
  evaluateGitHubRules,
  type EngineRule,
  type EvaluateRulesInput,
  type RuleLink,
  type StatusCategory,
  type StatusState,
} from "../rule-engine";

const status = (category: StatusCategory, position: number): StatusState => ({
  category,
  position,
});

const statuses = new Map<string, StatusState>([
  ["backlog", status("backlog", 0)],
  ["todo", status("unstarted", 1)],
  ["spec", status("unstarted", 2)],
  ["doing", status("started", 3)],
  ["review", status("review", 4)],
  ["qa", status("review", 5)],
  ["done", status("completed", 6)],
  ["canceled", status("canceled", 7)],
]);

const link = (overrides: Partial<RuleLink> = {}): RuleLink => ({
  repoExternalId: "r1",
  targetBranch: "main",
  state: "open",
  reviewState: "none",
  isClosing: true,
  trusted: true,
  ...overrides,
});

const set = (
  id: string,
  position: number,
  trigger: EngineRule["trigger"],
  statusId: string,
  extra: Partial<EngineRule> = {},
) =>
  ({
    id,
    position,
    trigger,
    action: { kind: "set_status", statusId },
    ...extra,
  }) satisfies EngineRule;

const defaults: EngineRule[] = [
  set("r-open", 20, "any_open", "doing"),
  set("r-review", 30, "any_in_review", "review"),
  set("r-merged", 40, "all_closing_merged", "done"),
];

function run(overrides: Partial<EvaluateRulesInput>) {
  return evaluateGitHubRules({
    links: [],
    repoLinks: [{ id: "rl1", repoExternalId: "r1" }],
    rules: defaults,
    statusesById: statuses,
    currentStatusId: "todo",
    previousTargets: new Map(),
    ...overrides,
  });
}

describe("evaluateGitHubRules", () => {
  it("moves started on an open pull request", () => {
    const result = run({ links: [link()] });
    expect(result.nextStatusId).toBe("doing");
    expect(result.winningRuleId).toBe("r-open");
  });

  it("applies the furthest forward move when several rules fire at once", () => {
    const result = run({ links: [link({ reviewState: "requested" })] });
    expect(result.nextStatusId).toBe("review");
    expect(result.winningRuleId).toBe("r-review");

    const rules = [set("early", 10, "any_open", "spec"), set("later", 20, "any_open", "qa")];
    expect(run({ rules, links: [link()], currentStatusId: "todo" }).nextStatusId).toBe("qa");
  });

  it("moves forward within the same category by status position", () => {
    const rules = [set("qa", 10, "any_open", "qa")];
    expect(run({ rules, links: [link()], currentStatusId: "review" }).nextStatusId).toBe("qa");
    expect(run({ rules, links: [link()], currentStatusId: "qa" }).nextStatusId).toBeNull();
    const withinUnstarted = [set("spec", 10, "any_open", "spec")];
    expect(
      run({ rules: withinUnstarted, links: [link()], currentStatusId: "todo" }).nextStatusId,
    ).toBe("spec");
    expect(
      run({ rules: withinUnstarted, links: [link()], currentStatusId: "spec" }).nextStatusId,
    ).toBeNull();
  });

  it("does not move backward within the same category unless the rule allows it", () => {
    const off = [set("to-review", 10, "any_open", "review")];
    const on = [set("to-review", 10, "any_open", "review", { allowBackward: true })];
    const previousTargets = new Map([["to-review", undefined]]);
    expect(
      run({ rules: off, links: [link()], currentStatusId: "qa", previousTargets }).nextStatusId,
    ).toBeNull();
    expect(
      run({ rules: on, links: [link()], currentStatusId: "qa", previousTargets }).nextStatusId,
    ).toBe("review");
  });

  it("a backward rule is forward only on its first evaluation for an issue", () => {
    const rules = [set("to-review", 10, "any_open", "review", { allowBackward: true })];
    expect(run({ rules, links: [link()], currentStatusId: "qa" }).nextStatusId).toBeNull();
    // A stored row with no last target still counts as evaluated.
    expect(
      run({
        rules,
        links: [link()],
        currentStatusId: "qa",
        previousTargets: new Map([["to-review", undefined]]),
      }).nextStatusId,
    ).toBe("review");
  });

  it("a later rule cannot undo an earlier rule's move in the same evaluation", () => {
    const rules = [
      set("forward", 10, "any_open", "qa"),
      set("backward", 20, "any_open", "review", { allowBackward: true }),
    ];
    const result = run({
      rules,
      links: [link()],
      currentStatusId: "doing",
      previousTargets: new Map([
        ["forward", undefined],
        ["backward", undefined],
      ]),
    });
    expect(result.nextStatusId).toBe("qa");
    expect(result.winningRuleId).toBe("forward");
  });

  it("a later forward rule still advances after an earlier rule's move", () => {
    const rules = [set("first", 10, "any_open", "doing"), set("second", 20, "any_open", "qa")];
    expect(run({ rules, links: [link()], currentStatusId: "todo" }).nextStatusId).toBe("qa");
  });

  it("completes on a closing merge", () => {
    const result = run({ links: [link({ state: "merged" })], currentStatusId: "review" });
    expect(result.nextStatusId).toBe("done");
  });

  it("does not complete on a merge that does not close the issue", () => {
    expect(run({ links: [link({ state: "merged", isClosing: false })] }).nextStatusId).toBeNull();
  });

  it("is blocked by another trusted open pull request, not by an untrusted one", () => {
    const merged = link({ state: "merged" });
    expect(run({ links: [merged, link()], currentStatusId: "doing" }).nextStatusId).toBeNull();
    expect(
      run({ links: [merged, link({ trusted: false })], currentStatusId: "doing" }).nextStatusId,
    ).toBe("done");
  });

  it("never moves backwards or out of a finished status", () => {
    expect(run({ links: [link()], currentStatusId: "review" }).nextStatusId).toBeNull();
    expect(
      run({ links: [link({ state: "merged" })], currentStatusId: "canceled" }).nextStatusId,
    ).toBeNull();
    expect(run({ links: [link()], currentStatusId: "done" }).nextStatusId).toBeNull();

    const backward = [set("to-review", 10, "any_open", "review", { allowBackward: true })];
    const previousTargets = new Map([["to-review", undefined]]);
    for (const currentStatusId of ["done", "canceled"]) {
      expect(
        run({ rules: backward, links: [link()], currentStatusId, previousTargets }).nextStatusId,
      ).toBeNull();
    }
  });

  it("a backward rule may still move an unfinished issue to canceled", () => {
    const rules = [set("cancel", 10, "any_open", "canceled", { allowBackward: true })];
    expect(
      run({
        rules,
        links: [link()],
        currentStatusId: "qa",
        previousTargets: new Map([["cancel", undefined]]),
      }).nextStatusId,
    ).toBe("canceled");
  });

  it("fires once on the edge: the same target does not fire twice", () => {
    const first = run({ links: [link()] });
    expect(first.nextStatusId).toBe("doing");
    const again = run({ links: [link()], previousTargets: first.nextTargets });
    expect(again.nextStatusId).toBeNull();
  });

  it("a manual move ahead sticks: the refused edge is consumed", () => {
    const first = run({ links: [link()], currentStatusId: "review" });
    expect(first.nextStatusId).toBeNull();
    expect(first.nextTargets.get("r-open")).toBe("doing");
    // The member drags the issue back to todo; the unchanged pull request does not pull it again.
    const later = run({ links: [link()], previousTargets: first.nextTargets });
    expect(later.nextStatusId).toBeNull();
  });

  it("fires again after the trigger went false and came back", () => {
    const open = run({ links: [link()] });
    const closed = run({ links: [link({ state: "closed" })], previousTargets: open.nextTargets });
    expect(closed.nextTargets.get("r-open")).toBeUndefined();
    const reopened = run({ links: [link()], previousTargets: closed.nextTargets });
    expect(reopened.nextStatusId).toBe("doing");
  });

  it("counts every repository when the team has linked none", () => {
    const result = run({ repoLinks: [], links: [link({ repoExternalId: "other" })] });
    expect(result.nextStatusId).toBe("doing");
  });

  it("a rule that names a missing repository link stays inert when the team has linked none", () => {
    const rules = [{ ...set("r1", 10, "any_open", "doing"), repoLinkId: "gone" }];
    expect(run({ rules, repoLinks: [], links: [link()] }).nextStatusId).toBeNull();
  });

  it("ignores other repositories once the team has linked one", () => {
    expect(run({ links: [link({ repoExternalId: "other" })] }).nextStatusId).toBeNull();
  });

  it("an untrusted link alone fires nothing", () => {
    expect(run({ links: [link({ trusted: false })] }).nextStatusId).toBeNull();
  });

  it("filters by repository link and by branch glob", () => {
    const rules = [{ ...set("r1", 10, "any_open", "doing"), targetBranchGlob: "release/*" }];
    expect(run({ rules, links: [link({ targetBranch: "main" })] }).nextStatusId).toBeNull();
    expect(run({ rules, links: [link({ targetBranch: "release/1" })] }).nextStatusId).toBe("doing");
    const byRepo = [{ ...set("r2", 10, "any_open", "doing"), repoLinkId: "rl2" }];
    expect(
      run({
        rules: byRepo,
        links: [link({ repoExternalId: "r2" })],
        repoLinks: [
          { id: "rl1", repoExternalId: "r1" },
          { id: "rl2", repoExternalId: "r2" },
        ],
      }).nextStatusId,
    ).toBe("doing");
    expect(run({ rules: byRepo, links: [link({ repoExternalId: "r2" })] }).nextStatusId).toBeNull();
  });

  it("an archived status or a missing repository link makes a rule inert", () => {
    expect(
      run({ rules: [set("r1", 10, "any_open", "gone")], links: [link()] }).nextStatusId,
    ).toBeNull();
    expect(
      run({
        rules: [{ ...set("r1", 10, "any_open", "doing"), repoLinkId: "missing" }],
        links: [link()],
      }).nextStatusId,
    ).toBeNull();
  });

  it("canceled is reachable from an unfinished status only", () => {
    const rules = [set("c", 10, "all_closed_unmerged", "canceled")];
    const closed = [link({ state: "closed" })];
    expect(run({ rules, links: closed, currentStatusId: "doing" }).nextStatusId).toBe("canceled");
    expect(run({ rules, links: closed, currentStatusId: "done" }).nextStatusId).toBeNull();
  });

  it("no_action rules never move an issue", () => {
    const rules: EngineRule[] = [
      { id: "n", position: 10, trigger: "all_draft", action: { kind: "no_action" } },
    ];
    expect(run({ rules, links: [link({ state: "draft" })] }).nextStatusId).toBeNull();
  });

  it("an unknown current status moves nothing", () => {
    expect(run({ links: [link()], currentStatusId: "unknown" }).nextStatusId).toBeNull();
  });
});

describe("review triggers over trusted links", () => {
  const fires = (trigger: EngineRule["trigger"], links: RuleLink[], currentStatusId = "doing") =>
    run({
      rules: [set("r", 10, trigger, "qa")],
      links,
      currentStatusId,
    }).nextStatusId === "qa";

  it("any_changes_requested needs an open trusted link requesting changes", () => {
    expect(fires("any_changes_requested", [link({ reviewState: "changes_requested" })])).toBe(true);
    expect(fires("any_changes_requested", [link({ reviewState: "approved" })])).toBe(false);
    expect(
      fires("any_changes_requested", [link({ reviewState: "changes_requested", trusted: false })]),
    ).toBe(false);
    expect(
      fires("any_changes_requested", [link({ state: "closed", reviewState: "changes_requested" })]),
    ).toBe(false);
  });

  it("open_without_changes_requested needs an open trusted link and no request for changes", () => {
    expect(fires("open_without_changes_requested", [link()])).toBe(true);
    expect(fires("open_without_changes_requested", [link({ reviewState: "approved" })])).toBe(true);
    expect(
      fires("open_without_changes_requested", [link({ reviewState: "changes_requested" })]),
    ).toBe(false);
    expect(fires("open_without_changes_requested", [link({ state: "draft" })])).toBe(false);
    expect(fires("open_without_changes_requested", [link({ state: "closed" })])).toBe(false);
    expect(fires("open_without_changes_requested", [link({ trusted: false })])).toBe(false);
  });

  it("any_approved needs an open approved trusted link and no request for changes", () => {
    expect(fires("any_approved", [link({ reviewState: "approved" })])).toBe(true);
    expect(fires("any_approved", [link({ reviewState: "requested" })])).toBe(false);
    expect(fires("any_approved", [link({ reviewState: "approved", trusted: false })])).toBe(false);
    expect(
      fires("any_approved", [
        link({ reviewState: "approved" }),
        link({ reviewState: "changes_requested" }),
      ]),
    ).toBe(false);
  });

  it("considers two pull requests on one issue together", () => {
    const approved = link({ reviewState: "approved" });
    const changes = link({ reviewState: "changes_requested" });
    expect(fires("any_changes_requested", [approved, changes])).toBe(true);
    expect(fires("any_approved", [approved, changes])).toBe(false);
    expect(fires("open_without_changes_requested", [approved, changes])).toBe(false);
    expect(fires("open_without_changes_requested", [approved, link()])).toBe(true);
  });

  it("a second pull request moves Manual QA back to Code Review once the rule has run before", () => {
    const rules = [
      set("review-open", 10, "open_without_changes_requested", "review", {
        allowBackward: true,
      }),
    ];
    // The first pull request was evaluated under these rules: the edge memory row exists with no
    // target after the merge.
    const afterFirst = run({
      rules,
      links: [link({ state: "merged" })],
      currentStatusId: "qa",
    });
    expect(afterFirst.nextStatusId).toBeNull();
    expect(afterFirst.nextTargets.get("review-open")).toBeUndefined();
    // A second open pull request now moves Manual QA (review, position 5) back to Code Review
    // (review, position 4).
    const second = run({
      rules,
      links: [link({ state: "merged" }), link({ state: "open" })],
      currentStatusId: "qa",
      previousTargets: afterFirst.nextTargets,
    });
    expect(second.nextStatusId).toBe("review");
    // Without the first evaluation the same move is refused on the rule's first evaluation.
    const first = run({
      rules,
      links: [link({ state: "open" })],
      currentStatusId: "qa",
    });
    expect(first.nextStatusId).toBeNull();
  });
});
