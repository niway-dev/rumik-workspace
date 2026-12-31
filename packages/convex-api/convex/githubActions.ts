import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, type ActionCtx } from "./_generated/server";
import {
  GitHubApiError,
  classifyGitHubError,
  eventResultFromError,
  type EventResult,
} from "./lib/githubClient";
import { loadGitHubRuntime } from "./lib/githubRuntime";
import {
  refreshInstallation,
  refreshPullRequest,
  syncInstallationReposCache,
} from "./lib/githubSync";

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
 * What a claimed event does. A pull request or review re-reads the pull request and applies it;
 * an `installation` event re-reads the installation; an `installation_repositories` event also
 * refreshes the repository cache. The payload is only a routing hint: every fact comes from GitHub.
 */
async function handleEvent(ctx: ActionCtx, claimed: ClaimedEvent): Promise<EventResult> {
  const runtime = await loadGitHubRuntime(ctx);
  if (runtime.status !== "ok") {
    return { kind: "terminal", error: `The GitHub App is unavailable (${runtime.code})` };
  }
  switch (claimed.event) {
    case "pull_request":
    case "pull_request_review": {
      const { installationId, repoExternalId, prNumber } = claimed;
      if (installationId === undefined || repoExternalId === undefined || prNumber === undefined) {
        return {
          kind: "terminal",
          error: "The delivery does not name an installation, repository and pull request",
        };
      }
      return await refreshPullRequest(ctx, runtime, { installationId, repoExternalId, prNumber });
    }
    case "installation":
    case "installation_repositories": {
      if (claimed.installationId === undefined) {
        return { kind: "terminal", error: "The delivery does not name an installation" };
      }
      return await refreshInstallation(ctx, runtime, claimed.installationId, {
        syncRepos: true,
      });
    }
    default:
      return { kind: "terminal", error: `No handler for ${claimed.event}` };
  }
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
      result = await handleEvent(ctx, claimed);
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
 * `refreshInstallationRepos` (a lead asks), and shared with the inline installation webhook sync.
 * A refusal from GitHub (401, or a 403 that is not a rate limit) marks the installation `degraded`
 * instead of failing the job; anything else throws so the scheduler's own failure log shows it. A
 * success restores a degraded installation.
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
    await syncInstallationReposCache(ctx, runtime, {
      installationLogicalId,
      installationId: installation.installationId,
    });
  },
});

export const rereadInstallation = internalAction({
  args: { installationId: v.string() },
  handler: async (ctx, { installationId }) => {
    const runtime = await loadGitHubRuntime(ctx);
    if (runtime.status !== "ok") return;
    await refreshInstallation(ctx, runtime, installationId, { syncRepos: true });
  },
});

const MAX_DELIVERY_PAGES = 3;
const MAX_REDELIVERIES_PER_RUN = 20;
const REDELIVERY_LOOKBACK_MS = 5 * 60_000;
const FIRST_RUN_LOOKBACK_MS = 60 * 60_000;

/**
 * Asks GitHub to send again a webhook that never reached us: a delivery GitHub saw fail with a 5xx
 * or a timeout (`status_code` 0). Never a 4xx (our own `401`, `413` and `503` answers are verdicts,
 * and sending them again would loop). Each `guid` is redelivered once, ever, and never when the
 * inbox already holds it. A clean no-op while the App is unconfigured.
 */
