import { v } from "convex/values";
import { writeAuditEvent } from "./lib/auditLog";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery } from "./_generated/server";
import { RETRY_BACKOFF_MS } from "./lib/githubClient";
import { deploymentEnv } from "./lib/githubEnv";
import { applyPullRequestSnapshot as applySnapshot } from "./lib/githubPullRequests";
import { leaseHeld, PROCESSING_LEASE_MS } from "./lib/githubWebhook";
import { findActiveWorkspace } from "./lib/workspaceState";

/** One run plus every backoff retry; a run that dies on the last one has nothing left to try. */
const MAX_EVENT_ATTEMPTS = RETRY_BACKOFF_MS.length + 1;
/** Rate-limit retries have their own cap, separate from transient attempts. */
const MAX_RATE_LIMIT_ATTEMPTS = 12;
/** A scheduled retry fires this much after its backoff ends, so clock skew cannot make it early. */
const RETRY_SCHEDULE_CUSHION_MS = 1_000;
const DAY_MS = 24 * 60 * 60_000;
const PRUNE_BATCH = 200;
const SWEEP_BATCH = 20;
const TERMINAL_EVENT_STATUSES = ["processed", "failed", "handled_terminal"] as const;

// Internal GitHub functions: the webhook inbox and the installation token cache. Nothing here is
// public, and none of it is reachable by an agent: the HTTP route and the scheduler are the only
// callers. The App config row and the encrypted tokens never leave the server.

/** The Manifest Flow's stored App config (Layer 9b.2 writes it), or `null`. The HTTP webhook route decrypts it. */
export const getAppConfig = internalQuery({
  args: {},
  handler: async (ctx) =>
    await ctx.db
      .query("githubAppConfig")
      .withIndex("by_singleton", (q) => q.eq("singletonKey", "default"))
      .first(),
});

/**
 * Records one verified, supported delivery. A duplicate `X-GitHub-Delivery` is never a second row:
 * `pending`, `processed` and `handled_terminal` rows, and a `processing` row whose 5 minute lease is
 * still held, answer `deduplicated`. A `failed` row or an expired lease is reset to `pending` and
 * scheduled again; a new delivery is inserted `pending` and scheduled at once.
 */
export const ingestWebhook = internalMutation({
  args: {
    deliveryId: v.string(),
    event: v.string(),
    action: v.optional(v.string()),
    installationId: v.optional(v.string()),
    repoExternalId: v.optional(v.string()),
    prNumber: v.optional(v.number()),
  },
  handler: async (ctx, args): Promise<{ deduplicated: boolean }> => {
    const now = Date.now();
    const existing = await ctx.db
      .query("externalEvents")
      .withIndex("by_provider_delivery", (q) =>
        q.eq("provider", "github").eq("deliveryId", args.deliveryId),
      )
      .first();
    if (existing !== null) {
      const recoverable =
        existing.status === "failed" ||
        (existing.status === "processing" && !leaseHeld(existing, now));
      if (!recoverable) return { deduplicated: true };
      await ctx.db.patch(existing._id, {
        status: "pending",
        processingStartedAt: undefined,
        nextRetryAt: undefined,
        attempts: 0,
        rateLimitAttempts: undefined,
      });
      await ctx.scheduler.runAfter(0, internal.githubActions.processEvent, {
        eventId: existing._id,
      });
      return { deduplicated: false };
    }
    const eventId = await ctx.db.insert("externalEvents", {
      provider: "github",
      deliveryId: args.deliveryId,
      event: args.event,
      ...(args.action !== undefined && { action: args.action }),
      ...(args.installationId !== undefined && { installationId: args.installationId }),
      ...(args.repoExternalId !== undefined && { repoExternalId: args.repoExternalId }),
      ...(args.prNumber !== undefined && { prNumber: args.prNumber }),
      status: "pending",
      attempts: 0,
      receivedAt: now,
    });
    await ctx.scheduler.runAfter(0, internal.githubActions.processEvent, { eventId });
    return { deduplicated: false };
  },
});

