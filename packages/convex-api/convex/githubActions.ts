import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction } from "./_generated/server";
import {
  GitHubApiError,
  classifyGitHubError,
  eventResultFromError,
  type EventResult,
} from "./lib/githubClient";
import { loadGitHubRuntime } from "./lib/githubRuntime";

/** The inbox row `claimEvent` hands a run. */
export type ClaimedEvent = {
  /** The lease token: `markEventResult` ignores a run whose lease was taken over. */
  leaseStartedAt: number;
  deliveryId: string;
  event: string;
  action: string | undefined;
  installationId: string | undefined;
  repoExternalId: string | undefined;
  prNumber: number | undefined;
  attempts: number;
};

/**
 * What a claimed event does. Layer 9b.3 registers the pull request, review and installation
 * handlers; until then every event ends `handled_terminal` with that reason, so nothing is
 * claimed `processed` that no code processed.
 */
async function handleEvent(claimed: ClaimedEvent): Promise<EventResult> {
  return { kind: "terminal", error: `No handler for ${claimed.event} yet (Layer 9b.3)` };
}

/**
 * Runs one inbox event: takes the 5 minute lease (`null` when another run holds it or the event is
 * done), runs the handler, and records the outcome. A throw becomes a classified result (terminal,
 * a rate-limit wait, or the 30 s / 2 m / 10 m / 30 m / 2 h backoff), never an unhandled failure.
 */
export const processEvent = internalAction({
  args: { eventId: v.id("externalEvents") },
  handler: async (ctx, { eventId }) => {
    const claimed = await ctx.runMutation(internal.githubInternal.claimEvent, { eventId });
    if (claimed === null) return;
    let result: EventResult;
    try {
      result = await handleEvent(claimed);
    } catch (error) {
      result = eventResultFromError(error, claimed.attempts, Date.now());
    }
    await ctx.runMutation(internal.githubInternal.markEventResult, {
      eventId,
      leaseStartedAt: claimed.leaseStartedAt,
      result,
    });
  },
});

/**
 * Reads the installation's repositories from GitHub into the `installationRepos` cache that
 * `linkRepo` validates against. Scheduled by `confirmFlow` (a new installation) and by
 * `refreshInstallationRepos` (a lead asks). A refusal from GitHub (401, or a 403 that is not a rate
 * limit) marks the installation `degraded` instead of failing the job; anything else throws so the
 * scheduler's own failure log shows it. A success restores a degraded installation.
 */
export const syncInstallationRepos = internalAction({
  args: { installationLogicalId: v.string() },
  handler: async (ctx, { installationLogicalId }) => {
    const installation = await ctx.runQuery(internal.githubInternal.getInstallationForSync, {
      installationLogicalId,
    });
    if (installation === null) return;
    const runtime = await loadGitHubRuntime(ctx);
    if (runtime.status !== "ok") return;
    try {
      const repositories = await runtime.client.listInstallationRepositories(
        installation.installationId,
      );
      await ctx.runMutation(internal.githubInternal.replaceInstallationRepos, {
        installationLogicalId,
        repos: repositories.map((repo) => ({
          repoExternalId: String(repo.id),
          repoFullName: repo.full_name,
          defaultBranch: repo.default_branch,
          isPrivate: repo.private,
        })),
      });
    } catch (error) {
      const failure = classifyGitHubError(error, Date.now());
      if (error instanceof GitHubApiError && failure.kind === "degraded") {
        await ctx.runMutation(internal.githubInternal.markInstallationDegraded, {
          installationLogicalId,
          message: failure.reason,
        });
        return;
      }
      throw error;
    }
  },
});
