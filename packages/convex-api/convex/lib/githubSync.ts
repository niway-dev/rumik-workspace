/**
 * The GitHub reads that turn a webhook, a retry or the daily refresh into a Rumik change: one pull
 * request re-read, and one installation re-read. They run inside an action (`ctx` can call GitHub
 * and the database), return the result the inbox records, and throw only what the inbox should
 * classify: a refusal from GitHub is handled here, anything else bubbles.
 */
import { deriveReviewState } from "@rumik/domain/git";
import { internal } from "../_generated/api";
import type { ActionCtx } from "../_generated/server";
import {
  classifyGitHubError,
  GitHubApiError,
  type EventResult,
  type GitHubPullRequest,
} from "./githubClient";
import type { GitHubRuntime } from "./githubRuntime";
import type { PullRequestSnapshot } from "./githubPullRequests";

type Ctx = Pick<ActionCtx, "runQuery" | "runMutation" | "scheduler">;
type Runtime = Extract<GitHubRuntime, { status: "ok" }>;

/** GitHub's pull request as the snapshot mutation stores it. Pure. */
export function snapshotOf(pr: GitHubPullRequest): PullRequestSnapshot {
  const merged = pr.merged === true || (pr.merged_at ?? null) !== null;
  const updatedAt = Date.parse(pr.updated_at);
  return {
    externalId: String(pr.id),
    number: pr.number,
    url: pr.html_url,
    title: pr.title,
    body: pr.body ?? "",
    headRef: pr.head.ref,
    baseRef: pr.base.ref,
    state: merged
      ? "merged"
      : pr.state === "closed"
        ? "closed"
        : pr.draft === true
          ? "draft"
          : "open",
    headRepoId: pr.head.repo === null ? null : String(pr.head.repo.id),
    baseRepoId: String(pr.base.repo.id),
    authorExternalId: pr.user === null ? "" : String(pr.user.id),
    authorLogin: pr.user === null ? "ghost" : pr.user.login,
    externalUpdatedAt: Number.isFinite(updatedAt) ? updatedAt : 0,
  };
}

/**
 * Re-reads one pull request and its reviews from GitHub and applies them. The time the fetch
 * started rides along: the snapshot mutation refuses it when a newer fetch already landed.
 * A 401, or a 403 that is not a rate limit, degrades the installation and ends the event; a 404
 * ends it; anything else throws for the inbox to retry.
 */
export async function refreshPullRequest(
  ctx: Ctx,
  runtime: Runtime,
  target: { installationId: string; repoExternalId: string; prNumber: number },
): Promise<EventResult> {
  const installation = await ctx.runQuery(internal.githubInternal.getEventInstallation, {
    installationId: target.installationId,
  });
  if (installation === null) {
    return { kind: "terminal", error: "No workspace holds this GitHub installation" };
  }
  if (installation.status === "suspended") {
    return { kind: "terminal", error: "The GitHub installation is suspended" };
  }
  const fetchStartedAt = Date.now();
  try {
    const pr = await runtime.client.getPullRequest(
      target.installationId,
      target.repoExternalId,
      target.prNumber,
    );
    const reviews = await runtime.client.listPullRequestReviews(
      target.installationId,
      target.repoExternalId,
      target.prNumber,
    );
    const pendingReviewers = pr.requested_reviewers ?? [];
    const reviewState = deriveReviewState(
      reviews.map((review) => ({
        id: review.id,
        reviewerId: review.user === null ? null : String(review.user.id),
        state: review.state,
        submittedAt: review.submitted_at,
        isBot: review.user?.type === "Bot",
      })),
      pendingReviewers.some((reviewer) => reviewer.type !== "Bot") ||
        (pr.requested_teams?.length ?? 0) > 0,
      pr.user === null ? null : String(pr.user.id),
      new Set(pendingReviewers.map((reviewer) => String(reviewer.id))),
    );
    await ctx.runMutation(internal.githubInternal.applyPullRequestSnapshot, {
      workspaceId: installation.workspaceId,
      installationLogicalId: installation.installationLogicalId,
      repoExternalId: target.repoExternalId,
      repoFullName: pr.base.repo.full_name,
      pr: snapshotOf(pr),
      reviewState,
      fetchStartedAt,
    });
    return { kind: "processed" };
  } catch (error) {
    return await degradeOrRethrow(ctx, installation.installationLogicalId, error);
  }
}