/**
 * Takes the processing lease of an event: a `pending` row, a `failed` row whose scheduled retry time
 * has come, or a `processing` row whose lease expired becomes `processing` with
 * `processingStartedAt = now` and one more attempt. Anything else (a live lease, a finished event,
 * a failed event still inside its backoff or out of retries) is `null`, so two concurrent runs never
 * both process it and an orphaned scheduled run cannot skip a backoff. The returned `leaseStartedAt`
 * is the token `markEventResult` must present.
 */
export const claimEvent = internalMutation({
  args: { eventId: v.id("externalEvents") },
  handler: async (ctx, { eventId }) => {
    const row = await ctx.db.get(eventId);
    if (row === null) return null;
    const now = Date.now();
    const claimable =
      row.status === "pending" ||
      (row.status === "failed" && row.nextRetryAt !== undefined && now >= row.nextRetryAt) ||
      (row.status === "processing" && !leaseHeld(row, now));
    if (!claimable) return null;
    const attempts = row.attempts + 1;
    await ctx.db.patch(eventId, {
      status: "processing",
      processingStartedAt: now,
      nextRetryAt: undefined,
      attempts,
    });
    return {
      leaseStartedAt: now,
      deliveryId: row.deliveryId,
      event: row.event,
      action: row.action,
      installationId: row.installationId,
      repoExternalId: row.repoExternalId,
      prNumber: row.prNumber,
      attempts,
    };
  },
});

/**
 * Ends one run: `processed`, `handled_terminal`, or `failed` with the next attempt scheduled at
 * `retryAtMs` (a `null` time leaves the event `failed` for good). The lease is released. A run that
 * no longer holds the lease (it stalled past 5 minutes and another run took over) writes nothing, so
 * it cannot overwrite the newer run's outcome or schedule a duplicate retry.
 */
export const markEventResult = internalMutation({
  args: {
    eventId: v.id("externalEvents"),
    leaseStartedAt: v.number(),
    result: v.union(
      v.object({ kind: v.literal("processed") }),
      v.object({ kind: v.literal("terminal"), error: v.string() }),
      v.object({
        kind: v.literal("failed"),
        error: v.string(),
        retryAtMs: v.union(v.number(), v.null()),
        rateLimited: v.optional(v.boolean()),
      }),
    ),
  },
  handler: async (ctx, { eventId, leaseStartedAt, result }) => {
    const row = await ctx.db.get(eventId);
    if (row === null || row.status !== "processing" || row.processingStartedAt !== leaseStartedAt) {
      return;
    }
    const now = Date.now();
    const base = { processingStartedAt: undefined, nextRetryAt: undefined };
    if (result.kind === "processed") {
      await ctx.db.patch(eventId, { ...base, status: "processed", processedAt: now });
      return;
    }
    if (result.kind === "terminal") {
      await ctx.db.patch(eventId, {
        ...base,
        status: "handled_terminal",
        lastError: result.error.slice(0, 500),
        processedAt: now,
      });
      return;
    }
    const rateLimited = result.rateLimited === true;
    const rateLimitAttempts = Math.min(
      MAX_RATE_LIMIT_ATTEMPTS,
      (row.rateLimitAttempts ?? 0) + (rateLimited ? 1 : 0),
    );
    const exhausted = rateLimited && rateLimitAttempts >= MAX_RATE_LIMIT_ATTEMPTS;
    const retryAtMs = exhausted ? null : result.retryAtMs;
    await ctx.db.patch(eventId, {
      ...base,
      status: "failed",
      lastError: result.error.slice(0, 500),
      ...(rateLimited ? { attempts: Math.max(0, row.attempts - 1), rateLimitAttempts } : {}),
      ...(retryAtMs !== null && { nextRetryAt: retryAtMs }),
    });
    if (retryAtMs !== null) {
      await ctx.scheduler.runAfter(
        Math.max(0, retryAtMs - now) + RETRY_SCHEDULE_CUSHION_MS,
        internal.githubActions.processEvent,
        { eventId },
      );
    }
  },
});

