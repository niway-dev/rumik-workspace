import { matchBranchGlob } from "./branch-glob";
import type { ReviewState } from "./review-state";

export type StatusCategory =
  | "backlog"
  | "unstarted"
  | "started"
  | "review"
  | "completed"
  | "canceled";

/** How far along a category is. `canceled` is a dead end, not a rank. */
export const CATEGORY_RANK: Record<Exclude<StatusCategory, "canceled">, number> = {
  backlog: 0,
  unstarted: 1,
  started: 2,
  review: 3,
  completed: 4,
};

export const RULE_TRIGGERS = [
  "all_draft",
  "any_open",
  "any_in_review",
  "all_closing_merged",
  "all_closed_unmerged",
] as const;
export type RuleTrigger = (typeof RULE_TRIGGERS)[number];

export type RuleLink = {
  repoExternalId: string;
  targetBranch: string;
  state: "draft" | "open" | "merged" | "closed";
  reviewState: ReviewState;
  /** Merging this pull request should close the issue. */
  isClosing: boolean;
  /** Computed now for the issue's current team, never the value cached on the stored link. */
  trusted: boolean;
};

export type EngineRule = {
  id: string;
  position: number;
  trigger: RuleTrigger;
  repoLinkId?: string | undefined;
  targetBranchGlob?: string | undefined;
  action: { kind: "set_status"; statusId: string } | { kind: "no_action" };
};

export type EvaluateRulesInput = {
  /** The issue's active pull request links. */
  links: readonly RuleLink[];
  /**
   * The repositories the issue's current team limited itself to. Empty means no limit: every
   * connected repository counts. Otherwise a pull request in any other repository fires nothing.
   */
  repoLinks: readonly { id: string; repoExternalId: string }[];
  /** Enabled, non-archived rules of the issue's current team. */
  rules: readonly EngineRule[];
  /** The team's non-archived statuses. */
  statusesById: ReadonlyMap<string, { category: StatusCategory }>;
  currentStatusId: string;
  /** What each rule computed the last time it ran. */
  previousTargets: ReadonlyMap<string, string | undefined>;
};

export type EvaluateRulesResult = {
  /** The status to move to, or `null` when nothing moves. */
  nextStatusId: string | null;
  /** The last rule whose move was applied. */
  winningRuleId: string | null;
  /** What every rule computed now: store it as the next `previousTargets`. */
  nextTargets: Map<string, string | undefined>;
};

function triggerMatches(
  trigger: RuleTrigger,
  filtered: readonly RuleLink[],
  trusted: readonly RuleLink[],
): boolean {
  switch (trigger) {
    case "all_draft":
      return trusted.length > 0 && trusted.every((link) => link.state === "draft");
    case "any_open":
      return trusted.some((link) => link.state === "open");
    case "any_in_review":
      return trusted.some((link) => link.state === "open" && link.reviewState !== "none");
    case "all_closing_merged":
      // A closing merge counts once, and no trusted pull request may still be in flight. An open
      // or closed fork from a stranger never blocks it.
      return (
        filtered.some((link) => link.isClosing && link.state === "merged") &&
        !trusted.some((link) => link.state === "open" || link.state === "draft")
      );
    case "all_closed_unmerged":
      return trusted.length > 0 && trusted.every((link) => link.state === "closed");
  }
}

/** May an issue in `from` move to `to`? Only forward by category; `canceled` only out of an unfinished one. */
function movesForward(from: StatusCategory, to: StatusCategory): boolean {
  if (from === "completed" || from === "canceled") return false;
  if (to === "canceled") return true;
  return CATEGORY_RANK[to] > CATEGORY_RANK[from];
}

/**
 * Pure. What the issue's automation rules do after a pull request change.
 *
 * Each rule computes a target status from the issue's links. A rule only acts on the edge: when its
 * target differs from what it computed last time and is set. Candidates apply in position order
 * against a running status and only forward, so a manual move ahead sticks and a later rule cannot
 * undo an earlier one. Every rule's computed target is returned for the next run, whether or not
 * its move was allowed, so a refused move is not retried on every webhook.
 */
export function evaluateGitHubRules(input: EvaluateRulesInput): EvaluateRulesResult {
  const repoLinkById = new Map(input.repoLinks.map((link) => [link.id, link.repoExternalId]));
  const linkedRepos = new Set(repoLinkById.values());
  const rules = [...input.rules].sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  const nextTargets = new Map<string, string | undefined>();
  const candidates: { ruleId: string; statusId: string }[] = [];
  for (const rule of rules) {
    let computed: string | undefined;
    const target = rule.action.kind === "set_status" ? rule.action.statusId : undefined;
    const filterRepo =
      rule.repoLinkId === undefined ? undefined : (repoLinkById.get(rule.repoLinkId) ?? null);
    // A rule that names a missing repository link, or a status the team no longer has, is inert.
    if (target !== undefined && input.statusesById.has(target) && filterRepo !== null) {
      const filtered = input.links.filter(
        (link) =>
          (linkedRepos.size === 0 || linkedRepos.has(link.repoExternalId)) &&
          (filterRepo === undefined || link.repoExternalId === filterRepo) &&
          (rule.targetBranchGlob === undefined ||
            matchBranchGlob(rule.targetBranchGlob, link.targetBranch)),
      );
      const trusted = filtered.filter((link) => link.trusted);
      if (triggerMatches(rule.trigger, filtered, trusted)) computed = target;
    }
    nextTargets.set(rule.id, computed);
    if (computed !== undefined && computed !== input.previousTargets.get(rule.id)) {
      candidates.push({ ruleId: rule.id, statusId: computed });
    }
  }

  let running = input.currentStatusId;
  let winningRuleId: string | null = null;
  const current = input.statusesById.get(running);
  if (current !== undefined) {
    let category = current.category;
    for (const candidate of candidates) {
      const to = input.statusesById.get(candidate.statusId);
      if (to === undefined || candidate.statusId === running) continue;
      if (!movesForward(category, to.category)) continue;
      running = candidate.statusId;
      category = to.category;
      winningRuleId = candidate.ruleId;
    }
  }
  return {
    nextStatusId: winningRuleId === null ? null : running,
    winningRuleId,
    nextTargets,
  };
}
