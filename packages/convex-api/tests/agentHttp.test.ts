import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { claimLease } from "../convex/model/leases";
import { loadIssue } from "../convex/model/issues";
import { agentKeyPrefix, hashToken, newAgentKey } from "../convex/lib/tokens";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Json = Record<string, any>;

/** `POST /agent/v1/<name>` through the router, the way a CLI would call it. */
async function call(
  t: TestConvex,
  name: string,
  key: string | null,
  body?: unknown,
  headers: Record<string, string> = {},
) {
  const response = await t.fetch(`/agent/v1/${name}`, {
    method: "POST",
    headers: { ...(key === null ? {} : { authorization: `Bearer ${key}` }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { response, status: response.status, json: (text === "" ? {} : JSON.parse(text)) as Json };
}

/** Olivia (owner, leads A), Alice (member of A) with an agent, one issue in A. */
async function setup(opts: { scopes?: ("read" | "drafts:write" | "publish" | "lease")[] } = {}) {
  const t = newTest();
  const s = await seedWorkspace(t);
  const olivia = t.withIdentity(s.olivia.identity);
  const issueId = newLogicalId();
  await olivia.mutation(api.issues.createIssue, {
    workspaceId: s.workspaceId,
    operationId: newLogicalId(),
    issueId,
    teamId: s.teamA,
    title: "Leased work",
  });
  const issue = await t.run(async (ctx) => {
    const row = await ctx.db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", issueId))
      .first();
    return { key: `RMK-${row!.number}` };
  });
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.alice.memberId,
    name: "Alice builder",
    ...(opts.scopes === undefined ? {} : { scopes: opts.scopes }),
  });
  return { t, s, issueId, issueKey: issue.key, agent };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** A second key of the same agent. */
async function addKey(x: Setup) {
  const key = newAgentKey();
  const keyId = newLogicalId();
  await x.t.run(async (ctx) => {
    await ctx.db.insert("agentKeys", {
      id: keyId,
      workspaceId: x.s.workspaceId,
      agentId: x.agent.agentId,
      keyHash: await hashToken(key),
      keyPrefix: agentKeyPrefix(key),
      scopes: ["read", "lease"],
      personalScope: false,
      createdAt: Date.now(),
    });
  });
  return key;
}

/** Claims the issue's lease for the agent with the raw `token`; returns nothing else the test needs. */
async function claimFor(x: Setup, token: string) {
  const tokenHash = await hashToken(token);
  await runAsAgent(x.t, x.agent.keyHash, async (ctx) =>
    claimLease(ctx, ctx.access, {
      issue: await loadIssue(ctx, ctx.access, x.issueId),
      operationId: newLogicalId(),
      tokenHash,
    }),
  );
}

const TOKEN = "lease-token-".padEnd(43, "x");

describe("POST /agent/v1/agent.whoami", () => {
  it("returns the agent, delegator, workspace, scopes, teams and key expiry, never the key", async () => {
    const x = await setup();
    const expiresAt = Date.now() + 30 * 24 * 3600 * 1000;
    await x.t.run(async (ctx) => {
      const row = await ctx.db
        .query("agentKeys")
        .withIndex("by_key_hash", (q) => q.eq("keyHash", x.agent.keyHash))
        .first();
      await ctx.db.patch(row!._id, { expiresAt });
    });
    const { status, json, response } = await call(x.t, "agent.whoami", x.agent.key);
    expect(status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(json.data).toMatchObject({
      agent: { id: x.agent.agentId, name: "Alice builder" },
      delegator: { id: x.s.alice.memberId, displayName: "Alice" },
      workspace: { id: x.s.workspaceId, name: "Rumik Studio", slug: "rumik", issuePrefix: "RMK" },
      scopes: ["read", "drafts:write", "lease"],
      personalScope: false,
      keyExpiresAt: expiresAt,
    });
    expect(json.data.teams).toEqual([{ id: x.s.teamA, key: "TMA", name: "Team A" }]);
    const text = JSON.stringify(json);
    expect(text).not.toContain(x.agent.key);
    expect(text).not.toContain(x.agent.keyHash);
    expect(text).not.toContain("keyHash");
  });

  it("omits keyExpiresAt for a key that never expires", async () => {
    const x = await setup();
    const { json } = await call(x.t, "agent.whoami", x.agent.key);
    expect(json.data).not.toHaveProperty("keyExpiresAt");
  });
});

describe("AC8 over HTTP", () => {
  it("refuses a request with no key, with 401 and WWW-Authenticate", async () => {
    const x = await setup();
    const { status, response, json } = await call(x.t, "agent.whoami", null);
    expect(status).toBe(401);
    expect(response.headers.get("www-authenticate")).toBe("Bearer");
    expect(json.error.code).toBe("UNAUTHENTICATED");
  });

  it("refuses an Origin header, a key in the query, a big body and a non-object body", async () => {
    const x = await setup();
    const origin = await call(x.t, "agent.whoami", x.agent.key, undefined, {
      origin: "https://evil.io",
    });
    expect(origin.status).toBe(403);
    expect(origin.response.headers.get("access-control-allow-origin")).toBeNull();
    const inUrl = await x.t.fetch(`/agent/v1/agent.whoami?key=${x.agent.key}`, {
      method: "POST",
      headers: { authorization: `Bearer ${x.agent.key}` },
    });
    expect(inUrl.status).toBe(400);
    const big = await call(x.t, "agent.whoami", x.agent.key, { pad: "x".repeat(70 * 1024) });
    expect(big.status).toBe(413);
    const array = await x.t.fetch("/agent/v1/agent.whoami", {
      method: "POST",
      headers: { authorization: `Bearer ${x.agent.key}` },
      body: "[1]",
    });
    expect(array.status).toBe(400);
  });

  it("refuses a well-formed key nobody holds with 401 and no hint", async () => {
    const x = await setup();
    const { status, json } = await call(x.t, "agent.whoami", newAgentKey());
    expect(status).toBe(401);
    expect(json.error.code).toBe("UNAUTHENTICATED");
  });

  it("maps a failed argument validation to 400 VALIDATION that names the argument and why", async () => {
    const x = await setup();
    const extra = await call(x.t, "leases.release", x.agent.key, {
      key: x.issueKey,
      operationId: newLogicalId(),
      leaseToken: TOKEN,
      unexpected: true,
    });
    expect(extra.status).toBe(400);
    expect(extra.json.error).toEqual({
      code: "VALIDATION",
      message: 'Unknown argument "unexpected".',
      data: { reason: "unknown_field", field: "unexpected" },
    });
    const wrongType = await call(x.t, "leases.release", x.agent.key, {
      key: 12,
      operationId: newLogicalId(),
      leaseToken: TOKEN,
    });
    expect(wrongType.status).toBe(400);
    expect(wrongType.json.error.code).toBe("VALIDATION");
    expect(wrongType.json.error.data.reason).toBe("wrong_type");
    expect(wrongType.json.error.message).toContain("string");
    const missing = await call(x.t, "leases.release", x.agent.key, { key: x.issueKey });
    expect(missing.status).toBe(400);
    expect(missing.json.error).toMatchObject({
      message: 'Missing required argument "operationId".',
      data: { reason: "missing_field", field: "operationId" },
    });
  });

  it("never leaks the value, the key hash, the source or the lease token hash in a validation error", async () => {
    const x = await setup();
    const secretValue = "super-secret-value-123";
    // A route with no lease argument: the action's `leaseTokenHash` is an unknown argument there.
    const lease = await call(x.t, "issues.get", x.agent.key, {
      key: x.issueKey,
      leaseToken: TOKEN,
    });
    expect(lease.status).toBe(400);
    expect(lease.json.error.data).toEqual({ reason: "unknown_field", field: "leaseToken" });
    const wrong = await call(x.t, "issues.get", x.agent.key, { key: { nested: secretValue } });
    expect(wrong.status).toBe(400);
    for (const text of [JSON.stringify(lease.json), JSON.stringify(wrong.json)]) {
      expect(text).not.toContain(secretValue);
      expect(text).not.toContain(x.agent.keyHash);
      expect(text).not.toContain(await hashToken(TOKEN));
      expect(text).not.toContain("leaseTokenHash");
      expect(text).not.toContain("keyHash");
      expect(text).not.toContain("Validator");
    }
  });

  it("maps application errors: 404 unknown issue, 400 bad operationId, 409 no lease held", async () => {
    const x = await setup();
    const body = { operationId: newLogicalId(), leaseToken: TOKEN };
    const unknown = await call(x.t, "leases.release", x.agent.key, { ...body, key: "RMK-999" });
    expect(unknown.status).toBe(404);
    expect(unknown.json.error.code).toBe("NOT_FOUND");
    const badId = await call(x.t, "leases.release", x.agent.key, {
      key: x.issueKey,
      operationId: "nope",
      leaseToken: TOKEN,
    });
    expect(badId.status).toBe(400);
    expect(badId.json.error.data).toEqual({ field: "operationId" });
    const none = await call(x.t, "leases.release", x.agent.key, { ...body, key: x.issueKey });
    expect(none.status).toBe(409);
    expect(none.json.error).toMatchObject({ code: "CONFLICT", data: { reason: "not_held" } });
  });

  it("answers an unexpected failure with a fixed 500 and no detail", async () => {
    const x = await setup();
    const operationId = newLogicalId();
    const spy = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("db password is hunter2");
    });
    const result = await call(x.t, "leases.release", x.agent.key, {
      key: x.issueKey,
      operationId,
      leaseToken: TOKEN,
    });
    spy.mockRestore();
    expect(result.status).toBe(500);
    expect(result.json).toEqual({ error: { code: "INTERNAL", message: "Something went wrong." } });
  });
});

describe("AC3 over HTTP: a dead key is 401", () => {
  it.each([
    ["revoked", { revokedAt: 1 }],
    ["expired", { expiresAt: 1 }],
    ["archived agent", { status: "archived" as const }],
  ])("a %s key", async (_name, opts) => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.alice.memberId,
      ...opts,
    });
    for (const route of ["agent.whoami", "leases.release"]) {
      const { status, response, json } = await call(t, route, agent.key, {});
      expect(status, route).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe("Bearer");
      expect(json.error.code).toBe("UNAUTHENTICATED");
    }
  });
});