export const redeliverFailedDeliveries = internalAction({
  args: {},
  handler: async (ctx) => {
    const runtime = await loadGitHubRuntime(ctx);
    if (runtime.status !== "ok") return;
    const startedAt = Date.now();
    const cursor = await ctx.runQuery(internal.githubInternal.getDeliveryCursor, {});
    const since =
      (cursor?.lastCheckedAt ?? startedAt - FIRST_RUN_LOOKBACK_MS) - REDELIVERY_LOOKBACK_MS;
    const knownUpTo = cursor?.lastDeliveryId ?? null;
    let newest: string | null = null;
    let redelivered = 0;
    let next: string | undefined;
    // The cursor moves unless the redelivery cap cut the run: then the rest is left for the next
    // run, and the one-per-guid reservation keeps that re-scan from sending anything twice. Running
    // out of pages does not hold it back (the scan is newest-first, so a busy window would pin the
    // cursor for good); a delivery older than the pages read is left to the daily refresh.
    let capped = false;
    pages: for (let page = 0; page < MAX_DELIVERY_PAGES; page++) {
      const { deliveries, next: following } = await runtime.client.listHookDeliveries(next);
      for (const delivery of deliveries) {
        const deliveryId = BigInt(delivery.id);
        if (newest === null || deliveryId > BigInt(newest)) newest = delivery.id;
        if (
          (knownUpTo !== null && deliveryId <= BigInt(knownUpTo)) ||
          Date.parse(delivery.delivered_at) < since
        ) {
          break pages;
        }
        if (
          delivery.status_code === 503 ||
          (delivery.status_code !== 0 && delivery.status_code < 500)
        ) {
          continue;
        }
        if (redelivered >= MAX_REDELIVERIES_PER_RUN) {
          capped = true;
          break pages;
        }
        const reserved = await ctx.runMutation(internal.githubInternal.reserveRedelivery, {
          deliveryGuid: delivery.guid,
        });
        if (!reserved) continue;
        try {
          await runtime.client.redeliverHookDelivery(delivery.id);
        } catch (error) {
          // A 4xx other than a rate limit (the delivery aged out, or is gone) will never succeed:
          // keep its reservation and move on, or it would stall every later run. Anything else
          // means GitHub did not take the request, so the delivery keeps its one redelivery.
          if (
            error instanceof GitHubApiError &&
            error.status >= 400 &&
            error.status < 500 &&
            classifyGitHubError(error, Date.now()).kind !== "rate_limited"
          ) {
            continue;
          }
          await ctx.runMutation(internal.githubInternal.releaseRedelivery, {
            deliveryGuid: delivery.guid,
          });
          throw error;
        }
        redelivered++;
      }
      if (following === null) break;
      next = following;
    }
    if (capped) return;
    await ctx.runMutation(internal.githubInternal.advanceDeliveryCursor, {
      lastCheckedAt: startedAt,
      lastDeliveryId: newest,
    });
  },
});

const REFRESH_PAGE_SIZE = 50;
const MAX_REFRESHES_PER_RUN = 500;
/** The daily refresh leaves this many calls of GitHub's hourly quota for webhooks and users. */
const MIN_RATE_LIMIT_REMAINING = 500;

/**
 * Re-reads every open and draft pull request linked to an issue, once a day, to repair a delivery
 * that was lost. It stops as soon as GitHub reports fewer than 500 calls left in the window (or
 * after 500 pull requests), and treats a failure on one pull request as that pull request's: the
 * rest still run. A clean no-op while the App is unconfigured.
 */
export const refreshOpenPullRequests = internalAction({
  args: {},
  handler: async (ctx) => {
    const runtime = await loadGitHubRuntime(ctx);
    if (runtime.status !== "ok") return;
    const installations = await ctx.runQuery(internal.githubInternal.listActiveInstallations, {});
    let refreshed = 0;
    installations: for (const installation of installations) {
      // A pull request linked to several issues, or listed as open and draft, is read once.
      const seen = new Set<string>();
      for (const state of ["open", "draft"] as const) {
        let cursor: string | null = null;
        do {
          const page: {
            targets: { repoExternalId: string; number: number }[];
            next: string | null;
          } = await ctx.runQuery(internal.githubInternal.listOpenPullRequestTargets, {
            workspaceId: installation.workspaceId,
            installationLogicalId: installation.installationLogicalId,
            state,
            cursor,
            limit: REFRESH_PAGE_SIZE,
          });
          for (const target of page.targets) {
            const key = `${target.repoExternalId}#${target.number}`;
            if (seen.has(key)) continue;
            seen.add(key);
            if (refreshed >= MAX_REFRESHES_PER_RUN) return;
            const remaining = runtime.client.rateLimitRemaining(installation.installationId);
            if (remaining !== null && remaining <= MIN_RATE_LIMIT_REMAINING) {
              continue installations;
            }
            try {
              const outcome = await refreshPullRequest(ctx, runtime, {
                installationId: installation.installationId,
                repoExternalId: target.repoExternalId,
                prNumber: target.number,
              });
              // Suspended, removed or refused: every other pull request of this installation
              // would fail the same way, so move on to the next installation.
              if (outcome.kind === "terminal") continue installations;
            } catch (error) {
              // A rate limit on an App-JWT `/app/...` call ends the run; an installation-scoped
              // one belongs to this installation, so the next installation still gets refreshed.
              // Any other failure is that pull request's, and tomorrow tries it again.
              if (classifyGitHubError(error, Date.now()).kind === "rate_limited") {
                if (error instanceof GitHubApiError && error.path.startsWith("/app/")) return;
                continue installations;
              }
            }
            refreshed++;
          }
          cursor = page.next;
        } while (cursor !== null);
      }
    }
  },
});
