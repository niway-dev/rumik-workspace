import { afterEach, describe, expect, it, vi } from "vitest";
import { internal } from "../convex/_generated/api";
import { OPS_ROUTES, timingSafeEqualText } from "../convex/lib/opsRoutes";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

afterEach(() => vi.unstubAllEnvs());

const SECRET = "ops-secret-".padEnd(40, "x");

function call(
  t: TestConvex,
  name: string,
  body: unknown,
  headers: Record<string, string> = { authorization: `Bearer ${SECRET}` },
) {
  return t.fetch(`/ops/v1/${name}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const enable = () => vi.stubEnv("OPS_API_SECRET", SECRET);

describe("ops API: switched off and authentication", () => {
  it("answers 404 on every route while OPS_API_SECRET is unset, empty or under 32 characters", async () => {
    const t = newTest();
    for (const value of [undefined, "", "   ", "x".repeat(31)]) {
      if (value === undefined) vi.stubEnv("OPS_API_SECRET", undefined as unknown as string);
      else vi.stubEnv("OPS_API_SECRET", value);
      for (const route of OPS_ROUTES) {
        const response = await call(
          t,
          route.name,
          {},
          { authorization: `Bearer ${"x".repeat(31)}` },
        );
        expect(response.status, `${route.name} with ${JSON.stringify(value)}`).toBe(404);
      }
    }
  });

  it("answers 401 with WWW-Authenticate for a missing, malformed, wrong or foreign bearer", async () => {
    enable();
    const t = newTest();
    const bad: Record<string, string>[] = [
      {},
      { authorization: "Basic abc" },
      { authorization: "Bearer" },
      { authorization: `Bearer ${SECRET}x` },
      { authorization: `Bearer ${SECRET.slice(0, -1)}` },
      { authorization: `Bearer rmk_${"A".repeat(43)}` },
      { authorization: "Bearer eyJhbGciOiJSUzI1NiJ9.e30.sig" },
    ];
    for (const route of OPS_ROUTES) {
      for (const headers of bad) {
        const response = await call(t, route.name, {}, headers);
        expect(response.status).toBe(401);
        expect(response.headers.get("www-authenticate")).toBe("Bearer");
        expect(await response.text()).not.toContain(SECRET);
      }
    }
  });

  it("sets no CORS headers and ignores an Origin, even when authorised", async () => {
    enable();
    const t = newTest();
    const ok = await call(
      t,
      "allowlist.status",
      {},
      {
        authorization: `Bearer ${SECRET}`,
        origin: "https://app.example.com",
      },
    );
    expect(ok.status).toBe(200);
    for (const response of [
      ok,
      await call(t, "allowlist.status", {}, { origin: "https://app.example.com" }),
    ]) {
      expect(response.headers.get("access-control-allow-origin")).toBeNull();
      expect(response.headers.get("access-control-allow-credentials")).toBeNull();
    }
    expect(ok.headers.get("cache-control")).toBe("no-store");
  });

  it("registers only POST routes", async () => {
    enable();
    const t = newTest();
    const response = await t.fetch("/ops/v1/allowlist.status", {
      method: "GET",
      headers: { authorization: `Bearer ${SECRET}` },
    });
    expect([404, 405]).toContain(response.status);
  });

  it("timingSafeEqualText compares by value for any length", async () => {
    expect(await timingSafeEqualText("abc", "abc")).toBe(true);
    expect(await timingSafeEqualText("abc", "abd")).toBe(false);
    expect(await timingSafeEqualText("abc", "abcd")).toBe(false);
    expect(await timingSafeEqualText("", "x")).toBe(false);
  });
});

describe("ops API: request validation", () => {
  it("rejects bad JSON, a non-object body, unknown fields and bad types with 400", async () => {
    enable();
    const t = newTest();
    const cases: [string, unknown][] = [
      ["allowlist.approve", "{not json"],
      ["allowlist.approve", "[1]"],
      ["allowlist.approve", { emails: ["a@b.io"], extra: 1 }],
      ["allowlist.approve", { emails: "a@b.io" }],
      ["allowlist.approve", { emails: [1] }],
      ["allowlist.approve", {}],
      ["allowlist.approve", { emails: [] }],
      ["allowlist.approve", { emails: Array.from({ length: 101 }, (_, i) => `u${i}@b.io`) }],
      ["allowlist.revoke", {}],
      ["allowlist.status", { status: "pending" }],
      ["allowlist.status", { limit: "5" }],
      ["quotas.override", { workspaceSlug: "x", plan: "gold" }],
      ["quotas.override", { workspaceSlug: "x", maxIssues: "7" }],
      ["quotas.override", { workspaceSlug: "x", allowAgentKeys: "yes" }],
      ["quotas.override", { workspaceSlug: "x", bogus: true }],
    ];
    for (const [name, body] of cases) {
      const response = await call(t, name, body);
      expect(response.status, `${name} ${JSON.stringify(body).slice(0, 40)}`).toBe(400);
    }
  });

  it("rejects a body over 64 KiB with 413", async () => {
    enable();
    const t = newTest();
    const response = await call(t, "allowlist.approve", {
      emails: ["a@b.io"],
      note: "x".repeat(70_000),
    });
    expect(response.status).toBe(413);
  });
});

describe("ops API: allowlist routes", () => {
  it("approves, reports status, revokes and re-approves idempotently", async () => {
    enable();
    const t = newTest();
    const first = await call(t, "allowlist.approve", {
      emails: ["Ana@Example.com", "ana@example.com ", "ben@example.com"],
      batchLabel: "wave-1",
    });
    expect(first.status).toBe(200);
    const created = (await first.json()) as {
      data: { results: { emailNormalized: string; state: string }[] };
    };
    expect(created.data.results.map((row) => [row.emailNormalized, row.state])).toEqual([
      ["ana@example.com", "created"],
      ["ben@example.com", "created"],
    ]);

    const again = await call(t, "allowlist.approve", { emails: ["ana@example.com"] });
    const repeated = (await again.json()) as { data: { results: { state: string }[] } };
    expect(repeated.data.results[0]!.state).toBe("already_approved");

    const status = await call(t, "allowlist.status", {
      emails: ["ana@example.com", "zed@example.com"],
    });
    expect(status.status).toBe(200);
    const asked = (await status.json()) as {
      data: { entries: { emailNormalized: string; status: string }[] };
    };
    expect(asked.data.entries.map((e) => [e.emailNormalized, e.status])).toEqual([
      ["ana@example.com", "approved"],
    ]);

    const revoked = await call(t, "allowlist.revoke", { email: "ana@example.com" });
    expect(await revoked.json()).toMatchObject({
      data: { emailNormalized: "ana@example.com", status: "revoked", alreadyRedeemed: false },
    });
    const twice = await call(t, "allowlist.revoke", { email: "ana@example.com" });
    expect(twice.status).toBe(200);
    const unknown = await call(t, "allowlist.revoke", { email: "nobody@example.com" });
    expect(await unknown.json()).toMatchObject({ data: { status: "not_found" } });

    const listed = await call(t, "allowlist.status", { status: "revoked" });
    const body = (await listed.json()) as { data: { entries: { emailNormalized: string }[] } };
    expect(body.data.entries.map((entry) => entry.emailNormalized)).toEqual(["ana@example.com"]);
  });

  it("returns counts only for a redeemed email: no issue, doc or member names", async () => {
    enable();
    const t = newTest();
    const seeded = await seedWorkspace(t);
    await t.run(async (ctx) => {
      await ctx.db.insert("signupAllowlist", {
        emailNormalized: "olivia@example.com",
        status: "approved",
        approvedAt: 1,
        redeemedAt: 2,
        updatedAt: 2,
      });
    });
    const response = await call(t, "allowlist.status", { emails: ["olivia@example.com"] });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(text).toContain(seeded.slug);
    const body = JSON.parse(text) as { data: { entries: { workspaces: object[] }[] } };
    expect(Object.keys(body.data.entries[0]!.workspaces[0]!).sort()).toEqual(
      [
        "activeMembers",
        "docsAllocated",
        "issuesAllocated",
        "limits",
        "memberStatus",
        "role",
        "slug",
        "workspaceId",
      ].sort(),
    );
    for (const forbidden of ["Rumik Studio", "Team A", "Alice", "title", "body"]) {
      expect(text).not.toContain(forbidden);
    }
  });
});

describe("ops API: quotas.override", () => {
  it("sets caps and a plan by slug, clears with null, and is idempotent", async () => {
    enable();
    vi.stubEnv("TRIAL_SANDBOX_MODE", "true");
    const t = newTest();
    const { slug, workspaceId } = await seedWorkspace(t);

    const body = {
      workspaceSlug: slug,
      maxIssues: 500,
      maxDocs: 80,
      allowAgentKeys: true,
      note: "design partner",
      plan: "pro",
    };
    const first = await call(t, "quotas.override", body);
    expect(first.status).toBe(200);
    const view = (await first.json()) as { data: Record<string, any> };
    expect(view.data.workspaceId).toBe(workspaceId);
    expect(view.data.slug).toBe(slug);
    expect(view.data.overrides).toEqual({
      maxMembers: null,
      maxIssues: 500,
      maxDocs: 80,
      allowAgentKeys: true,
      note: "design partner",
      plan: "pro",
    });
    expect(view.data.effectiveLimits).toMatchObject({
      maxIssuesPerWorkspace: 500,
      maxDocsPerWorkspace: 80,
      allowAgentKeys: true,
    });

    const second = await call(t, "quotas.override", body);
    expect(((await second.json()) as { data: unknown }).data).toEqual(view.data);
    const rows = await t.run((ctx) => ctx.db.query("workspaceQuotas").collect());
    expect(rows).toHaveLength(1);

    const cleared = await call(t, "quotas.override", {
      workspaceId,
      maxIssues: null,
      maxDocs: null,
      allowAgentKeys: null,
      note: null,
    });
    const after = (await cleared.json()) as { data: { overrides: Record<string, unknown> } };
    expect(after.data.overrides).toMatchObject({
      maxIssues: null,
      maxDocs: null,
      allowAgentKeys: null,
      note: null,
      plan: "pro",
    });
  });

  it("keeps the degradation tier when it sets caps and a plan", async () => {
    enable();
    const t = newTest();
    const { workspaceId } = await seedWorkspace(t);
    await t.mutation(internal.workspaceQuotas.setWorkspaceQuota, {
      workspaceId,
      tier: "soft_cap",
    });
    await call(t, "quotas.override", { workspaceId, maxMembers: 12, plan: "enterprise" });
    const rows = await t.run((ctx) => ctx.db.query("workspaceQuotas").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tier: "soft_cap", maxMembers: 12, plan: "enterprise" });
  });

  it("refuses a note without a cap instead of answering 200 with it dropped, and keeps the plan unapplied", async () => {
    enable();
    const t = newTest();
    const { slug, workspaceId } = await seedWorkspace(t);
    const refused = await call(t, "quotas.override", {
      workspaceSlug: slug,
      note: "design partner",
      plan: "pro",
    });
    expect(refused.status).toBe(400);
    expect(await t.run((ctx) => ctx.db.query("workspaceQuotas").collect())).toEqual([]);
    const kept = await call(t, "quotas.override", { workspaceId, maxMembers: 9, note: "ok" });
    expect(kept.status).toBe(200);
    expect(await kept.json()).toMatchObject({
      data: { overrides: { note: "ok", maxMembers: 9 } },
    });
  });

  it("answers 404 for an unknown workspace and 400 for no target, an empty change or a bad cap", async () => {
    enable();
    const t = newTest();
    await seedWorkspace(t);
    expect(
      (await call(t, "quotas.override", { workspaceSlug: "nope", maxMembers: 3 })).status,
    ).toBe(404);
    expect((await call(t, "quotas.override", { maxMembers: 3 })).status).toBe(400);
    expect((await call(t, "quotas.override", { workspaceSlug: "rumik" })).status).toBe(400);
    expect(
      (await call(t, "quotas.override", { workspaceSlug: "rumik", maxMembers: 0 })).status,
    ).toBe(400);
    expect(
      (await call(t, "quotas.override", { workspaceSlug: "rumik", maxMembers: 1.5 })).status,
    ).toBe(400);
  });
});