describe("AC11: the write bucket", () => {
  const release = (x: Setup, key: string) =>
    call(x.t, "leases.release", key, {
      key: x.issueKey,
      operationId: newLogicalId(),
      leaseToken: TOKEN,
    });

  it("allows 60 writes, refuses the 61st with Retry-After, and keeps buckets per key", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const x = await setup();
    const other = await addKey(x);
    for (let i = 0; i < 60; i += 1) {
      const { status } = await release(x, x.agent.key);
      // The model refuses each (no lease held: 409), and that still takes a token.
      expect(status, `write ${i + 1}`).toBe(409);
    }
    const limited = await release(x, x.agent.key);
    expect(limited.status).toBe(429);
    expect(Number(limited.response.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    expect(limited.json.error.code).toBe("RATE_LIMITED");

    expect((await release(x, other)).status).toBe(409);

    vi.setSystemTime(Date.now() + 2_000);
    expect((await release(x, x.agent.key)).status).toBe(409);
  });

  it("limits nothing on reads, writes no bucket row and touches lastUsedAt once a minute", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const x = await setup();
    const lastUsedAt = () =>
      x.t.run(async (ctx) => {
        const row = await ctx.db
          .query("agentKeys")
          .withIndex("by_key_hash", (q) => q.eq("keyHash", x.agent.keyHash))
          .first();
        return row!.lastUsedAt;
      });
    for (let i = 0; i < 70; i += 1) {
      expect((await call(x.t, "agent.whoami", x.agent.key)).status).toBe(200);
    }
    const first = await lastUsedAt();
    expect(first).toBeDefined();
    const buckets = (await x.t.run((ctx) => ctx.db.query("rateLimits").collect())).filter(
      (b) => b.name === "agentKeyWrites",
    );
    expect(buckets).toEqual([]);

    vi.setSystemTime(Date.now() + 30_000);
    await call(x.t, "agent.whoami", x.agent.key);
    expect(await lastUsedAt()).toBe(first);
    vi.setSystemTime(Date.now() + 31_000);
    await call(x.t, "agent.whoami", x.agent.key);
    expect(await lastUsedAt()).toBeGreaterThan(first!);
  });
});