/** The cached (encrypted) installation access token, or `null`. */
export const getInstallationToken = internalQuery({
  args: { installationId: v.string() },
  handler: async (ctx, { installationId }) => {
    const row = await ctx.db
      .query("githubInstallationTokens")
      .withIndex("by_installation_id", (q) => q.eq("installationId", installationId))
      .first();
    return row === null ? null : { encryptedToken: row.encryptedToken, expiresAt: row.expiresAt };
  },
});

/** Stores the encrypted installation token, replacing the previous one for the installation. */
export const putInstallationToken = internalMutation({
  args: { installationId: v.string(), encryptedToken: v.string(), expiresAt: v.number() },
  handler: async (ctx, { installationId, encryptedToken, expiresAt }) => {
    const row = await ctx.db
      .query("githubInstallationTokens")
      .withIndex("by_installation_id", (q) => q.eq("installationId", installationId))
      .first();
    if (row === null) {
      await ctx.db.insert("githubInstallationTokens", {
        installationId,
        encryptedToken,
        expiresAt,
      });
    } else {
      await ctx.db.patch(row._id, { encryptedToken, expiresAt });
    }
  },
});

// ---- setup: confirmation states, the App config and the repository cache (Layer 9b.2) -----------

const oauthKind = v.union(v.literal("manifest"), v.literal("install"), v.literal("user_oauth"));

/**
 * The state a callback may act on: the hash matches, it is unexpired, its callback has not run and
 * it is not consumed, and its kind is one the calling route handles. `null` for anything else, so a
 * replayed, expired or foreign callback learns nothing. Returns only what the callback needs.
 */
export const getOAuthStateForCallback = internalQuery({
  args: { stateHash: v.string(), kinds: v.array(oauthKind) },
  handler: async (ctx, { stateHash, kinds }) => {
    const row = await ctx.db
      .query("githubOAuthStates")
      .withIndex("by_state_hash", (q) => q.eq("stateHash", stateHash))
      .first();
    if (
      row === null ||
      !kinds.includes(row.kind) ||
      row.callbackCompletedAt !== undefined ||
      row.consumedAt !== undefined ||
      row.expiresAt <= Date.now() ||
      (await findActiveWorkspace(ctx.db, row.workspaceId)) === null
    ) {
      return null;
    }
    return { kind: row.kind, returnPath: row.returnPath };
  },
});

/**
 * Stamps the callback's GitHub-verified result on the state and marks the callback done, once. The
 * result holds ids and logins (and, for a Manifest App, encrypted secrets), never a user token.
 * `false` when the state is no longer open: two concurrent callbacks cannot both complete it.
 *
 * The row is re-keyed to `confirmHash`: the `state` that started the flow is known to whoever
 * started it (it sits in the GitHub URL they may have handed to someone else), so it can never be
 * the credential that commits the result. Only the browser the callback redirects to learns the
 * confirmation token, and `state` itself is dead from here on.
 */
export const completeOAuthCallback = internalMutation({
  args: {
    stateHash: v.string(),
    confirmHash: v.string(),
    kinds: v.array(oauthKind),
    pendingResult: v.any(),
  },
  handler: async (ctx, { stateHash, confirmHash, kinds, pendingResult }): Promise<boolean> => {
    const row = await ctx.db
      .query("githubOAuthStates")
      .withIndex("by_state_hash", (q) => q.eq("stateHash", stateHash))
      .first();
    const now = Date.now();
    if (
      row === null ||
      !kinds.includes(row.kind) ||
      row.callbackCompletedAt !== undefined ||
      row.consumedAt !== undefined ||
      row.expiresAt <= now ||
      (await findActiveWorkspace(ctx.db, row.workspaceId)) === null
    ) {
      return false;
    }
    await ctx.db.patch(row._id, {
      stateHash: confirmHash,
      pendingResult,
      callbackCompletedAt: now,
    });
    return true;
  },
});

/**
 * Deletes the stored App config and the cached installation tokens (encrypted under the old key).
 * Internal only: an operator runs it from the dashboard or CLI to rotate or replace the App. No
 * public function and no member can clear the deployment-wide App.
 */