/** A refused App marks the installation `degraded` and ends the event; any other error is the caller's. */
export async function degradeOrRethrow(
  ctx: Pick<ActionCtx, "runMutation">,
  installationLogicalId: string,
  error: unknown,
): Promise<EventResult> {
  if (error instanceof GitHubApiError) {
    const failure = classifyGitHubError(error, Date.now());
    if (failure.kind === "degraded") {
      await ctx.runMutation(internal.githubInternal.markInstallationDegraded, {
        installationLogicalId,
        message: failure.reason,
      });
      return { kind: "terminal", error: failure.reason };
    }
  }
  throw error;
}

/**
 * Reads the installation's repositories from GitHub and replaces the workspace cache. A refusal
 * from GitHub (401, or a 403 that is not a rate limit) marks the installation `degraded` and ends
 * quietly; a rate limit or transient error is thrown so the caller's retry loop (the event inbox,
 * or the scheduler's failure log) handles it. A success restores a degraded installation.
 */
export async function syncInstallationReposCache(
  ctx: Pick<ActionCtx, "runMutation">,
  runtime: Runtime,
  target: { installationLogicalId: string; installationId: string },
): Promise<void> {
  try {
    const { repos, truncated } = await runtime.client.listInstallationRepositories(
      target.installationId,
    );
    await ctx.runMutation(internal.githubInternal.replaceInstallationRepos, {
      installationLogicalId: target.installationLogicalId,
      repos: repos.map((repo) => ({
        repoExternalId: String(repo.id),
        repoFullName: repo.full_name,
        defaultBranch: repo.default_branch,
        isPrivate: repo.private,
      })),
      truncated,
    });
  } catch (error) {
    if (error instanceof GitHubApiError) {
      const failure = classifyGitHubError(error, Date.now());
      if (failure.kind === "degraded") {
        await ctx.runMutation(internal.githubInternal.markInstallationDegraded, {
          installationLogicalId: target.installationLogicalId,
          message: failure.reason,
        });
        return;
      }
    }
    throw error;
  }
}

/**
 * Reads the installation from GitHub and records what GitHub says: gone (`404`), suspended or
 * active. A change to the repositories it can reach re-reads the repository cache inline, so a
 * rate limit or 5xx keeps the event in the inbox retry loop.
 */
export async function refreshInstallation(
  ctx: Ctx,
  runtime: Runtime,
  installationId: string,
  options: { syncRepos: boolean },
): Promise<EventResult> {
  const installation = await ctx.runQuery(internal.githubInternal.getEventInstallation, {
    installationId,
  });
  if (installation === null) {
    return { kind: "terminal", error: "No workspace holds this GitHub installation" };
  }
  let state: "active" | "suspended" | "removed";
  try {
    const live = await runtime.client.getInstallation(installationId);
    state = live.suspended_at === null ? "active" : "suspended";
  } catch (error) {
    if (error instanceof GitHubApiError && error.status === 404) {
      state = "removed";
    } else {
      return await degradeOrRethrow(ctx, installation.installationLogicalId, error);
    }
  }
  const logicalId = await ctx.runMutation(internal.githubInternal.applyInstallationState, {
    installationId,
    state,
  });
  if (logicalId !== null && state === "active" && options.syncRepos) {
    await syncInstallationReposCache(ctx, runtime, {
      installationLogicalId: logicalId,
      installationId,
    });
  }
  return { kind: "processed" };
}