describe("AC13: replay over HTTP", () => {
  const leaseOps = (x: Setup, operationId: string) =>
    x.t.run((ctx) =>
      ctx.db
        .query("operations")
        .withIndex("by_operation_id", (q) => q.eq("operationId", operationId))
        .collect(),
    );

  it("answers a repeated leases.release with the same 200 body and one operation", async () => {
    const x = await setup();
    await claimFor(x, TOKEN);
    const operationId = newLogicalId();
    const body = { key: x.issueKey, operationId, leaseToken: TOKEN };
    const first = await call(x.t, "leases.release", x.agent.key, body);
    expect(first.status).toBe(200);
    expect(first.json.data.lease).toMatchObject({ issueId: x.issueId, holder: null });
    const second = await call(x.t, "leases.release", x.agent.key, body);
    expect(second.status).toBe(200);
    expect(second.json).toEqual(first.json);
    expect(await leaseOps(x, operationId)).toHaveLength(1);
    expect(JSON.stringify(first.json)).not.toContain("tokenHash");
  });

  it("answers a repeated leases.renew the same way", async () => {
    const x = await setup();
    await claimFor(x, TOKEN);
    const body = {
      key: x.issueKey,
      operationId: newLogicalId(),
      leaseToken: TOKEN,
      ttlMinutes: 30,
    };
    const first = await call(x.t, "leases.renew", x.agent.key, body);
    expect(first.status).toBe(200);
    expect(first.json.data.lease.holder.agentId).toBe(x.agent.agentId);
    const second = await call(x.t, "leases.renew", x.agent.key, body);
    expect(second.status).toBe(200);
    expect(second.json).toEqual(first.json);
    expect(await leaseOps(x, body.operationId)).toHaveLength(1);
  });

  it("refuses an operationId reused on another operation with 409", async () => {
    const x = await setup();
    await claimFor(x, TOKEN);
    const operationId = newLogicalId();
    const released = await call(x.t, "leases.release", x.agent.key, {
      key: x.issueKey,
      operationId,
      leaseToken: TOKEN,
    });
    expect(released.status).toBe(200);
    const renewed = await call(x.t, "leases.renew", x.agent.key, {
      key: x.issueKey,
      operationId,
      leaseToken: TOKEN,
    });
    expect(renewed.status).toBe(409);
    expect(renewed.json.error.code).toBe("CONFLICT");
  });

  it("never lets the raw lease token reach a stored row", async () => {
    const x = await setup();
    await claimFor(x, TOKEN);
    await call(x.t, "leases.renew", x.agent.key, {
      key: x.issueKey,
      operationId: newLogicalId(),
      leaseToken: TOKEN,
    });
    const dump = await x.t.run(async (ctx) =>
      JSON.stringify({
        leases: await ctx.db.query("issueLeases").collect(),
        ops: await ctx.db.query("operations").collect(),
      }),
    );
    expect(dump).not.toContain(TOKEN);
    expect(dump).toContain(await hashToken(TOKEN));
  });
});