export const clearStoredAppConfig = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ cleared: boolean }> => {
    const config = await ctx.db
      .query("githubAppConfig")
      .withIndex("by_singleton", (q) => q.eq("singletonKey", "default"))
      .first();
    if (config !== null) await ctx.db.delete(config._id);
    const tokens = await ctx.db.query("githubInstallationTokens").take(500);
    for (const token of tokens) await ctx.db.delete(token._id);
    return { cleared: config !== null };
  },
});

/** The installation a repository sync reads: its GitHub id and workspace, or `null` when gone. */
export const getInstallationForSync = internalQuery({
  args: { installationLogicalId: v.string() },
  handler: async (ctx, { installationLogicalId }) => {
    const row = await ctx.db
      .query("githubInstallations")
      .withIndex("by_logical_id", (q) => q.eq("id", installationLogicalId))
      .first();
    if (row === null || row.status === "removed" || row.status === "suspended") return null;
    if ((await findActiveWorkspace(ctx.db, row.workspaceId)) === null) return null;
    return { installationId: row.installationId, workspaceId: row.workspaceId };
  },
});

const repositoryInput = v.object({
  repoExternalId: v.string(),
  repoFullName: v.string(),
  defaultBranch: v.string(),
  isPrivate: v.boolean(),
});

/**
 * Makes `installationRepos` for the installation equal to `repos`: new rows inserted, changed rows
 * patched (a rename updates the cached full name), rows GitHub no longer lists deleted. A success
 * also restores a `degraded` installation to `active` (GitHub accepted the App again).
 */
export const replaceInstallationRepos = internalMutation({
  args: {
    installationLogicalId: v.string(),
    repos: v.array(repositoryInput),
    /** True when GitHub's page cap hid repositories, so unseen cached rows must be kept. */
    truncated: v.optional(v.boolean()),
  },
  handler: async (ctx, { installationLogicalId, repos, truncated }): Promise<{ count: number }> => {
    const installation = await ctx.db
      .query("githubInstallations")
      .withIndex("by_logical_id", (q) => q.eq("id", installationLogicalId))
      .first();
    if (installation === null || installation.status === "removed") return { count: 0 };
    if ((await findActiveWorkspace(ctx.db, installation.workspaceId)) === null) {
      return { count: 0 };
    }
    const now = Date.now();
    const existing = await ctx.db
      .query("installationRepos")
      .withIndex("by_ws_installation", (q) =>
        q
          .eq("workspaceId", installation.workspaceId)
          .eq("installationLogicalId", installationLogicalId),
      )
      .collect();
    const byRepo = new Map(existing.map((row) => [row.repoExternalId, row]));
    const seen = new Set<string>();
    for (const repo of repos) {
      if (seen.has(repo.repoExternalId)) continue;
      seen.add(repo.repoExternalId);
      const row = byRepo.get(repo.repoExternalId);
      if (row === undefined) {
        await ctx.db.insert("installationRepos", {
          workspaceId: installation.workspaceId,
          installationLogicalId,
          ...repo,
          syncedAt: now,
        });
      } else {
        await ctx.db.patch(row._id, { ...repo, syncedAt: now });
      }
    }
    for (const row of existing) {
      if (truncated !== true && !seen.has(row.repoExternalId)) await ctx.db.delete(row._id);
    }
    if (installation.status === "degraded") {
      await ctx.db.patch(installation._id, {
        status: "active",
        statusMessage: undefined,
        updatedAt: now,
      });
    }
    return { count: seen.size };
  },
});

/** GitHub refused the App for this installation: show it as `degraded` (a later success restores it). */
export const markInstallationDegraded = internalMutation({
  args: { installationLogicalId: v.string(), message: v.string() },
  handler: async (ctx, { installationLogicalId, message }) => {
    const row = await ctx.db
      .query("githubInstallations")
      .withIndex("by_logical_id", (q) => q.eq("id", installationLogicalId))
      .first();
    if (row === null || row.status === "removed" || row.status === "suspended") return;
    if ((await findActiveWorkspace(ctx.db, row.workspaceId)) === null) return;
    await ctx.db.patch(row._id, {
      status: "degraded",
      statusMessage: message.slice(0, 200),
      updatedAt: Date.now(),
    });
  },
});

