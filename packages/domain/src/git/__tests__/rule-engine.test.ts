import { describe, expect, it } from "vitest";
import {
  evaluateGitHubRules,
  type EngineRule,
  type EvaluateRulesInput,
  type RuleLink,
  type StatusCategory,
} from "../rule-engine";

const statuses = new Map<string, { category: StatusCategory }>([
  ["backlog", { category: "backlog" }],
  ["todo", { category: "unstarted" }],
  ["doing", { category: "started" }],
  ["review", { category: "review" }],
  ["done", { category: "completed" }],
  ["canceled", { category: "canceled" }],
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

const set = (id: string, position: number, trigger: EngineRule["trigger"], statusId: string) =>
  ({ id, position, trigger, action: { kind: "set_status", statusId } }) satisfies EngineRule;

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
