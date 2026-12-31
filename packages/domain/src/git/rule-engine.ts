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
  "any_changes_requested",
  "open_without_changes_requested",
  "any_approved",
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
  /** May move back to any status of the issue's team, except out of completed/canceled. */
  allowBackward?: boolean | undefined;
  action: { kind: "set_status"; statusId: string } | { kind: "no_action" };
};

export type StatusState = { category: StatusCategory; position: number };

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
  statusesById: ReadonlyMap<string, StatusState>;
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
  const trustedOpen = trusted.filter((link) => link.state === "open");
  const changesRequested = trustedOpen.some((link) => link.reviewState === "changes_requested");
  switch (trigger) {
    case "all_draft":
      return trusted.length > 0 && trusted.every((link) => link.state === "draft");
    case "any_open":
      return trustedOpen.length > 0;
    case "any_in_review":
      return trustedOpen.some((link) => link.reviewState !== "none");
    case "all_closing_merged":
      // A closing merge counts once, and no trusted pull request may still be in flight. An open
      // or closed fork from a stranger never blocks it.
      return (
        filtered.some((link) => link.isClosing && link.state === "merged") &&
        !trusted.some((link) => link.state === "open" || link.state === "draft")
      );
    case "all_closed_unmerged":
      return trusted.length > 0 && trusted.every((link) => link.state === "closed");
    case "any_changes_requested":
      return changesRequested;
    case "open_without_changes_requested":
      return trustedOpen.length > 0 && !changesRequested;
    case "any_approved":
      return !changesRequested && trustedOpen.some((link) => link.reviewState === "approved");
  }
}

/**
 * May an issue in `from` move to `to`? Forward means a higher category rank, or the same category
 * and a higher position; `canceled` is reachable out of any unfinished status. A backward rule may
 * go to any other status, but never out of `completed` or `canceled`.
 */
function canMove(from: StatusState, to: StatusState, allowBackward: boolean): boolean {
  if (from.category === "completed" || from.category === "canceled") return false;
  if (to.category === "canceled") return true;
  if (allowBackward) return true;
  const fromRank = CATEGORY_RANK[from.category];
  const toRank = CATEGORY_RANK[to.category];
  return toRank > fromRank || (toRank === fromRank && to.position > from.position);
}

/**
 * Pure. What the issue's automation rules do after a pull request change.
 *
 * Each rule computes a target status from the issue's links. A rule only acts on the edge: when its
 * target differs from what it computed last time and is set. Candidates apply in position order
 * against a running status and forward by category, then by position, so a manual move ahead
 * sticks and a later rule cannot undo an earlier one. A rule with `allowBackward` may also move
 * back, but only on a later evaluation (its first evaluation is forward only) and only while no
 * earlier candidate has moved the issue in this evaluation. Every rule's computed target is
 * returned for the next run, whether or not its move was allowed, so a refused move is not retried
 * on every webhook.
 */
export function evaluateGitHubRules(input: EvaluateRulesInput): EvaluateRulesResult {
  const repoLinkById = new Map(input.repoLinks.map((link) => [link.id, link.repoExternalId]));
  const linkedRepos = new Set(repoLinkById.values());
  const rules = [...input.rules].sort(
    (a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  const nextTargets = new Map<string, string | undefined>();
  const candidates: { ruleId: string; statusId: string; allowBackward: boolean }[] = [];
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
      candidates.push({
        ruleId: rule.id,
        statusId: computed,
        // A rule's first evaluation is forward only: `previousTargets` holds a key only after a
        // prior evaluation recorded this rule for the issue.
        allowBackward: rule.allowBackward === true && input.previousTargets.has(rule.id),
      });
    }
  }

  let running = input.currentStatusId;
  let winningRuleId: string | null = null;
  const current = input.statusesById.get(running);
  if (current !== undefined) {
    let state = current;
    for (const candidate of candidates) {
      const to = input.statusesById.get(candidate.statusId);
      if (to === undefined || candidate.statusId === running) continue;
      // A backward move applies only while no earlier candidate has moved the issue.
      const allowBackward = candidate.allowBackward && winningRuleId === null;
      if (!canMove(state, to, allowBackward)) continue;
      running = candidate.statusId;
      state = to;
      winningRuleId = candidate.ruleId;
    }
  }
  return {
    nextStatusId: winningRuleId === null ? null : running,
    winningRuleId,
    nextTargets,
  };
}