// ---- pull requests, installations and recovery (Layer 9b.3) -------------------------------------

/**
 * The workspace's installation for a GitHub installation id: the one row that is not `removed`
 * (the id is bound to a single workspace deployment-wide). `null` when no workspace holds it.
 */
export const getEventInstallation = internalQuery({
  args: { installationId: v.string() },
  handler: async (ctx, { installationId }) => {
    const row = (
      await ctx.db
        .query("githubInstallations")
        .withIndex("by_installation_id", (q) => q.eq("installationId", installationId))
        .collect()
    ).find((installation) => installation.status !== "removed");
    if (row === undefined) return null;
    if ((await findActiveWorkspace(ctx.db, row.workspaceId)) === null) return null;
    return {
      installationLogicalId: row.id,
      workspaceId: row.workspaceId,
      status: row.status,
    };
  },
});

const reviewState = v.union(
  v.literal("none"),
  v.literal("requested"),
  v.literal("changes_requested"),
  v.literal("approved"),
);

/** The mutation behind every pull request re-read: see `lib/githubPullRequests.ts`. */
export const applyPullRequestSnapshot = internalMutation({
  args: {
    workspaceId: v.string(),
    installationLogicalId: v.string(),
    repoExternalId: v.string(),
    repoFullName: v.string(),
    pr: v.object({
      externalId: v.string(),
      number: v.number(),
      url: v.string(),
      title: v.string(),
      body: v.string(),
      headRef: v.string(),
      baseRef: v.string(),
      state: v.union(
        v.literal("draft"),
        v.literal("open"),
        v.literal("merged"),
        v.literal("closed"),
      ),
      headRepoId: v.union(v.string(), v.null()),
      baseRepoId: v.string(),
      authorExternalId: v.string(),
      authorLogin: v.string(),
      externalUpdatedAt: v.number(),
    }),
    reviewState,
    fetchStartedAt: v.number(),
  },
  handler: async (ctx, args) =>
    await applySnapshot(ctx.db, {
      ...args,
      siteUrl: deploymentEnv().SITE_URL?.trim() || undefined,
    }),
});

/**
 * Sets an installation's status to what GitHub itself reports (the webhook is only a hint): `removed`
 * frees the installation id for another workspace, `suspended` pauses it, and `active` also restores
 * a `suspended` or `degraded` one. Returns the logical id when the installation is still in use.
 */
export const applyInstallationState = internalMutation({
  args: {
    installationId: v.string(),
    state: v.union(v.literal("active"), v.literal("suspended"), v.literal("removed")),
  },
  handler: async (ctx, { installationId, state }): Promise<string | null> => {
    const row = (
      await ctx.db
        .query("githubInstallations")
        .withIndex("by_installation_id", (q) => q.eq("installationId", installationId))
        .collect()
    ).find((installation) => installation.status !== "removed");
    if (row === undefined) return null;
    if ((await findActiveWorkspace(ctx.db, row.workspaceId)) === null) return null;
    const now = Date.now();
    if (state === "removed") {
      await ctx.db.patch(row._id, {
        status: "removed",
        statusMessage: undefined,
        archivedAt: now,
        updatedAt: now,
      });
      // The same cleanup `disconnectInstallation` does: a reinstall starts from no stale links.
      const cached = await ctx.db
        .query("installationRepos")
        .withIndex("by_ws_installation", (q) =>
          q.eq("workspaceId", row.workspaceId).eq("installationLogicalId", row.id),
        )
        .collect();
      for (const repo of cached) await ctx.db.delete(repo._id);
      const links = await ctx.db
        .query("repoLinks")
        .withIndex("by_ws_team", (q) => q.eq("workspaceId", row.workspaceId))
        .collect();
      let archivedLinks = 0;
      for (const link of links) {
        if (link.installationLogicalId === row.id && link.archivedAt === undefined) {
          await ctx.db.patch(link._id, { archivedAt: now, updatedAt: now });
          archivedLinks += 1;
        }
      }
      await writeAuditEvent(ctx.db, {
        workspaceId: row.workspaceId,
        action: "github.installation_disconnected",
        actor: { kind: "system", id: "system" },
        target: { kind: "github_installation", id: row.id },
        outcome: "success",
        metadata: { installationId, count: archivedLinks },
      });
      return null;
    }
    if (row.status !== state) {
      await ctx.db.patch(row._id, { status: state, statusMessage: undefined, updatedAt: now });
    }
    return row.id;
  },
});

