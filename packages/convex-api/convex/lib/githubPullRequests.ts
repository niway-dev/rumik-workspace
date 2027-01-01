/**
 * Applies one GitHub pull request snapshot to Rumik: links it to the issues it names, decides which
 * links are trusted, and runs the issue's automation rules. It runs inside one internal mutation, so
 * a snapshot either lands whole or not at all. Nothing here is reachable by a member or an agent;
 * the writes go through the raw db, and every issue move is an operation by the `github`
 * integration (`source: "integration"`, on behalf of the PR author when they are a verified member).
 */
import {
  evaluateGitHubRules,
  extractIssueReferences,
  type EngineRule,
  type ReviewState,
  type RuleLink,
} from "@rumik/domain/git";
import { newLogicalId, type ScopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { completionFor } from "../model/issues";
import { ensureDefaultRules } from "./githubDefaultRules";
import { appendOperationWith } from "./guard";
import { findActiveWorkspace } from "./workspaceState";

/** Active pull request links per issue. */
export const MAX_ACTIVE_LINKS_PER_ISSUE = 50;

type Db = GenericDatabaseWriter<DataModel>;
type PullRequestState = Doc<"pullRequestLinks">["state"];

/** A pull request as the snapshot mutation takes it: GitHub's answer reduced to what Rumik stores. */
export type PullRequestSnapshot = {
  externalId: string;
  number: number;
  url: string;
  title: string;
  body: string;
  headRef: string;
  baseRef: string;
  state: PullRequestState;
  /** `null` when the head repository was deleted (a fork that no longer exists). */
  headRepoId: string | null;
  baseRepoId: string;
  /** `""` for a deleted ("ghost") author. */
  authorExternalId: string;
  authorLogin: string;
  externalUpdatedAt: number;
};

export type ApplySnapshotInput = {
  workspaceId: string;
  installationLogicalId: string;
  repoExternalId: string;
  repoFullName: string;
  pr: PullRequestSnapshot;
  reviewState: ReviewState;
  /** When the action started reading GitHub: an older fetch than one already applied is stale. */
  fetchStartedAt: number;
  /** This deployment's web origin: a key in one of its URLs counts as a reference. */
  siteUrl: string | undefined;
};

export type ApplySnapshotResult = {
  stale: boolean;
  /** Issues the pull request is now linked to. */
  linked: number;
  /** Links not stored because the issue was at its cap. */
  dropped: number;
  /** Issues an automation rule moved. */
  moved: number;
};

/** Is `memberId` an active member who can read `teamId`? Owners and admins read every team. */
async function isActiveTeamMember(db: Db, workspaceId: string, memberId: string, teamId: string) {
  const member = await db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", memberId))
    .first();
  if (member === null || member.workspaceId !== workspaceId || member.status !== "active") {
    return false;
  }
  if (member.role !== "member") return true;
  const membership = await db
    .query("teamMembers")
    .withIndex("by_ws_team_member", (q) =>
      q.eq("workspaceId", workspaceId).eq("teamId", teamId).eq("memberId", memberId),
    )
    .first();
  return membership !== null && membership.archivedAt === undefined;
}

/** The workspace member whose verified GitHub account is `externalUserId`, or `null`. */
async function memberOfGitHubAccount(
  db: Db,
  workspaceId: string,
  externalUserId: string,
): Promise<string | null> {
  if (externalUserId === "") return null;
  const rows = await db
    .query("externalIdentities")
    .withIndex("by_provider_external", (q) =>
      q.eq("provider", "github").eq("externalUserId", externalUserId),
    )
    .collect();
  const row = rows.find((r) => r.workspaceId === workspaceId && r.archivedAt === undefined);
  if (row === undefined) return null;
  // A suspended or removed member keeps no attribution: the operation is the integration's alone.
  const member = await db
    .query("members")
    .withIndex("by_logical_id", (q) => q.eq("id", row.memberId))
    .first();
  return member !== null && member.workspaceId === workspaceId && member.status === "active"
    ? row.memberId
    : null;
}

/**
 * Is this link trusted for an issue of `teamId`? A same-repository pull request, a merged one, and
 * one by a verified, active member of the issue's team are. Computed now, from the issue's current
 * team and the current members: a person removed from the team stops being trusted, and an issue
 * moved to another team re-asks.
 */
export async function isTrustedLink(
  db: Db,
  workspaceId: string,
  link: Pick<Doc<"pullRequestLinks">, "isFork" | "state" | "authorExternalId">,
  teamId: string,
): Promise<boolean> {
  if (!link.isFork || link.state === "merged") return true;
  const memberId = await memberOfGitHubAccount(db, workspaceId, link.authorExternalId);
  return memberId !== null && (await isActiveTeamMember(db, workspaceId, memberId, teamId));
}

/** Frees one slot on an issue at its cap for a trusted link: the oldest closed stranger, else the oldest stranger. */
function evictionCandidate(
  active: readonly { row: Doc<"pullRequestLinks">; trusted: boolean }[],
): Doc<"pullRequestLinks"> | null {
  const strangers = active
    .filter((entry) => !entry.trusted)
    .sort((a, b) => a.row.createdAt - b.row.createdAt);
  return (strangers.find((e) => e.row.state === "closed") ?? strangers[0])?.row ?? null;
}

async function upsertRuleState(
  db: Db,
  workspaceId: string,
  issueId: string,
  existing: readonly Doc<"ruleEvaluationState">[],
  nextTargets: ReadonlyMap<string, string | undefined>,
  versions: ReadonlyMap<string, number>,
  now: number,
): Promise<void> {
  const byRule = new Map(existing.map((row) => [row.ruleId, row]));
  for (const [ruleId, target] of nextTargets) {
    const row = byRule.get(ruleId);
    const ruleVersion = versions.get(ruleId) ?? 0;
    if (row === undefined) {
      await db.insert("ruleEvaluationState", {
        workspaceId,
        issueId,
        ruleId,
        ...(target === undefined ? {} : { lastTargetStatusId: target }),
        ruleVersion,
        evaluatedAt: now,
      });
    } else if (row.lastTargetStatusId !== target || (row.ruleVersion ?? 0) !== ruleVersion) {
      await db.patch(row._id, { lastTargetStatusId: target, ruleVersion, evaluatedAt: now });
    }
  }
}

/**
 * Re-evaluates the automation rules of one issue and applies the move, if any. Returns whether the
 * issue moved. `authorMemberId` is the delegating person recorded on the operation, when they can read the issue's team.
 */
async function evaluateIssue(
  db: Db,
  workspaceId: string,
  issue: Doc<"issues">,
  authorMemberId: string | null,
  now: number,
): Promise<boolean> {
  // Keep the workspace filter on every `by_root` read here: docs/features/issues.md
  const stored = await db
    .query("pullRequestLinks")
    .withIndex("by_root", (q) => q.eq("rootId", issue.id))
    .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
    .collect();
  const links: RuleLink[] = [];
  for (const row of stored) {
    if (row.unlinkedAt !== undefined) continue;
    const trusted = await isTrustedLink(db, workspaceId, row, issue.teamId);
    // The stored flag is a display snapshot: keep it honest, but rules read `trusted` computed here.
    if (row.trusted !== trusted) await db.patch(row._id, { trusted, updatedAt: now });
    links.push({
      repoExternalId: row.repoExternalId,
      targetBranch: row.targetBranch,
      state: row.state,
      reviewState: row.reviewState,
      isClosing: row.isClosing,
      trusted,
    });
  }

  const repoLinks = (
    await db
      .query("repoLinks")
      .withIndex("by_ws_team", (q) => q.eq("workspaceId", workspaceId).eq("teamId", issue.teamId))
      .collect()
  ).filter((row) => row.archivedAt === undefined);
  // Workspaces that connected GitHub before connecting seeded the rules get them here.
  await ensureDefaultRules(db, {
    workspaceId,
    teamId: issue.teamId,
    actor: { kind: "integration", id: "github" },
  });
  const ruleRows = (
    await db
      .query("automationRules")
      .withIndex("by_ws_team", (q) => q.eq("workspaceId", workspaceId).eq("teamId", issue.teamId))
      .collect()
  ).filter((row) => row.enabled && row.archivedAt === undefined);
  const versions = new Map(ruleRows.map((row) => [row.id, row.stateVersion ?? 0]));
  const rules: EngineRule[] = ruleRows.map((row) => ({
    id: row.id,
    position: row.position,
    trigger: row.trigger,
    repoLinkId: row.repoLinkId,
    targetBranchGlob: row.targetBranchGlob,
    allowBackward: row.allowBackward,
    action: row.action,
  }));
  const statuses = (
    await db
      .query("statuses")
      .withIndex("by_ws_team", (q) => q.eq("workspaceId", workspaceId).eq("teamId", issue.teamId))
      .collect()
  ).filter((row) => row.archivedAt === undefined);
  const previous = await db
    .query("ruleEvaluationState")
    .withIndex("by_ws_issue", (q) => q.eq("workspaceId", workspaceId).eq("issueId", issue.id))
    .collect();

  const result = evaluateGitHubRules({
    links,
    repoLinks: repoLinks.map((row) => ({ id: row.id, repoExternalId: row.repoExternalId })),
    rules,
    statusesById: new Map(
      statuses.map((row) => [row.id, { category: row.category, position: row.position }]),
    ),
    currentStatusId: issue.statusId,
    // A row written under an older version of its rule counts as never evaluated.
    previousTargets: new Map(
      previous
        .filter((row) => (row.ruleVersion ?? 0) === versions.get(row.ruleId))
        .map((row) => [row.ruleId, row.lastTargetStatusId]),
    ),
  });
  await upsertRuleState(db, workspaceId, issue.id, previous, result.nextTargets, versions, now);
  if (result.nextStatusId === null || result.winningRuleId === null) return false;

  const target = statuses.find((row) => row.id === result.nextStatusId)!;
  const completion = completionFor(target.category, now);
  const rev = issue.rev + 1;
  const githubActor = { kind: "integration", id: "github" } as const;
  const patch: Record<string, unknown> = { statusId: target.id, updatedBy: githubActor };
  const set: Record<string, unknown> = { statusId: target.id, updatedBy: githubActor };
  // A forward move keeps the first timestamp of the same kind, as a manual move does.
  const completedAt =
    completion.completedAt === undefined
      ? undefined
      : (issue.completedAt ?? completion.completedAt);
  const canceledAt =
    completion.canceledAt === undefined ? undefined : (issue.canceledAt ?? completion.canceledAt);
  if (completedAt !== issue.completedAt) {
    set.completedAt = completedAt;
    patch.completedAt = completedAt ?? null;
  }
  if (canceledAt !== issue.canceledAt) {
    set.canceledAt = canceledAt;
    patch.canceledAt = canceledAt ?? null;
  }
  await db.patch(issue._id, { ...set, rev, updatedAt: now });
  // `updatedBy` rides both the row and the operation patch, as every member-visible change does.
  // The delegator is recorded only when that person can read the issue's team: a pull request in
  // any connected repository can name an issue of a team its author does not belong to.
  const onBehalfOf =
    authorMemberId !== null &&
    (await isActiveTeamMember(db, workspaceId, authorMemberId, issue.teamId))
      ? authorMemberId
      : null;
  await appendOperationWith(
    db,
    workspaceId,
    { kind: "integration", id: "github" },
    {
      source: "integration",
      ...(onBehalfOf === null ? {} : { onBehalfOf: { kind: "member", id: onBehalfOf } }),
      ruleId: result.winningRuleId,
      kind: "update",
      scopeKey: issue.scopeKey as ScopeKey,
      rootKind: "issue",
      rootId: issue.id,
      rootRev: rev,
      entityKind: "issue",
      entityId: issue.id,
      patch,
    },
  );
  return true;
}

/**
 * Applies one snapshot of a pull request. The `pullRequestSyncCursors` watermark comes first: a
 * snapshot fetched before the newest one already applied is `stale` and changes nothing, so two
 * overlapping re-reads (or a delayed delivery) cannot move a merged pull request back to open.
 */
export async function applyPullRequestSnapshot(
  db: Db,
  input: ApplySnapshotInput,
): Promise<ApplySnapshotResult> {
  const { workspaceId, repoExternalId, pr } = input;
  const result: ApplySnapshotResult = { stale: false, linked: 0, dropped: 0, moved: 0 };
  const now = Date.now();
  const workspace = await findActiveWorkspace(db, workspaceId);
  if (workspace === null) return result;

  const installation = await db
    .query("githubInstallations")
    .withIndex("by_logical_id", (q) => q.eq("id", input.installationLogicalId))
    .first();
  if (
    installation === null ||
    installation.workspaceId !== workspaceId ||
    installation.status === "removed"
  ) {
    return result;
  }
  // GitHub answered with this installation's token: it is no longer refusing the App.
  if (installation.status === "degraded") {
    await db.patch(installation._id, {
      status: "active",
      statusMessage: undefined,
      updatedAt: now,
    });
  }

  const cursor = await db
    .query("pullRequestSyncCursors")
    .withIndex("by_ws_repo_number", (q) =>
      q.eq("workspaceId", workspaceId).eq("repoExternalId", repoExternalId).eq("number", pr.number),
    )
    .first();
  if (cursor !== null && input.fetchStartedAt < cursor.lastFetchStartedAt) {
    return { ...result, stale: true };
  }
  if (cursor === null) {
    await db.insert("pullRequestSyncCursors", {
      workspaceId,
      repoExternalId,
      number: pr.number,
      lastFetchStartedAt: input.fetchStartedAt,
    });
  } else {
    await db.patch(cursor._id, { lastFetchStartedAt: input.fetchStartedAt });
  }

  // A renamed repository keeps its numeric id: refresh the name every link shows.
  const repoLinks = await db
    .query("repoLinks")
    .withIndex("by_ws_repo", (q) =>
      q.eq("workspaceId", workspaceId).eq("repoExternalId", repoExternalId),
    )
    .collect();
  for (const link of repoLinks) {
    if (link.archivedAt === undefined && link.repoFullName !== input.repoFullName) {
      await db.patch(link._id, { repoFullName: input.repoFullName, updatedAt: now });
    }
  }

  const { references } = extractIssueReferences({
    prefixes: [workspace.issuePrefix, ...workspace.previousPrefixes],
    branch: pr.headRef,
    title: pr.title,
    body: pr.body,
    ...(input.siteUrl === undefined ? {} : { rumikOrigins: [input.siteUrl] }),
  });
  // Private drafts live in `changesets`, not `issues`, so an unpublished draft cannot be named here.
  const matched = new Map<string, { issue: Doc<"issues">; isClosing: boolean }>();
  // Archived (and so trashed) issues the pull request still names: a link they have stays, and
  // they get no new link and no rule run.
  const held = new Map<string, { isClosing: boolean; teamId: string }>();
  for (const reference of references) {
    const issue = await db
      .query("issues")
      .withIndex("by_ws_number", (q) =>
        q.eq("workspaceId", workspaceId).eq("number", reference.number),
      )
      .first();
    if (issue === null) continue;
    if (issue.archivedAt === undefined) {
      matched.set(issue.id, { issue, isClosing: reference.isClosing });
    } else {
      held.set(issue.id, { isClosing: reference.isClosing, teamId: issue.teamId });
    }
  }

  const isFork = pr.headRepoId === null || pr.headRepoId !== pr.baseRepoId;
  const authorMemberId = await memberOfGitHubAccount(db, workspaceId, pr.authorExternalId);
  const existing = await db
    .query("pullRequestLinks")
    .withIndex("by_ws_repo_number", (q) =>
      q.eq("workspaceId", workspaceId).eq("repoExternalId", repoExternalId).eq("number", pr.number),
    )
    .collect();

  // Issues the pull request no longer names (an edit, or a `skip` directive) lose their link.
  const affected = new Map<string, Doc<"issues"> | null>();
  for (const row of existing) {
    if (row.unlinkedAt === undefined && !matched.has(row.rootId) && !held.has(row.rootId)) {
      await db.patch(row._id, { unlinkedAt: now, updatedAt: now });
      affected.set(row.rootId, null);
    }
  }

  const fields = {
    externalId: pr.externalId,
    repoFullName: input.repoFullName,
    url: pr.url,
    title: pr.title,
    state: pr.state,
    targetBranch: pr.baseRef,
    isFork,
    authorExternalId: pr.authorExternalId,
    authorLogin: pr.authorLogin,
    externalUpdatedAt: pr.externalUpdatedAt,
  };
  // A held link still follows the pull request, so it is current when the issue is restored.
  for (const [issueId, { isClosing, teamId }] of held) {
    const own = existing.find((row) => row.rootId === issueId && row.unlinkedAt === undefined);
    if (own === undefined) continue;
    const trusted = await isTrustedLink(
      db,
      workspaceId,
      { isFork, state: pr.state, authorExternalId: pr.authorExternalId },
      teamId,
    );
    await db.patch(own._id, {
      ...fields,
      reviewState: input.reviewState,
      isClosing,
      trusted,
      updatedAt: now,
    });
  }
  for (const [issueId, { issue, isClosing }] of matched) {
    const trusted = await isTrustedLink(
      db,
      workspaceId,
      { isFork, state: pr.state, authorExternalId: pr.authorExternalId },
      issue.teamId,
    );
    const own = existing.find((row) => row.rootId === issueId);
    const patch = { ...fields, reviewState: input.reviewState, isClosing, trusted, updatedAt: now };
    if (own !== undefined && own.unlinkedAt === undefined) {
      await db.patch(own._id, patch);
      result.linked++;
    } else {
      // A new link, or one that was unlinked and is named again: either takes a slot.
      const siblings = (
        await db
          .query("pullRequestLinks")
          .withIndex("by_root", (q) => q.eq("rootId", issueId))
          .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
          .collect()
      ).filter((row) => row.unlinkedAt === undefined);
      let room = siblings.length < MAX_ACTIVE_LINKS_PER_ISSUE;
      if (!room && trusted) {
        const entries = [];
        for (const row of siblings) {
          entries.push({ row, trusted: await isTrustedLink(db, workspaceId, row, issue.teamId) });
        }
        const evicted = evictionCandidate(entries);
        if (evicted !== null) {
          await db.patch(evicted._id, { unlinkedAt: now, updatedAt: now });
          room = true;
        }
      }
      if (!room) {
        result.dropped++;
        continue;
      }
      if (own !== undefined) {
        await db.patch(own._id, { ...patch, unlinkedAt: undefined });
      } else {
        await db.insert("pullRequestLinks", {
          id: newLogicalId(),
          workspaceId,
          rootKind: "issue",
          rootId: issueId,
          provider: "github",
          repoExternalId,
          number: pr.number,
          createdAt: now,
          ...patch,
        });
      }
      result.linked++;
    }
    affected.set(issueId, issue);
  }

  for (const [issueId, known] of affected) {
    const issue =
      known ??
      (await db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .filter((q) => q.eq(q.field("workspaceId"), workspaceId))
        .first());
    if (issue === null || issue.archivedAt !== undefined) continue;
    // `known` was read before the links changed; the evaluation reads the links themselves.
    if (await evaluateIssue(db, workspaceId, issue, authorMemberId, now)) result.moved++;
  }
  return result;
}
