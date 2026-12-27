import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { GITHUB_APP_ENV_KEYS, bytesToBase64 } from "../convex/lib/githubCrypto";
import {
  classifyGitHubError,
  eventResultFromError,
  GitHubApiError,
} from "../convex/lib/githubClient";
import { PROCESSING_LEASE_MS, classifyWebhook, leaseHeld } from "../convex/lib/githubWebhook";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

// ---- fixtures -----------------------------------------------------------------------------------

const WEBHOOK_SECRET = "whsec_test_secret";

const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");

async function sign(body: string, secret = WEBHOOK_SECRET): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return `sha256=${hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)))}`;
}

async function privateKeyPem(): Promise<string> {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["sign"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  return `-----BEGIN PRIVATE KEY-----\n${bytesToBase64(der)}\n-----END PRIVATE KEY-----`;
}

async function configureEnv(): Promise<void> {
  vi.stubEnv("GITHUB_APP_ID", "12345");
  vi.stubEnv("GITHUB_APP_SLUG", "rumik-test");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", (await privateKeyPem()).replace(/\n/g, "\\n"));
  vi.stubEnv("GITHUB_APP_WEBHOOK_SECRET", WEBHOOK_SECRET);
  vi.stubEnv("GITHUB_APP_CLIENT_ID", "Iv1.test");
  vi.stubEnv("GITHUB_APP_CLIENT_SECRET", "client-secret");
}

type DeliveryInit = {
  body?: string;
  event?: string;
  delivery?: string | null;
  signature?: string | null;
};

const prBody = (action: string) =>
  JSON.stringify({
    action,
    installation: { id: 1001 },
    repository: { id: 42 },
    pull_request: { number: 7 },
  });

async function deliver(t: TestConvex, init: DeliveryInit = {}) {
  const body = init.body ?? prBody("opened");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (init.event !== null) headers["x-github-event"] = init.event ?? "pull_request";
  if (init.delivery !== null) headers["x-github-delivery"] = init.delivery ?? "delivery-1";
  const signature = init.signature === undefined ? await sign(body) : init.signature;
  if (signature !== null) headers["x-hub-signature-256"] = signature;
  return await t.fetch("/webhooks/github", { method: "POST", headers, body });
}

const events = (t: TestConvex) => t.run((ctx) => ctx.db.query("externalEvents").collect());

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

// ---- AC2: the endpoint ---------------------------------------------------------------------------

describe("AC2: POST /webhooks/github", () => {
  it("rejects a body over 5 MiB with 413 before anything else", async () => {
    await configureEnv();
    const t = newTest();
    const big = "x".repeat(5 * 1024 * 1024 + 1);
    const response = await deliver(t, { body: big });
    expect(response.status).toBe(413);
    expect(await events(t)).toEqual([]);
  });

  it("rejects missing headers with 400", async () => {
    await configureEnv();
    const t = newTest();
    expect((await deliver(t, { signature: null })).status).toBe(400);
    expect((await deliver(t, { delivery: null })).status).toBe(400);
    expect((await deliver(t, { event: null as unknown as string })).status).toBe(400);
  });

  it("answers 503 when no App is configured, and when the env is only partly set (fail closed)", async () => {
    const t = newTest();
    expect((await deliver(t)).status).toBe(503);

    vi.stubEnv("GITHUB_APP_ID", "12345");
    vi.stubEnv("GITHUB_APP_WEBHOOK_SECRET", WEBHOOK_SECRET);
    expect((await deliver(t)).status).toBe(503);
    expect(await events(t)).toEqual([]);
  });

  it("answers 401 for a wrong secret, a malformed header, and a body altered after signing", async () => {
    await configureEnv();
    const t = newTest();
    const body = prBody("opened");
    expect((await deliver(t, { body, signature: await sign(body, "other") })).status).toBe(401);
    expect((await deliver(t, { body, signature: "sha256=zz" })).status).toBe(401);
    expect((await deliver(t, { body, signature: await sign(`${body} `) })).status).toBe(401);
    expect(await events(t)).toEqual([]);
  });

  it("verifies the HMAC over the raw bytes, so a re-serialized body does not pass", async () => {
    await configureEnv();
    const t = newTest();
    const raw = '{"action":"opened",  "pull_request":{"number":7}}';
    const reserialized = JSON.stringify(JSON.parse(raw));
    expect((await deliver(t, { body: reserialized, signature: await sign(raw) })).status).toBe(401);
    expect((await deliver(t, { body: raw })).status).toBe(200);
  });

  it("answers 400 for a signed body that is not JSON", async () => {
    await configureEnv();
    const t = newTest();
    expect((await deliver(t, { body: "not json" })).status).toBe(400);
  });

  it("skips synchronize and unsupported events with 200 and no database write", async () => {
    await configureEnv();
    const t = newTest();
    const sync = await deliver(t, { body: prBody("synchronize"), delivery: "d-sync" });
    expect(sync.status).toBe(200);
    expect(await sync.json()).toEqual({ ok: true, skipped: true });
    const ping = await deliver(t, { event: "ping", body: '{"zen":"x"}', delivery: "d-ping" });
    expect(ping.status).toBe(200);
    expect(await events(t)).toEqual([]);
  });

  it("records a pull request delivery as pending with its routing fields, then schedules it", async () => {
    await configureEnv();
    const t = newTest();
    const response = await deliver(t, { delivery: "d-open" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const [row] = await events(t);
    expect(row).toMatchObject({
      provider: "github",
      deliveryId: "d-open",
      event: "pull_request",
      action: "opened",
      installationId: "1001",
      repoExternalId: "42",
      prNumber: 7,
      status: "pending",
      attempts: 0,
    });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    // No workspace holds installation 1001, so the handler ends terminal and says why.
    const [done] = await events(t);
    expect(done?.status).toBe("handled_terminal");
    expect(done?.lastError).toContain("No workspace holds this GitHub installation");
    expect(done?.processingStartedAt).toBeUndefined();
  });

  it("deduplicates a redelivery of a pending, processing (live lease) or processed event", async () => {
    await configureEnv();
    const t = newTest();
    await deliver(t, { delivery: "d-dup" });
    const [row] = await events(t);
    const id = row!._id;

    for (const status of ["pending", "processed", "handled_terminal"] as const) {
      await t.run((ctx) => ctx.db.patch(id, { status }));
      const again = await deliver(t, { delivery: "d-dup" });
      expect(await again.json()).toEqual({ ok: true, deduplicated: true });
    }
    await t.run((ctx) =>
      ctx.db.patch(id, { status: "processing", processingStartedAt: Date.now() }),
    );
    expect(await (await deliver(t, { delivery: "d-dup" })).json()).toEqual({
      ok: true,
      deduplicated: true,
    });
    expect(await events(t)).toHaveLength(1);
    await t.finishAllScheduledFunctions(vi.runAllTimers);
  });

  it("resets a failed event, and a processing event whose lease expired, to pending and runs it again", async () => {
    await configureEnv();
    const t = newTest();
    await deliver(t, { delivery: "d-retry" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const [row] = await events(t);
    const id = row!._id;

    await t.run((ctx) => ctx.db.patch(id, { status: "failed", lastError: "boom" }));
    expect(await (await deliver(t, { delivery: "d-retry" })).json()).toEqual({ ok: true });
    expect((await events(t))[0]?.status).toBe("pending");
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    await t.run((ctx) =>
      ctx.db.patch(id, {
        status: "processing",
        processingStartedAt: Date.now() - PROCESSING_LEASE_MS - 1,
      }),
    );
    expect(await (await deliver(t, { delivery: "d-retry" })).json()).toEqual({ ok: true });
    expect((await events(t))[0]?.status).toBe("pending");
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await events(t)).toHaveLength(1);
  });
});

// ---- the inbox lease -----------------------------------------------------------------------------

describe("the externalEvents lease", () => {
  async function pendingEvent(t: TestConvex): Promise<Id<"externalEvents">> {
    return await t.run((ctx) =>
      ctx.db.insert("externalEvents", {
        provider: "github",
        deliveryId: "d-lease",
        event: "pull_request",
        status: "pending",
        attempts: 0,
        receivedAt: Date.now(),
      }),
    );
  }

  it("claimEvent gives the lease once: a second claim while it is held is null", async () => {
    const t = newTest();
    const eventId = await pendingEvent(t);
    const first = await t.mutation(internal.githubInternal.claimEvent, { eventId });
    expect(first).toMatchObject({ deliveryId: "d-lease", attempts: 1 });
    expect(first?.leaseStartedAt).toBeTypeOf("number");
    expect(await t.mutation(internal.githubInternal.claimEvent, { eventId })).toBeNull();
    const row = await t.run((ctx) => ctx.db.get(eventId));
    expect(row).toMatchObject({ status: "processing", attempts: 1 });
    expect(row?.processingStartedAt).toBeTypeOf("number");
  });

  it("claimEvent takes over an expired lease and counts the attempt", async () => {
    const t = newTest();
    const eventId = await pendingEvent(t);
    await t.mutation(internal.githubInternal.claimEvent, { eventId });
    vi.advanceTimersByTime(PROCESSING_LEASE_MS + 1);
    const again = await t.mutation(internal.githubInternal.claimEvent, { eventId });
    expect(again?.attempts).toBe(2);
  });

  it("claimEvent never re-runs a finished event", async () => {
    const t = newTest();
    const eventId = await pendingEvent(t);
    for (const status of ["processed", "handled_terminal"] as const) {
      await t.run((ctx) => ctx.db.patch(eventId, { status }));
      expect(await t.mutation(internal.githubInternal.claimEvent, { eventId })).toBeNull();
    }
  });

  it("markEventResult releases the lease and schedules a retry only when told a time", async () => {
    const t = newTest();
    const eventId = await pendingEvent(t);
    const claimed = await t.mutation(internal.githubInternal.claimEvent, { eventId });
    const retryAtMs = Date.now() + 30_000;
    await t.mutation(internal.githubInternal.markEventResult, {
      eventId,
      leaseStartedAt: claimed!.leaseStartedAt,
      result: { kind: "failed", error: "x".repeat(900), retryAtMs },
    });
    const failed = await t.run((ctx) => ctx.db.get(eventId));
    expect(failed).toMatchObject({ status: "failed", nextRetryAt: retryAtMs });
    expect(failed?.lastError).toHaveLength(500);
    expect(failed?.processingStartedAt).toBeUndefined();
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    // The retry ran: the stub handler ends it terminal.
    expect((await t.run((ctx) => ctx.db.get(eventId)))?.status).toBe("handled_terminal");

    const other = await t.run((ctx) =>
      ctx.db.insert("externalEvents", {
        provider: "github",
        deliveryId: "d-final",
        event: "pull_request",
        status: "processing",
        attempts: 5,
        receivedAt: Date.now(),
      }),
    );
    await t.mutation(internal.githubInternal.markEventResult, {
      eventId: other,
      leaseStartedAt: 0,
      result: { kind: "failed", error: "gave up", retryAtMs: null },
    });
    // `other` held no lease (status processing, no start time): the late result is ignored.
    expect((await t.run((ctx) => ctx.db.get(other)))?.status).toBe("processing");
  });

  it("a run that lost its lease cannot overwrite the run that took it over", async () => {
    const t = newTest();
    const eventId = await pendingEvent(t);
    const stale = (await t.mutation(internal.githubInternal.claimEvent, { eventId }))!;
    vi.advanceTimersByTime(PROCESSING_LEASE_MS + 1);
    const fresh = (await t.mutation(internal.githubInternal.claimEvent, { eventId }))!;
    expect(fresh.leaseStartedAt).toBeGreaterThan(stale.leaseStartedAt);

    await t.mutation(internal.githubInternal.markEventResult, {
      eventId,
      leaseStartedAt: fresh.leaseStartedAt,
      result: { kind: "processed" },
    });
    await t.mutation(internal.githubInternal.markEventResult, {
      eventId,
      leaseStartedAt: stale.leaseStartedAt,
      result: { kind: "failed", error: "late", retryAtMs: Date.now() + 1000 },
    });
    const row = await t.run((ctx) => ctx.db.get(eventId));
    expect(row?.status).toBe("processed");
    expect(row?.lastError).toBeUndefined();
  });

  it("claimEvent leaves a failed event alone until its retry time, and forever when it has none", async () => {
    const t = newTest();
    const eventId = await pendingEvent(t);
    const retryAt = Date.now() + 120_000;
    await t.run((ctx) => ctx.db.patch(eventId, { status: "failed", nextRetryAt: retryAt }));
    expect(await t.mutation(internal.githubInternal.claimEvent, { eventId })).toBeNull();
    vi.advanceTimersByTime(120_000);
    const claimed = await t.mutation(internal.githubInternal.claimEvent, { eventId });
    expect(claimed).not.toBeNull();
    expect((await t.run((ctx) => ctx.db.get(eventId)))?.nextRetryAt).toBeUndefined();

    await t.run((ctx) =>
      ctx.db.patch(eventId, { status: "failed", processingStartedAt: undefined }),
    );
    expect(await t.mutation(internal.githubInternal.claimEvent, { eventId })).toBeNull();
  });

  it("tracks rate-limit attempts separately, keeping transient attempts and stopping at the cap", async () => {
    const t = newTest();
    const eventId = await pendingEvent(t);
    let claimed = (await t.mutation(internal.githubInternal.claimEvent, { eventId }))!;
    expect(claimed.attempts).toBe(1);
    for (let attempt = 1; attempt <= 12; attempt++) {
      const retryAtMs = Date.now() + 60_000;
      await t.mutation(internal.githubInternal.markEventResult, {
        eventId,
        leaseStartedAt: claimed.leaseStartedAt,
        result: { kind: "failed", error: "rate", retryAtMs, rateLimited: true },
      });
      const row = await t.run((ctx) => ctx.db.get(eventId));
      expect(row).toMatchObject({
        status: "failed",
        attempts: 0,
        rateLimitAttempts: attempt,
      });
      if (attempt < 12) {
        expect(row?.nextRetryAt).toBe(retryAtMs);
        vi.advanceTimersByTime(60_001);
        claimed = (await t.mutation(internal.githubInternal.claimEvent, { eventId }))!;
        expect(claimed.attempts).toBe(1);
      } else {
        expect(row?.nextRetryAt).toBeUndefined();
        expect(await t.mutation(internal.githubInternal.claimEvent, { eventId })).toBeNull();
      }
    }
  });

  it("a redelivered exhausted event gets a fresh rate-limit retry budget", async () => {
    const t = newTest();
    const eventId = await t.run((ctx) =>
      ctx.db.insert("externalEvents", {
        provider: "github",
        deliveryId: "d-rl-redelivered",
        event: "pull_request",
        status: "failed",
        attempts: 0,
        rateLimitAttempts: 12,
        receivedAt: Date.now(),
      }),
    );
    const ingested = await t.mutation(internal.githubInternal.ingestWebhook, {
      deliveryId: "d-rl-redelivered",
      event: "pull_request",
      action: "opened",
    });
    expect(ingested).toEqual({ deduplicated: false });
    const pending = await t.run((ctx) => ctx.db.get(eventId));
    expect(pending?.status).toBe("pending");
    expect(pending?.rateLimitAttempts).toBeUndefined();

    const claimed = (await t.mutation(internal.githubInternal.claimEvent, { eventId }))!;
    const retryAtMs = Date.now() + 60_000;
    await t.mutation(internal.githubInternal.markEventResult, {
      eventId,
      leaseStartedAt: claimed.leaseStartedAt,
      result: { kind: "failed", error: "rate", retryAtMs, rateLimited: true },
    });
    const row = await t.run((ctx) => ctx.db.get(eventId));
    expect(row).toMatchObject({
      status: "failed",
      attempts: 0,
      rateLimitAttempts: 1,
      nextRetryAt: retryAtMs,
    });
  });

  it("normalizes a legacy numeric delivery cursor and never moves it backward", async () => {
    const t = newTest();
    await t.run((ctx) =>
      ctx.db.insert("webhookDeliveryCursors", {
        provider: "github",
        singletonKey: "default",
        lastCheckedAt: 123,
        lastDeliveryId: 9007199254740991,
      }),
    );
    expect(await t.query(internal.githubInternal.getDeliveryCursor, {})).toEqual({
      lastCheckedAt: 123,
      lastDeliveryId: "9007199254740991",
    });

    await t.mutation(internal.githubInternal.advanceDeliveryCursor, {
      lastCheckedAt: 200,
      lastDeliveryId: "9007199254740993",
    });
    await t.mutation(internal.githubInternal.advanceDeliveryCursor, {
      lastCheckedAt: 300,
      lastDeliveryId: "9007199254740992",
    });
    expect(await t.query(internal.githubInternal.getDeliveryCursor, {})).toEqual({
      lastCheckedAt: 300,
      lastDeliveryId: "9007199254740993",
    });
    await t.mutation(internal.githubInternal.advanceDeliveryCursor, {
      lastCheckedAt: 400,
      lastDeliveryId: "9007199254740994",
    });
    expect(await t.query(internal.githubInternal.getDeliveryCursor, {})).toEqual({
      lastCheckedAt: 400,
      lastDeliveryId: "9007199254740994",
    });
  });
});

// ---- pure helpers --------------------------------------------------------------------------------

describe("classifyWebhook", () => {
  it("ingests the supported events and reads their routing ids", () => {
    expect(classifyWebhook("pull_request", JSON.parse(prBody("closed")))).toEqual({
      ingest: true,
      event: "pull_request",
      action: "closed",
      installationId: "1001",
      repoExternalId: "42",
      prNumber: 7,
    });
    expect(classifyWebhook("pull_request_review", { action: "submitted" }).ingest).toBe(true);
    for (const action of ["deleted", "suspend", "unsuspend"]) {
      expect(classifyWebhook("installation", { action }).ingest).toBe(true);
    }
    for (const action of ["added", "removed"]) {
      expect(classifyWebhook("installation_repositories", { action }).ingest).toBe(true);
    }
  });

  it("skips synchronize, unlisted actions, unsupported events and non-objects", () => {
    expect(classifyWebhook("pull_request", { action: "synchronize" })).toEqual({ ingest: false });
    expect(classifyWebhook("installation", { action: "created" })).toEqual({ ingest: false });
    expect(classifyWebhook("installation_repositories", {})).toEqual({ ingest: false });
    expect(classifyWebhook("push", { ref: "refs/heads/main" })).toEqual({ ingest: false });
    expect(classifyWebhook("pull_request", null)).toEqual({ ingest: false });
    expect(classifyWebhook("pull_request", [1])).toEqual({ ingest: false });
  });

  it("ignores ids that are not safe integers", () => {
    const result = classifyWebhook("pull_request", {
      action: "opened",
      installation: { id: "1001" },
      repository: { id: 1e300 },
      pull_request: { number: "7" },
    });
    expect(result).toEqual({ ingest: true, event: "pull_request", action: "opened" });
  });
});

describe("leaseHeld", () => {
  it("is held only for a processing row inside the 5 minute window", () => {
    const now = 1_000_000;
    expect(leaseHeld({ status: "processing", processingStartedAt: now - 1000 }, now)).toBe(true);
    expect(
      leaseHeld({ status: "processing", processingStartedAt: now - PROCESSING_LEASE_MS }, now),
    ).toBe(false);
    expect(leaseHeld({ status: "processing" }, now)).toBe(false);
    expect(leaseHeld({ status: "pending", processingStartedAt: now }, now)).toBe(false);
  });
});

describe("eventResultFromError", () => {
  const NOW = 1_700_000_000_000;

  it("treats a missing resource or revoked access as terminal", () => {
    const result = eventResultFromError(new GitHubApiError(404, "/x", null, null, null), 1, NOW);
    expect(result.kind).toBe("terminal");
  });

  it("retries a server error on the 30s, 2m, 10m, 30m, 2h backoff, and stops after the last", () => {
    const delays = [1, 2, 3, 4, 5].map((attempts) => {
      const result = eventResultFromError(
        new GitHubApiError(502, "/x", null, null, null),
        attempts,
        NOW,
      );
      expect(result.kind).toBe("failed");
      return result.kind === "failed" && result.retryAtMs !== null ? result.retryAtMs - NOW : null;
    });
    expect(delays).toEqual([30_000, 120_000, 600_000, 1_800_000, 7_200_000]);
    const last = eventResultFromError(new GitHubApiError(502, "/x", null, null, null), 6, NOW);
    expect(last).toMatchObject({ kind: "failed", retryAtMs: null });
  });

  it("retries an unknown error like a transient one", () => {
    expect(eventResultFromError(new Error("network"), 1, NOW)).toMatchObject({
      kind: "failed",
      retryAtMs: NOW + 30_000,
    });
  });

  it("adds bounded 5-30s jitter to rate-limit retries and marks them rateLimited", () => {
    const reset = NOW + 120_000;
    const limited = new GitHubApiError(403, "/x", "0", reset, null, null);
    const classified = classifyGitHubError(limited, NOW);
    expect(classified.kind).toBe("rate_limited");
    const base = classified.kind === "rate_limited" ? classified.retryAtMs : 0;
    expect(eventResultFromError(limited, 1, NOW, () => 0)).toEqual({
      kind: "failed",
      error: "GitHub rate limit",
      retryAtMs: base + 5_000,
      rateLimited: true,
    });
    expect(eventResultFromError(limited, 1, NOW, () => 0.5)).toEqual({
      kind: "failed",
      error: "GitHub rate limit",
      retryAtMs: base + 17_500,
      rateLimited: true,
    });
    expect(eventResultFromError(limited, 1, NOW, () => 1)).toEqual({
      kind: "failed",
      error: "GitHub rate limit",
      retryAtMs: base + 30_000,
      rateLimited: true,
    });
  });
});

// ---- getSetupStatus ------------------------------------------------------------------------------

describe("github:getSetupStatus", () => {
  it("shows an unconfigured deployment to a member, with no secret anywhere", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const status = await t
      .withIdentity(s.alice.identity)
      .query(api.github.getSetupStatus, { workspaceId: s.workspaceId });
    expect(status).toEqual({
      configured: false,
      source: null,
      appSlug: null,
      appHtmlUrl: null,
      problem: null,
      manifestSetupAllowed: false,
      instanceMode: "self-hosted",
      installations: [],
      installation: null,
    });
  });

  it("reports the env App, and a partial env as a problem, never as configured", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const alice = t.withIdentity(s.alice.identity);

    vi.stubEnv("GITHUB_APP_ID", "12345");
    expect(
      await alice.query(api.github.getSetupStatus, { workspaceId: s.workspaceId }),
    ).toMatchObject({
      configured: false,
      problem: "PARTIAL_ENV_CONFIG",
    });

    await configureEnv();
    const full = await alice.query(api.github.getSetupStatus, { workspaceId: s.workspaceId });
    expect(full).toMatchObject({
      configured: true,
      source: "env",
      appSlug: "rumik-test",
      appHtmlUrl: "https://github.com/apps/rumik-test",
      problem: null,
    });
    expect(JSON.stringify(full)).not.toContain(WEBHOOK_SECRET);
    expect(GITHUB_APP_ENV_KEYS).toHaveLength(6);
  });

  it("allows the manifest setup only to an owner of an unconfigured deployment that enabled it", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    vi.stubEnv("GITHUB_APP_MANIFEST_SETUP_ENABLED", "true");
    expect(
      (
        await t
          .withIdentity(s.olivia.identity)
          .query(api.github.getSetupStatus, { workspaceId: s.workspaceId })
      ).manifestSetupAllowed,
    ).toBe(true);
    expect(
      (
        await t
          .withIdentity(s.alice.identity)
          .query(api.github.getSetupStatus, { workspaceId: s.workspaceId })
      ).manifestSetupAllowed,
    ).toBe(false);
    await configureEnv();
    expect(
      (
        await t
          .withIdentity(s.olivia.identity)
          .query(api.github.getSetupStatus, { workspaceId: s.workspaceId })
      ).manifestSetupAllowed,
    ).toBe(false);
  });

  it("returns this workspace's installation, not a removed one or another workspace's", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const row = (workspaceId: string, installationId: string, status: string) => ({
      id: crypto.randomUUID(),
      workspaceId,
      provider: "github" as const,
      installationId,
      accountLogin: `acct-${installationId}`,
      accountType: "Organization" as const,
      status: status as "active",
      installedByMemberId: crypto.randomUUID(),
      createdAt: 1,
      updatedAt: 1,
    });
    await t.run(async (ctx) => {
      await ctx.db.insert("githubInstallations", row(s.workspaceId, "1", "removed"));
      await ctx.db.insert("githubInstallations", row("other-workspace", "2", "active"));
      await ctx.db.insert("githubInstallations", row(s.workspaceId, "3", "active"));
    });
    const status = await t
      .withIdentity(s.alice.identity)
      .query(api.github.getSetupStatus, { workspaceId: s.workspaceId });
    expect(status.installation).toEqual({
      installationId: "3",
      accountLogin: "acct-3",
      accountType: "Organization",
      status: "active",
      statusMessage: null,
    });
  });
});