/**
 * Recovers rows whose scheduled run never reached an answer: every `processing` lease that
 * expired, every stale `pending` row and every overdue `failed` retry (including a rate-limit
 * wait, even after six attempts). All three candidate sets are read before any row is mutated, so
 * a row reset to `pending` cannot be picked up twice in one sweep. The cron runs every 10
 * minutes.
 */
export const sweepStuckEvents = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ recovered: number; failed: number }> => {
    const now = Date.now();
    const staleBefore = now - PROCESSING_LEASE_MS;
    const stuck = await ctx.db
      .query("externalEvents")
      .withIndex("by_status_processing", (q) =>
        q.eq("status", "processing").lt("processingStartedAt", staleBefore),
      )
      .take(SWEEP_BATCH);
    const stalePending = await ctx.db
      .query("externalEvents")
      .withIndex("by_status_received", (q) =>
        q.eq("status", "pending").lt("receivedAt", staleBefore),
      )
      .take(SWEEP_BATCH);
    const overdueFailed = await ctx.db
      .query("externalEvents")
      .withIndex("by_status_nextRetry", (q) =>
        q.eq("status", "failed").gt("nextRetryAt", undefined).lt("nextRetryAt", staleBefore),
      )
      .take(SWEEP_BATCH);
    let recovered = 0;
    let failed = 0;
    for (const row of stuck) {
      if (row.attempts >= MAX_EVENT_ATTEMPTS) {
        await ctx.db.patch(row._id, {
          status: "failed",
          processingStartedAt: undefined,
          nextRetryAt: undefined,
          lastError: "The run stopped without an answer and the attempts are spent",
        });
        failed++;
        continue;
      }
      await ctx.db.patch(row._id, {
        status: "pending",
        processingStartedAt: undefined,
        nextRetryAt: undefined,
        receivedAt: now,
      });
      await ctx.scheduler.runAfter(0, internal.githubActions.processEvent, { eventId: row._id });
      recovered++;
    }
    for (const row of [...stalePending, ...overdueFailed]) {
      await ctx.db.patch(row._id, {
        status: "pending",
        processingStartedAt: undefined,
        nextRetryAt: undefined,
        receivedAt: now,
      });
      await ctx.scheduler.runAfter(0, internal.githubActions.processEvent, { eventId: row._id });
      recovered++;
    }
    return { recovered, failed };
  },
});

/** A stored delivery id (legacy number or string) as a decimal string, or `null` when unusable. */
function deliveryIdString(value: number | string | undefined | null): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value < 0) return null;
    value = String(value);
  }
  return /^\d{1,20}$/.test(value) ? value : null;
}

/** The redelivery watermark, or `null` before the first run. */
export const getDeliveryCursor = internalQuery({
  args: {},
  handler: async (ctx) => {
    const row = await ctx.db
      .query("webhookDeliveryCursors")
      .withIndex("by_provider_singleton", (q) =>
        q.eq("provider", "github").eq("singletonKey", "default"),
      )
      .first();
    return row === null
      ? null
      : {
          lastCheckedAt: row.lastCheckedAt,
          lastDeliveryId: deliveryIdString(row.lastDeliveryId),
        };
  },
});

export const advanceDeliveryCursor = internalMutation({
  args: { lastCheckedAt: v.number(), lastDeliveryId: v.union(v.string(), v.null()) },
  handler: async (ctx, { lastCheckedAt, lastDeliveryId }) => {
    const row = await ctx.db
      .query("webhookDeliveryCursors")
      .withIndex("by_provider_singleton", (q) =>
        q.eq("provider", "github").eq("singletonKey", "default"),
      )
      .first();
    const incoming = deliveryIdString(lastDeliveryId);
    const existing = deliveryIdString(row?.lastDeliveryId);
    const chosen =
      incoming === null || existing === null
        ? (incoming ?? existing)
        : BigInt(incoming) > BigInt(existing)
          ? incoming
          : existing;
    if (row === null) {
      await ctx.db.insert("webhookDeliveryCursors", {
        provider: "github",
        singletonKey: "default",
        lastCheckedAt,
        ...(chosen === null ? {} : { lastDeliveryId: chosen }),
      });
    } else {
      await ctx.db.patch(row._id, {
        lastCheckedAt,
        ...(chosen === null ? {} : { lastDeliveryId: chosen }),
      });
    }
  },
});

/**
 * Reserves the one redelivery a failed delivery may get. `true` when the caller may ask GitHub to
 * redeliver `guid`: the inbox has no row for it (so we never answered it) and it was never
 * redelivered before. The reservation is written first, so a crash after it never causes a second
 * attempt: at most one redelivery per `guid`, ever.
 */
export const reserveRedelivery = internalMutation({
  args: { deliveryGuid: v.string() },
  handler: async (ctx, { deliveryGuid }): Promise<boolean> => {
    const inbox = await ctx.db
      .query("externalEvents")
      .withIndex("by_provider_delivery", (q) =>
        q.eq("provider", "github").eq("deliveryId", deliveryGuid),
      )
      .first();
    if (inbox !== null) return false;
    const done = await ctx.db
      .query("webhookRedeliveries")
      .withIndex("by_provider_guid", (q) =>
        q.eq("provider", "github").eq("deliveryGuid", deliveryGuid),
      )
      .first();
    if (done !== null) return false;
    await ctx.db.insert("webhookRedeliveries", {
      provider: "github",
      deliveryGuid,
      redeliveredAt: Date.now(),
    });
    return true;
  },
});

/** Gives back a reservation GitHub never accepted, so that delivery may be asked for again. */
export const releaseRedelivery = internalMutation({
  args: { deliveryGuid: v.string() },
  handler: async (ctx, { deliveryGuid }) => {
    const row = await ctx.db
      .query("webhookRedeliveries")
      .withIndex("by_provider_guid", (q) =>
        q.eq("provider", "github").eq("deliveryGuid", deliveryGuid),
      )
      .first();
    if (row !== null) await ctx.db.delete(row._id);
  },
});

const RULE_STATE_PRUNE_BATCH = 200;

/**
 * Deletes a rule's edge memory left behind by an edit (all of it once the rule is archived), one
 * page per run. It reads the rule's current `stateVersion`, so rows written under the live
 * definition stay, even when a later edit scheduled another run.
 */
export const pruneStaleRuleState = internalMutation({
  args: { workspaceId: v.string(), ruleId: v.string(), cursor: v.union(v.string(), v.null()) },
  handler: async (ctx, { workspaceId, ruleId, cursor }): Promise<{ deleted: number }> => {
    const rule = await ctx.db
      .query("automationRules")
      .withIndex("by_logical_id", (q) => q.eq("id", ruleId))
      .first();
    const current =
      rule === null || rule.archivedAt !== undefined ? Infinity : (rule.stateVersion ?? 0);
    const page = await ctx.db
      .query("ruleEvaluationState")
      .withIndex("by_ws_rule", (q) => q.eq("workspaceId", workspaceId).eq("ruleId", ruleId))
      .paginate({ cursor, numItems: RULE_STATE_PRUNE_BATCH });
    let deleted = 0;
    for (const row of page.page) {
      if ((row.ruleVersion ?? 0) >= current) continue;
      await ctx.db.delete(row._id);
      deleted++;
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.githubInternal.pruneStaleRuleState, {
        workspaceId,
        ruleId,
        cursor: page.continueCursor,
      });
    }
    return { deleted };
  },
});

/** Installations whose pull requests are still worth re-reading (not removed, suspended or degraded). */
export const listActiveInstallations = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("githubInstallations")
      .withIndex("by_status", (q) => q.eq("status", "active"))
      .collect();
    return rows.map((row) => ({
      installationLogicalId: row.id,
      workspaceId: row.workspaceId,
      installationId: row.installationId,
    }));
  },
});

/**
 * One page of an installation's open and draft pull requests (one entry per repository and number).
 * A workspace may hold several installations, so a repository cached under another one is left to it.
 * A repository no cache names (past GitHub's page cap) stays: any installation may try it.
 */
export const listOpenPullRequestTargets = internalQuery({
  args: {
    workspaceId: v.string(),
    installationLogicalId: v.string(),
    state: v.union(v.literal("open"), v.literal("draft")),
    cursor: v.union(v.string(), v.null()),
    limit: v.number(),
  },
  handler: async (ctx, { workspaceId, installationLogicalId, state, cursor, limit }) => {
    if ((await findActiveWorkspace(ctx.db, workspaceId)) === null) {
      return { targets: [], next: null };
    }
    const page = await ctx.db
      .query("pullRequestLinks")
      .withIndex("by_ws_state", (q) => q.eq("workspaceId", workspaceId).eq("state", state))
      .paginate({ cursor, numItems: limit });
    const reachable = new Map<string, boolean>();
    const canRead = async (repoExternalId: string): Promise<boolean> => {
      const known = reachable.get(repoExternalId);
      if (known !== undefined) return known;
      const cached = await ctx.db
        .query("installationRepos")
        .withIndex("by_ws_repo", (q) =>
          q.eq("workspaceId", workspaceId).eq("repoExternalId", repoExternalId),
        )
        .collect();
      const answer =
        cached.length === 0 ||
        cached.some((row) => row.installationLogicalId === installationLogicalId);
      reachable.set(repoExternalId, answer);
      return answer;
    };
    const seen = new Set<string>();
    const targets: { repoExternalId: string; number: number }[] = [];
    for (const row of page.page) {
      const key = `${row.repoExternalId}#${row.number}`;
      if (row.unlinkedAt !== undefined || seen.has(key)) continue;
      seen.add(key);
      if (!(await canRead(row.repoExternalId))) continue;
      targets.push({ repoExternalId: row.repoExternalId, number: row.number });
    }
    return { targets, next: page.isDone ? null : page.continueCursor };
  },
});

/**
 * The daily cleanup: expired confirmation states (older than a day), finished or failed inbox rows
 * and redelivery records (older than 30 days). Each table is cut in batches; a full batch schedules
 * another run, so a large backlog drains without one long mutation.
 */
export const pruneOldRecords = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ deleted: number }> => {
    const now = Date.now();
    let deleted = 0;
    let more = false;
    const states = await ctx.db
      .query("githubOAuthStates")
      .withIndex("by_expires", (q) => q.lt("expiresAt", now - DAY_MS))
      .take(PRUNE_BATCH);
    for (const row of states) await ctx.db.delete(row._id);
    deleted += states.length;
    more ||= states.length === PRUNE_BATCH;

    // Only terminal statuses are pruned, queried per status so old `pending` and `processing`
    // rows can never take the batch and hide finished rows behind them.
    const cutoff = now - 30 * DAY_MS;
    let finished = 0;
    let terminalCapHit = false;
    for (const status of TERMINAL_EVENT_STATUSES) {
      const remaining = PRUNE_BATCH - finished;
      if (remaining <= 0) {
        terminalCapHit = true;
        break;
      }
      const events = await ctx.db
        .query("externalEvents")
        .withIndex("by_status_received", (q) => q.eq("status", status).lt("receivedAt", cutoff))
        .take(remaining);
      for (const row of events) await ctx.db.delete(row._id);
      finished += events.length;
      if (events.length === remaining) {
        terminalCapHit = true;
        break;
      }
    }
    deleted += finished;
    more ||= terminalCapHit;

    const redeliveries = await ctx.db
      .query("webhookRedeliveries")
      .withIndex("by_redelivered", (q) => q.lt("redeliveredAt", now - 30 * DAY_MS))
      .take(PRUNE_BATCH);
    for (const row of redeliveries) await ctx.db.delete(row._id);
    deleted += redeliveries.length;
    more ||= redeliveries.length === PRUNE_BATCH;

    if (more) await ctx.scheduler.runAfter(0, internal.githubInternal.pruneOldRecords, {});
    return { deleted };
  },
});
