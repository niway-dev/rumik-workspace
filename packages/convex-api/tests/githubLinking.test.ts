import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newLogicalId } from "@rumik/domain/scope";
import { api, internal } from "../convex/_generated/api";
import { bytesToBase64 } from "../convex/lib/githubCrypto";
import { MAX_ACTIVE_LINKS_PER_ISSUE } from "../convex/lib/githubPullRequests";
import { PROCESSING_LEASE_MS } from "../convex/lib/githubWebhook";
import schema from "../convex/schema";
import { modules, newTest, seedWorkspace, type TestConvex } from "./helpers";

// Layer 9b.3: pull requests re-read from GitHub, linked to issues, and fed to the rule engine
// (AC8 to AC14). GitHub is a stubbed `fetch` over a small mutable world.

const SITE = "https://app.example.com";
const REPO_ID = 42;
const REPO_NAME = "acme/app";
const INSTALLATION = "1001";

type FakeReview = {
  id: number;
  user: { id: number; login: string; type?: string } | null;
  state: string;
  submitted_at: string;
};
type FakePr = {
  id: number;
  number: number;
  html_url: string;
  title: string;
  body: string | null;
  state: "open" | "closed";
  draft: boolean;
  merged: boolean;
  merged_at: string | null;
  updated_at: string;
  user: { id: number; login: string } | null;
  head: { ref: string; repo: { id: number } | null };
  base: { ref: string; repo: { id: number; full_name: string } };
  requested_reviewers: unknown[];
  requested_teams: unknown[];
};

type World = {
  prs: Map<number, FakePr>;
  reviews: Map<number, FakeReview[]>;
  /** A status to answer with for one path, instead of the world. */
  failing: Map<string, { status: number; headers?: Record<string, string> }>;
  installation: { status: number; suspendedAt: string | null };
  deliveries: { id: number; guid: string; status_code: number; delivered_at: string }[];
  deliveriesRaw?: string;
  redelivered: number[];
  redeliveredIds: string[];
  rateLimitedTokens: Set<string>;
  remainingByToken: Map<string, string>;
};

let pem: string;
let world: World;
const requests: string[] = [];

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

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

let mintedTokens = 0;

function stubGitHub() {
  requests.length = 0;
  mintedTokens = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === "string" ? input : input.toString());
      const method = init?.method ?? "GET";
      requests.push(`${method} ${url.pathname}`);
      const auth = new Headers(init?.headers).get("authorization") ?? "";
      const failure = world.failing.get(url.pathname);
      if (failure !== undefined) return json({ message: "no" }, failure.status, failure.headers);
      if (world.rateLimitedTokens.has(auth) && url.pathname.startsWith("/repositories/")) {
        return json({ message: "You have exceeded a secondary rate limit" }, 403);
      }
      const mint = /^\/app\/installations\/(\d+)\/access_tokens$/.exec(url.pathname);
      if (method === "POST" && mint !== null) {
        const id = mint[1]!;
        return json({
          token:
            id === INSTALLATION
              ? `ghs_token_${++mintedTokens}`
              : `ghs_token_${id}_${++mintedTokens}`,
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
        });
      }
      if (url.pathname === `/app/installations/${INSTALLATION}`) {
        return world.installation.status === 200
          ? json({ id: Number(INSTALLATION), suspended_at: world.installation.suspendedAt })
          : json({}, world.installation.status);
      }
      if (url.pathname === "/installation/repositories") {
        return json({
          repositories: [
            { id: REPO_ID, full_name: REPO_NAME, default_branch: "main", private: true },
          ],
        });
      }
      if (url.pathname === "/app/hook/deliveries") {
        if (world.deliveriesRaw !== undefined) {
          return new Response(world.deliveriesRaw, {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return json(world.deliveries);
      }
      const redeliver = /^\/app\/hook\/deliveries\/(\d+)\/attempts$/.exec(url.pathname);
      if (method === "POST" && redeliver !== null) {
        world.redelivered.push(Number(redeliver[1]));
        world.redeliveredIds.push(redeliver[1]!);
        return json({}, 202);
      }
      const review = new RegExp(`^/repositories/${REPO_ID}/pulls/(\\d+)/reviews$`).exec(
        url.pathname,
      );
      if (review !== null) return json(world.reviews.get(Number(review[1])) ?? []);
      const pull = new RegExp(`^/repositories/${REPO_ID}/pulls/(\\d+)$`).exec(url.pathname);
      if (pull !== null) {
        const found = world.prs.get(Number(pull[1]));
        if (found === undefined) return json({}, 404);
        const remaining = world.remainingByToken.get(auth);
        return json(
          found,
          200,
          remaining === undefined ? {} : { "x-ratelimit-remaining": remaining },
        );
      }
      return json({}, 404);
    }),
  );
}

function configureEnv() {
  vi.stubEnv("SITE_URL", SITE);
  vi.stubEnv("CONVEX_SITE_URL", "https://x.convex.site");
  vi.stubEnv("BETTER_AUTH_SECRET", "test-auth-secret-0123456789abcdef");
  vi.stubEnv("GITHUB_APP_ID", "12345");
  vi.stubEnv("GITHUB_APP_SLUG", "rumik-test");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", pem.replace(/\n/g, "\\n"));
  vi.stubEnv("GITHUB_APP_WEBHOOK_SECRET", "whsec");
  vi.stubEnv("GITHUB_APP_CLIENT_ID", "Iv1.test");
  vi.stubEnv("GITHUB_APP_CLIENT_SECRET", "client-secret");
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-16T12:00:00Z"));
  pem ??= await privateKeyPem();
  world = {
    prs: new Map(),
    reviews: new Map(),
    failing: new Map(),
    installation: { status: 200, suspendedAt: null },
    deliveries: [],
    redelivered: [],
    redeliveredIds: [],
    rateLimitedTokens: new Set(),
    remainingByToken: new Map(),
  };
  configureEnv();
  stubGitHub();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

// ---- the world ----------------------------------------------------------------------------------

const AUTHOR = { id: 501, login: "alice-gh" };
const STRANGER = { id: 999, login: "stranger" };

function makePr(number: number, over: Partial<FakePr> = {}): FakePr {
  return {
    id: 9000 + number,
    number,
    html_url: `https://github.com/${REPO_NAME}/pull/${number}`,
    title: "Some work",
    body: "",
    state: "open",
    draft: false,
    merged: false,
    merged_at: null,
    updated_at: new Date(Date.now()).toISOString(),
    user: AUTHOR,
    head: { ref: "feature/work", repo: { id: REPO_ID } },
    base: { ref: "main", repo: { id: REPO_ID, full_name: REPO_NAME } },
    requested_reviewers: [],
    requested_teams: [],
    ...over,
  };
}

const putPr = (pr: FakePr) => {
  world.prs.set(pr.number, pr);
  return pr;
};

async function seed(options: { transactionLimits?: boolean } = {}) {
  const t = options.transactionLimits
    ? convexTest({ schema, modules, transactionLimits: true })
    : newTest();
  const s = await seedWorkspace(t);
  const olivia = t.withIdentity(s.olivia.identity);
  const alice = t.withIdentity(s.alice.identity);
  const installationLogicalId = newLogicalId();
  await t.run(async (ctx) => {
    const now = Date.now();
    await ctx.db.insert("githubInstallations", {
      id: installationLogicalId,
      workspaceId: s.workspaceId,
      provider: "github",
      installationId: INSTALLATION,
      accountLogin: "acme",
      accountType: "Organization",
      status: "active",
      installedByMemberId: s.olivia.memberId,
      createdAt: now,
      updatedAt: now,
    });
    await ctx.db.insert("installationRepos", {
      workspaceId: s.workspaceId,
      installationLogicalId,
      repoExternalId: String(REPO_ID),
      repoFullName: REPO_NAME,
      defaultBranch: "main",
      isPrivate: true,
      syncedAt: now,
    });
    // Alice's verified GitHub account.
    await ctx.db.insert("externalIdentities", {
      id: newLogicalId(),
      workspaceId: s.workspaceId,
      scopeKey: "ws",
      rev: 1,
      createdAt: now,
      updatedAt: now,
      createdBy: { kind: "system", id: "system" },
      memberId: s.alice.memberId,
      provider: "github",
      externalUserId: String(AUTHOR.id),
      login: AUTHOR.login,
    });
  });
  const w = { workspaceId: s.workspaceId };
  const { repoLinkId } = await olivia.mutation(api.github.linkRepo, {
    ...w,
    teamId: s.teamA,
    repoExternalId: String(REPO_ID),
  });
  const statuses = await olivia.query(api.statuses.listStatuses, { ...w, teamId: s.teamA });
  const byName = (name: string) => statuses.find((status) => status.name === name)!.id;
  const h = { t, s, w, olivia, alice, installationLogicalId, repoLinkId, byName };
  return h;
}
type Harness = Awaited<ReturnType<typeof seed>>;

async function createIssue(h: Harness, title = "An issue", teamId = h.s.teamA) {
  return await h.olivia.mutation(api.issues.createIssue, {
    ...h.w,
    operationId: newLogicalId(),
    issueId: newLogicalId(),
    teamId,
    title,
  });
}

const issueRow = (h: Harness, issueId: string) =>
  h.t.run(
    async (ctx) =>
      (await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first())!,
  );
const statusOf = async (h: Harness, issueId: string) => (await issueRow(h, issueId)).statusId;
const linksOf = (h: Harness) => h.t.run((ctx) => ctx.db.query("pullRequestLinks").collect());
const activeLinks = async (h: Harness) =>
  (await linksOf(h)).filter((link) => link.unlinkedAt === undefined);
const events = (t: TestConvex) => t.run((ctx) => ctx.db.query("externalEvents").collect());

let deliverySeq = 0;
/** Records an inbox event for the pull request and runs its handler, like a webhook delivery does. */
async function process(h: Harness, number: number, event = "pull_request", action = "opened") {
  vi.advanceTimersByTime(1000);
  const eventId = await h.t.run((ctx) =>
    ctx.db.insert("externalEvents", {
      provider: "github",
      deliveryId: `delivery-${++deliverySeq}`,
      event,
      action,
      installationId: INSTALLATION,
      repoExternalId: String(REPO_ID),
      prNumber: number,
      status: "pending",
      attempts: 0,
      receivedAt: Date.now(),
    }),
  );
  await h.t.action(internal.githubActions.processEvent, { eventId });
  return (await events(h.t)).find((row) => row._id === eventId)!;
}

// ---- AC8: out-of-order deliveries converge ------------------------------------------------------

describe("AC8: a pull request is re-read from GitHub, so delivery order does not matter", () => {
  it("any order of opened, review requested and merged ends on the same links and status", async () => {
    const finals: string[] = [];
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    for (const order of orders) {
      world.prs.clear();
      world.reviews.clear();
      const h = await seed();
      const issue = await createIssue(h, "Wire it up");
      // GitHub already holds the final truth when the first delivery is handled.
      putPr(
        makePr(7, {
          title: `${issue.key}: wire it up`,
          state: "closed",
          merged: true,
          merged_at: new Date(Date.now()).toISOString(),
        }),
      );
      const actions = ["opened", "review_requested", "closed"];
      for (const index of order) await process(h, 7, "pull_request", actions[index]!);
      const links = await activeLinks(h);
      finals.push(
        JSON.stringify({
          links: links.map((link) => [link.number, link.state, link.reviewState, link.isClosing]),
          done: (await statusOf(h, issue.issueId)) === h.byName("Done"),
        }),
      );
    }
    expect(new Set(finals).size).toBe(1);
    expect(JSON.parse(finals[0]!)).toEqual({ links: [[7, "merged", "none", true]], done: true });
  });

  it("three fetches that commit in any order leave the newest facts", async () => {
    const orders = [
      [0, 1, 2],
      [0, 2, 1],
      [1, 0, 2],
      [1, 2, 0],
      [2, 0, 1],
      [2, 1, 0],
    ];
    for (const order of orders) {
      const h = await seed();
      const issue = await createIssue(h, "Wire it up");
      const base = {
        workspaceId: h.s.workspaceId,
        installationLogicalId: h.installationLogicalId,
        repoExternalId: String(REPO_ID),
        repoFullName: REPO_NAME,
      };
      const snapshot = (state: "open" | "merged", at: number) => ({
        externalId: "9007",
        number: 7,
        url: "https://github.com/acme/app/pull/7",
        title: `${issue.key}: wire it up`,
        body: "",
        headRef: "feature/work",
        baseRef: "main",
        state,
        headRepoId: String(REPO_ID),
        baseRepoId: String(REPO_ID),
        authorExternalId: String(AUTHOR.id),
        authorLogin: AUTHOR.login,
        externalUpdatedAt: at,
      });
      // The fetches started at t=100 (open), t=200 (review requested) and t=300 (merged).
      const fetches = [
        { ...base, pr: snapshot("open", 100), reviewState: "none" as const, fetchStartedAt: 100 },
        {
          ...base,
          pr: snapshot("open", 200),
          reviewState: "requested" as const,
          fetchStartedAt: 200,
        },
        { ...base, pr: snapshot("merged", 300), reviewState: "none" as const, fetchStartedAt: 300 },
      ];
      const results = [];
      for (const index of order) {
        results.push(
          await h.t.mutation(internal.githubInternal.applyPullRequestSnapshot, fetches[index]!),
        );
      }
      // Every fetch that arrives after a newer one is refused.
      const newestSoFar = order.map((index, position) =>
        order.slice(0, position).some((earlier) => earlier > index),
      );
      expect(results.map((result) => result.stale)).toEqual(newestSoFar);
      const [link] = await activeLinks(h);
      expect(link).toMatchObject({ state: "merged", reviewState: "none" });
      expect(await statusOf(h, issue.issueId)).toBe(h.byName("Done"));
    }
  });
});

// ---- AC9: errors from GitHub --------------------------------------------------------------------

describe("AC9: refusals and missing pull requests", () => {
  it("a pull request that no longer exists ends the event as terminal", async () => {
    const h = await seed();
    const row = await process(h, 404);
    expect(row.status).toBe("handled_terminal");
    expect(await linksOf(h)).toEqual([]);
  });

  it("a refused App degrades the installation, and the next success restores it", async () => {
    const h = await seed();
    const issue = await createIssue(h);
    putPr(makePr(7, { title: `${issue.key} work` }));
    world.failing.set(`/repositories/${REPO_ID}/pulls/7`, { status: 401 });
    const refused = await process(h, 7);
    expect(refused.status).toBe("handled_terminal");
    const degraded = await h.t.run((ctx) => ctx.db.query("githubInstallations").first());
    expect(degraded?.status).toBe("degraded");

    world.failing.clear();
    const ok = await process(h, 7);
    expect(ok.status).toBe("processed");
    const restored = await h.t.run((ctx) => ctx.db.query("githubInstallations").first());
    expect(restored?.status).toBe("active");
  });

  const mints = () =>
    requests.filter(
      (request) => request === `POST /app/installations/${INSTALLATION}/access_tokens`,
    ).length;

  it("a 401 on a cached token mints a new one before the installation is degraded", async () => {
    const h = await seed();
    const a = await createIssue(h);
    putPr(makePr(7, { title: `${a.key} work` }));
    expect((await process(h, 7)).status).toBe("processed");
    expect(mints()).toBe(1);
    // GitHub revokes the cached token: only a request that carries a newly minted one is accepted.
    const real = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input.toString());
        const authorization = new Headers(init?.headers).get("authorization");
        if (url.pathname.startsWith("/repositories/") && authorization === "Bearer ghs_token_1") {
          return json({ message: "Bad credentials" }, 401);
        }
        return real(input, init);
      }),
    );
    expect((await process(h, 7)).status).toBe("processed");
    expect(mints()).toBe(2);
    const installation = await h.t.run((ctx) => ctx.db.query("githubInstallations").first());
    expect(installation?.status).toBe("active");
  });

  it("a 401 from the token endpoint itself is not retried: the App is refused", async () => {
    const h = await seed();
    const a = await createIssue(h);
    putPr(makePr(7, { title: `${a.key} work` }));
    await h.t.run(async (ctx) => {
      for (const row of await ctx.db.query("githubInstallationTokens").collect()) {
        await ctx.db.delete(row._id);
      }
    });
    requests.length = 0;
    world.failing.set(`/app/installations/${INSTALLATION}/access_tokens`, { status: 401 });
    expect((await process(h, 7)).status).toBe("handled_terminal");
    expect(mints()).toBe(1);
    const installation = await h.t.run((ctx) => ctx.db.query("githubInstallations").first());
    expect(installation?.status).toBe("degraded");
  });

  it("a 403 that is a rate limit retries later instead of degrading", async () => {
    const h = await seed();
    putPr(makePr(7));
    world.failing.set(`/repositories/${REPO_ID}/pulls/7`, {
      status: 403,
      headers: {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": String(Math.floor(Date.now() / 1000) + 600),
      },
    });
    const row = await process(h, 7);
    expect(row.status).toBe("failed");
    expect(row.nextRetryAt).toBeGreaterThan(Date.now());
    const installation = await h.t.run((ctx) => ctx.db.query("githubInstallations").first());
    expect(installation?.status).toBe("active");
  });

  it("an event for an unknown installation is terminal", async () => {
    const h = await seed();
    await h.t.run(async (ctx) => {
      const row = (await ctx.db.query("githubInstallations").first())!;
      await ctx.db.patch(row._id, { installationId: "2002" });
    });
    putPr(makePr(7));
    const row = await process(h, 7);
    expect(row.status).toBe("handled_terminal");
    expect(row.lastError).toContain("No workspace holds this GitHub installation");
  });

  it("an installation event re-reads the installation: 404 removes it, a suspension pauses it", async () => {
    const h = await seed();
    world.installation = { status: 200, suspendedAt: "2026-12-16T11:00:00Z" };
    expect((await process(h, 0, "installation", "suspend")).status).toBe("processed");
    expect((await h.t.run((ctx) => ctx.db.query("githubInstallations").first()))?.status).toBe(
      "suspended",
    );
    world.installation = { status: 200, suspendedAt: null };
    expect((await process(h, 0, "installation", "unsuspend")).status).toBe("processed");
    expect((await h.t.run((ctx) => ctx.db.query("githubInstallations").first()))?.status).toBe(
      "active",
    );
    world.installation = { status: 404, suspendedAt: null };
    expect((await process(h, 0, "installation", "deleted")).status).toBe("processed");
    expect((await h.t.run((ctx) => ctx.db.query("githubInstallations").first()))?.status).toBe(
      "removed",
    );
    // Its cached repositories go and its repository links are archived, as a disconnect does.
    expect(await h.t.run((ctx) => ctx.db.query("installationRepos").collect())).toEqual([]);
    const links = await h.t.run((ctx) => ctx.db.query("repoLinks").collect());
    expect(links.length).toBeGreaterThan(0);
    expect(links.every((link) => link.archivedAt !== undefined)).toBe(true);
  });
});

// ---- AC10: references --------------------------------------------------------------------------

describe("AC10: issue references in the branch, title and body", () => {
  it("links by branch, title and body, and records the closing keyword", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    const b = await createIssue(h, "B");
    const c = await createIssue(h, "C");
    putPr(
      makePr(7, {
        head: { ref: `feature/${a.key.toLowerCase()}-thing`, repo: { id: REPO_ID } },
        title: `${b.key} the second`,
        body: `Refs ${c.key}`,
      }),
    );
    await process(h, 7);
    const links = await activeLinks(h);
    const closing = Object.fromEntries(links.map((link) => [link.rootId, link.isClosing]));
    expect(closing).toEqual({
      [a.issueId]: true,
      [b.issueId]: true,
      [c.issueId]: false,
    });
    expect(links.every((link) => link.repoFullName === REPO_NAME)).toBe(true);
  });

  it("unlinks an issue the pull request stopped naming, and `skip` removes a key", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    const b = await createIssue(h, "B");
    putPr(makePr(7, { title: `${a.key} and ${b.key}` }));
    await process(h, 7);
    expect(await activeLinks(h)).toHaveLength(2);

    putPr(makePr(7, { title: `${a.key} and skip ${b.key}` }));
    await process(h, 7, "pull_request", "edited");
    const after = await linksOf(h);
    expect(
      after.filter((link) => link.unlinkedAt === undefined).map((link) => link.rootId),
    ).toEqual([a.issueId]);
    expect(after.find((link) => link.rootId === b.issueId)?.unlinkedAt).toBeDefined();
  });

  it("refreshes the repository name every link shows after a rename", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    putPr(makePr(7, { title: `${a.key} work` }));
    await process(h, 7);
    putPr(
      makePr(7, {
        title: `${a.key} work`,
        base: { ref: "main", repo: { id: REPO_ID, full_name: "acme/renamed" } },
      }),
    );
    await process(h, 7, "pull_request", "edited");
    expect((await activeLinks(h)).map((link) => link.repoFullName)).toEqual(["acme/renamed"]);
    const repoLinks = await h.t.run((ctx) => ctx.db.query("repoLinks").collect());
    expect(repoLinks.map((link) => link.repoFullName)).toEqual(["acme/renamed"]);
  });

  it("caps the active links one issue keeps", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    const total = MAX_ACTIVE_LINKS_PER_ISSUE + 2;
    for (let n = 1; n <= total; n++) {
      putPr(makePr(n, { title: `${a.key} part ${n}`, user: STRANGER }));
      await process(h, n);
    }
    const active = await activeLinks(h);
    expect(active.length).toBe(MAX_ACTIVE_LINKS_PER_ISSUE);
  });

  it("a pull request named again after a `skip` takes a slot like a new one", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    putPr(makePr(1, { title: `${a.key} first`, user: STRANGER }));
    await process(h, 1);
    putPr(makePr(1, { title: `skip ${a.key} first`, user: STRANGER }));
    await process(h, 1, "pull_request", "edited");
    for (let n = 2; n <= MAX_ACTIVE_LINKS_PER_ISSUE + 1; n++) {
      putPr(makePr(n, { title: `${a.key} part ${n}`, user: STRANGER }));
      await process(h, n);
    }
    expect(await activeLinks(h)).toHaveLength(MAX_ACTIVE_LINKS_PER_ISSUE);
    putPr(makePr(1, { title: `${a.key} first`, user: STRANGER }));
    await process(h, 1, "pull_request", "edited");
    expect(await activeLinks(h)).toHaveLength(MAX_ACTIVE_LINKS_PER_ISSUE);
  });

  // See docs/features/issues.md: issue ids are client-minted and `by_root` carries no workspace.
  it("ignores another workspace's links that name the same issue id", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    putPr(makePr(1, { title: `Closes ${a.key}` }));
    await process(h, 1);
    const [own] = await linksOf(h);
    const { _id, _creationTime, ...copy } = own!;
    const otherWorkspaceId = newLogicalId();
    await h.t.run(async (ctx) => {
      for (let n = 1; n <= MAX_ACTIVE_LINKS_PER_ISSUE; n++) {
        await ctx.db.insert("pullRequestLinks", {
          ...copy,
          id: newLogicalId(),
          workspaceId: otherWorkspaceId,
          number: 100 + n,
          isFork: false,
          trusted: false,
        });
      }
    });
    const foreign = async () =>
      (await linksOf(h)).filter((link) => link.workspaceId === otherWorkspaceId);
    const planted = await foreign();

    putPr(makePr(2, { title: `${a.key} follow up` }));
    await process(h, 2);
    expect((await activeLinks(h)).filter((l) => l.workspaceId === h.s.workspaceId)).toHaveLength(2);

    for (const number of [1, 2]) {
      const at = new Date(Date.now() + 1000).toISOString();
      const title = number === 1 ? `Closes ${a.key}` : `${a.key} follow up`;
      putPr(makePr(number, { title, state: "closed", merged: true, merged_at: at }));
      await process(h, number, "pull_request", "closed");
    }
    expect(await statusOf(h, a.issueId)).toBe(h.byName("Done"));
    expect(await foreign()).toEqual(planted);
  });

  it("runs the rules on this workspace's issue when another workspace holds the same id", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    const otherWorkspaceId = newLogicalId();
    const theirs = await h.t.run(async (ctx) => {
      const row = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", a.issueId))
        .unique();
      const { _id, _creationTime, ...copy } = row!;
      await ctx.db.delete(_id);
      const planted = await ctx.db.insert("issues", { ...copy, workspaceId: otherWorkspaceId });
      await ctx.db.insert("issues", copy);
      return planted;
    });
    const before = await h.t.run((ctx) => ctx.db.get(theirs));

    putPr(makePr(1, { title: `Closes ${a.key}` }));
    await process(h, 1);
    putPr(makePr(2, { title: `Closes ${a.key}` }));
    await process(h, 2);
    const at = new Date(Date.now() + 1000).toISOString();
    putPr(makePr(1, { title: `Closes ${a.key}`, state: "closed", merged: true, merged_at: at }));
    await process(h, 1, "pull_request", "closed");
    putPr(makePr(2, { title: "Something else", updated_at: at }));
    await process(h, 2, "pull_request", "edited");

    const own = await h.t.run(async (ctx) =>
      (await ctx.db.query("issues").collect()).find(
        (row) => row.id === a.issueId && row.workspaceId === h.s.workspaceId,
      ),
    );
    expect(own?.statusId).toBe(h.byName("Done"));
    expect(await h.t.run((ctx) => ctx.db.get(theirs))).toEqual(before);
  });

  it("a trusted pull request takes the slot of an untrusted one on a full issue", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    const fork = { ref: "feature/work", repo: { id: 4242 } };
    for (let n = 1; n <= MAX_ACTIVE_LINKS_PER_ISSUE; n++) {
      putPr(makePr(n, { title: `${a.key} part ${n}`, user: STRANGER, head: fork }));
      await process(h, n);
    }
    putPr(makePr(99, { title: `${a.key} mine` }));
    await process(h, 99);
    const active = await activeLinks(h);
    expect(active).toHaveLength(MAX_ACTIVE_LINKS_PER_ISSUE);
    expect(active.some((link) => link.number === 99)).toBe(true);
  });

  it("lists the active links of an issue for those who can read it", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    putPr(makePr(7, { title: `${a.key} work` }));
    await process(h, 7);
    const listed = await h.alice.query(api.github.listIssuePullRequests, {
      ...h.w,
      issueId: a.issueId,
    });
    expect(listed).toEqual([
      expect.objectContaining({
        number: 7,
        state: "open",
        reviewState: "none",
        trusted: true,
        isFork: false,
      }),
    ]);
  });
});

describe("a member who cannot read the issue's team", () => {
  it("cannot list its pull requests", async () => {
    const h = await seed();
    const b = await createIssue(h, "In B", h.s.teamB);
    putPr(makePr(7, { title: `${b.key} work` }));
    await process(h, 7);
    expect(await activeLinks(h)).toHaveLength(1);
    await expect(
      h.alice.query(api.github.listIssuePullRequests, { ...h.w, issueId: b.issueId }),
    ).rejects.toThrow();
  });
});

// ---- AC11: default rules ------------------------------------------------------------------------

describe("AC11: the default rules move an issue forward and never back", () => {
  it("linking the first repository seeds five rules, and seeding again adds none", async () => {
    const h = await seed();
    const rules = await h.olivia.query(api.github.listRules, { ...h.w, teamId: h.s.teamA });
    expect(rules.map((rule) => [rule.trigger, rule.position])).toEqual([
      ["all_draft", 10],
      ["any_open", 20],
      ["any_in_review", 30],
      ["all_closing_merged", 40],
      ["all_closed_unmerged", 50],
    ]);
    expect(
      await h.olivia.mutation(api.github.seedDefaultRules, { ...h.w, teamId: h.s.teamA }),
    ).toEqual({ created: 0 });
  });

  it("draft keeps the issue, open starts it, review moves it on, merge completes it", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    const title = `${a.key} work`;
    const backlog = await statusOf(h, a.issueId);

    putPr(makePr(7, { title, draft: true }));
    await process(h, 7);
    expect(await statusOf(h, a.issueId)).toBe(backlog);

    putPr(makePr(7, { title }));
    await process(h, 7);
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Progress"));

    putPr(makePr(7, { title, requested_reviewers: [{ id: 1 }] }));
    await process(h, 7);
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Review"));

    // A comment-only review does not clear the request, so the issue stays in review.
    world.reviews.set(7, [
      {
        id: 1,
        user: { id: 77, login: "rev" },
        state: "COMMENTED",
        submitted_at: new Date(Date.now()).toISOString(),
      },
    ]);
    // The request is gone from the pull request: only the comment-only review keeps it "requested".
    putPr(makePr(7, { title, requested_reviewers: [] }));
    await process(h, 7, "pull_request_review", "submitted");
    expect((await activeLinks(h))[0]?.reviewState).toBe("requested");
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Review"));

    putPr(
      makePr(7, {
        title,
        state: "closed",
        merged: true,
        merged_at: new Date(Date.now()).toISOString(),
      }),
    );
    await process(h, 7, "pull_request", "closed");
    expect(await statusOf(h, a.issueId)).toBe(h.byName("Done"));
  });

  it("leaves the issue in progress when only bots comment or are asked to review", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    const title = `${a.key} work`;
    const submitted_at = new Date(Date.now()).toISOString();
    const bot = { id: 41, login: "ci[bot]", type: "Bot" };
    world.reviews.set(7, [{ id: 1, user: bot, state: "COMMENTED", submitted_at }]);
    putPr(makePr(7, { title, requested_reviewers: [bot] }));
    await process(h, 7, "pull_request_review", "submitted");
    expect((await activeLinks(h))[0]?.reviewState).toBe("none");
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Progress"));

    const person = { id: 77, login: "rev", type: "User" };
    world.reviews.get(7)?.push({ id: 2, user: person, state: "COMMENTED", submitted_at });
    await process(h, 7, "pull_request_review", "submitted");
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Review"));
  });

  it("never moves an issue back: a closed unmerged pull request and a later draft change nothing", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    const title = `${a.key} work`;
    putPr(makePr(7, { title }));
    await process(h, 7);
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Progress"));

    putPr(makePr(7, { title, state: "closed" }));
    await process(h, 7, "pull_request", "closed");
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Progress"));

    putPr(makePr(7, { title, draft: true }));
    await process(h, 7, "pull_request", "converted_to_draft");
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Progress"));
  });

  it("a status someone set by hand sticks: only a rule firing again can move it", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    const title = `${a.key} work`;
    putPr(makePr(7, { title }));
    await process(h, 7);
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Progress"));
    // A person sends the issue back to Todo by hand; the same facts must not drag it forward again.
    await h.olivia.mutation(api.issues.updateIssue, {
      ...h.w,
      operationId: newLogicalId(),
      issueId: a.issueId,
      patch: { statusId: h.byName("Todo") },
    });
    putPr(makePr(7, { title }));
    await process(h, 7, "pull_request", "edited");
    expect(await statusOf(h, a.issueId)).toBe(h.byName("Todo"));
  });
});

describe("rule edits and opt-outs", () => {
  it("a rule that was disabled and enabled again is judged afresh", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    const title = `${a.key} work`;
    putPr(makePr(7, { title }));
    await process(h, 7);
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Progress"));
    const rules = await h.olivia.query(api.github.listRules, { ...h.w, teamId: h.s.teamA });
    const anyOpen = rules.find((rule) => rule.trigger === "any_open")!;
    await h.olivia.mutation(api.github.updateRule, {
      ...h.w,
      ruleId: anyOpen.id,
      patch: { enabled: false },
    });
    await h.olivia.mutation(api.github.updateRule, {
      ...h.w,
      ruleId: anyOpen.id,
      patch: { enabled: true },
    });
    await h.olivia.mutation(api.issues.updateIssue, {
      ...h.w,
      operationId: newLogicalId(),
      issueId: a.issueId,
      patch: { statusId: h.byName("Todo") },
    });
    putPr(makePr(7, { title }));
    await process(h, 7, "pull_request", "edited");
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Progress"));
  });

  it("linking another repository does not bring back rules a manager archived", async () => {
    const h = await seed();
    const rules = await h.olivia.query(api.github.listRules, { ...h.w, teamId: h.s.teamA });
    for (const rule of rules) {
      await h.olivia.mutation(api.github.archiveRule, { ...h.w, ruleId: rule.id });
    }
    await h.t.run((ctx) =>
      ctx.db.insert("installationRepos", {
        workspaceId: h.s.workspaceId,
        installationLogicalId: h.installationLogicalId,
        repoExternalId: "4343",
        repoFullName: "acme/other",
        defaultBranch: "main",
        isPrivate: true,
        syncedAt: Date.now(),
      }),
    );
    await h.olivia.mutation(api.github.linkRepo, {
      ...h.w,
      teamId: h.s.teamA,
      repoExternalId: "4343",
    });
    expect(await h.olivia.query(api.github.listRules, { ...h.w, teamId: h.s.teamA })).toEqual([]);
  });

  it("a move is not recorded on behalf of an author who cannot read the issue's team", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    await h.t.run(async (ctx) => {
      const rows = await ctx.db
        .query("teamMembers")
        .withIndex("by_ws_member", (q) =>
          q.eq("workspaceId", h.s.workspaceId).eq("memberId", h.s.alice.memberId),
        )
        .collect();
      for (const row of rows.filter((r) => r.teamId === h.s.teamA)) {
        await ctx.db.patch(row._id, { archivedAt: Date.now() });
      }
    });
    putPr(makePr(7, { title: `${a.key} work` }));
    await process(h, 7);
    const move = (await h.t.run((ctx) => ctx.db.query("operations").collect())).find(
      (op) => op.source === "integration",
    );
    expect(move).toBeDefined();
    expect(move?.onBehalfOf).toBeUndefined();
  });

  it("reads past five pages of reviews, so the newest verdict counts", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    const page = (n: number) =>
      n < 6
        ? Array.from({ length: 100 }, (_, i) => ({
            id: n * 1000 + i,
            user: { id: 70 + n, login: `r${n}` },
            state: "COMMENTED",
            submitted_at: new Date(Date.UTC(2026, 0, 1, 0, n, i)).toISOString(),
          }))
        : [
            {
              id: 99_999,
              user: { id: 90, login: "late" },
              state: "CHANGES_REQUESTED",
              submitted_at: new Date(Date.UTC(2026, 0, 1, 1)).toISOString(),
            },
          ];
    const real = globalThis.fetch;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(typeof input === "string" ? input : input.toString());
        if (url.pathname === `/repositories/${REPO_ID}/pulls/7/reviews`) {
          const n = Number(url.searchParams.get("page") ?? "1");
          const next = `https://api.github.com/repositories/${REPO_ID}/pulls/7/reviews?per_page=100&page=${n + 1}`;
          return json(page(n), 200, n < 6 ? { link: `<${next}>; rel="next"` } : {});
        }
        return real(input, init);
      }),
    );
    putPr(makePr(7, { title: `${a.key} work` }));
    await process(h, 7);
    expect((await activeLinks(h))[0]?.reviewState).toBe("changes_requested");
  });
});

// ---- AC12: scope and trust ----------------------------------------------------------------------

/** Limits team B to a repository that is not the one the tests' pull requests come from. */
async function limitTeamBToAnotherRepo(h: Harness) {
  await h.t.run((ctx) =>
    ctx.db.insert("installationRepos", {
      workspaceId: h.s.workspaceId,
      installationLogicalId: h.installationLogicalId,
      repoExternalId: "4343",
      repoFullName: "acme/other",
      defaultBranch: "main",
      isPrivate: true,
      syncedAt: Date.now(),
    }),
  );
  return await h.olivia.mutation(api.github.linkRepo, {
    ...h.w,
    teamId: h.s.teamB,
    repoExternalId: "4343",
  });
}

describe("AC12: the team's repositories and trusted authors fire rules", () => {
  it("a team with no setup gets the default rules with its first pull request, from any repository", async () => {
    const h = await seed();
    const rulesOfB = () => h.olivia.query(api.github.listRules, { ...h.w, teamId: h.s.teamB });
    expect(await rulesOfB()).toEqual([]);
    const b = await createIssue(h, "In B", h.s.teamB);
    const statuses = await h.olivia.query(api.statuses.listStatuses, {
      ...h.w,
      teamId: h.s.teamB,
    });
    const named = (name: string) => statuses.find((status) => status.name === name)!.id;

    putPr(makePr(7, { title: `${b.key} work` }));
    await process(h, 7);
    expect(await statusOf(h, b.issueId)).toBe(named("In Progress"));
    expect(await rulesOfB()).toHaveLength(5);

    putPr(
      makePr(7, {
        title: `${b.key} work`,
        state: "closed",
        merged: true,
        merged_at: new Date(Date.now()).toISOString(),
      }),
    );
    await process(h, 7, "pull_request", "closed");
    expect(await statusOf(h, b.issueId)).toBe(named("Done"));
    expect(await rulesOfB()).toHaveLength(5);
  });

  it("a pull request does not bring back rules a manager archived", async () => {
    const h = await seed();
    const scope = { ...h.w, teamId: h.s.teamA };
    for (const rule of await h.olivia.query(api.github.listRules, scope)) {
      await h.olivia.mutation(api.github.archiveRule, { ...h.w, ruleId: rule.id });
    }
    const a = await createIssue(h, "A");
    const backlog = await statusOf(h, a.issueId);
    putPr(makePr(7, { title: `${a.key} work` }));
    await process(h, 7);
    expect(await activeLinks(h)).toHaveLength(1);
    expect(await statusOf(h, a.issueId)).toBe(backlog);
    expect(await h.olivia.query(api.github.listRules, scope)).toEqual([]);
  });

  it("unlinking the last repository makes every connected one count again", async () => {
    const h = await seed();
    const { repoLinkId } = await limitTeamBToAnotherRepo(h);
    const b = await createIssue(h, "In B", h.s.teamB);
    const backlog = await statusOf(h, b.issueId);
    putPr(makePr(7, { title: `${b.key} work` }));
    await process(h, 7);
    expect(await statusOf(h, b.issueId)).toBe(backlog);

    await h.olivia.mutation(api.github.unlinkRepo, { ...h.w, repoLinkId });
    await process(h, 7, "pull_request", "edited");
    expect(await statusOf(h, b.issueId)).not.toBe(backlog);
  });

  it("a repository outside the ones the team linked fires nothing", async () => {
    const h = await seed();
    await limitTeamBToAnotherRepo(h);
    expect(
      (await h.olivia.query(api.github.listRules, { ...h.w, teamId: h.s.teamB })).length,
    ).toBeGreaterThan(0);
    const b = await createIssue(h, "In B", h.s.teamB);
    const backlog = await statusOf(h, b.issueId);
    putPr(makePr(7, { title: `${b.key} work` }));
    await process(h, 7);
    expect(await activeLinks(h)).toHaveLength(1);
    expect(await statusOf(h, b.issueId)).toBe(backlog);
  });

  it("an untrusted fork fires nothing until it merges", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    const backlog = await statusOf(h, a.issueId);
    const fork = { ref: "feature/work", repo: { id: 4242 } };
    putPr(makePr(7, { title: `${a.key} work`, user: STRANGER, head: fork }));
    await process(h, 7);
    expect(await statusOf(h, a.issueId)).toBe(backlog);
    expect((await activeLinks(h))[0]).toMatchObject({ isFork: true, trusted: false });

    putPr(
      makePr(7, {
        title: `${a.key} work`,
        user: STRANGER,
        head: fork,
        state: "closed",
        merged: true,
        merged_at: new Date(Date.now()).toISOString(),
      }),
    );
    await process(h, 7, "pull_request", "closed");
    expect(await statusOf(h, a.issueId)).toBe(h.byName("Done"));
  });

  it("a fork by a verified member of the issue's team is trusted", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    putPr(
      makePr(7, {
        title: `${a.key} work`,
        head: { ref: "feature/work", repo: { id: 4242 } },
      }),
    );
    await process(h, 7);
    expect((await activeLinks(h))[0]).toMatchObject({ isFork: true, trusted: true });
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Progress"));
  });

  it("a moved issue keeps its links and is judged by its new team", async () => {
    const h = await seed();
    await limitTeamBToAnotherRepo(h);
    const a = await createIssue(h, "A");
    putPr(makePr(7, { title: `${a.key} work` }));
    await process(h, 7);
    await h.olivia.mutation(api.issues.moveIssue, {
      ...h.w,
      operationId: newLogicalId(),
      issueId: a.issueId,
      toTeamId: h.s.teamB,
    });
    expect(await activeLinks(h)).toHaveLength(1);
    const linksBefore = await linksOf(h);
    putPr(makePr(7, { title: `${a.key} work` }));
    await process(h, 7, "pull_request", "edited");
    expect(await linksOf(h)).toHaveLength(linksBefore.length);
    // Team B is limited to another repository, so the merge must not fire its rules on the moved issue.
    const before = await statusOf(h, a.issueId);
    putPr(
      makePr(7, {
        title: `${a.key} work`,
        state: "closed",
        merged: true,
        merged_at: new Date(Date.now()).toISOString(),
      }),
    );
    await process(h, 7, "pull_request", "closed");
    expect(await statusOf(h, a.issueId)).toBe(before);
  });

  it("a suspended member's pull request is not attributed to them", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    await h.t.run(async (ctx) => {
      const member = await ctx.db
        .query("members")
        .withIndex("by_logical_id", (q) => q.eq("id", h.s.alice.memberId))
        .first();
      await ctx.db.patch(member!._id, { status: "suspended" });
    });
    putPr(makePr(7, { title: `${a.key} work` }));
    await process(h, 7);
    const operations = await h.t.run((ctx) => ctx.db.query("operations").collect());
    const move = operations.find((op) => op.source === "integration");
    expect(move).toBeDefined();
    expect(move?.onBehalfOf).toBeUndefined();
  });
});

// ---- AC13: how a rule writes -------------------------------------------------------------------

describe("AC13: a rule move is an integration operation", () => {
  it("records the integration source, the github actor, the author and the rule", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    putPr(makePr(7, { title: `${a.key} work` }));
    await process(h, 7);
    const operations = await h.t.run((ctx) => ctx.db.query("operations").collect());
    const move = operations.find((op) => op.source === "integration");
    expect(move).toBeDefined();
    expect(move).toMatchObject({
      source: "integration",
      actor: { kind: "integration", id: "github" },
      onBehalfOf: { kind: "member", id: h.s.alice.memberId },
      rootId: a.issueId,
    });
    expect(typeof move?.ruleId).toBe("string");
    const rule = await h.t.run((ctx) =>
      ctx.db
        .query("automationRules")
        .withIndex("by_logical_id", (q) => q.eq("id", move!.ruleId!))
        .first(),
    );
    expect(rule?.trigger).toBe("any_open");
  });

  it("never sees a private draft, and links the issue once it is published", async () => {
    const h = await seed();
    const changesetId = newLogicalId();
    await h.olivia.mutation(api.changesets.createChangeset, {
      ...h.w,
      operationId: newLogicalId(),
      changesetId,
      name: "A draft",
    });
    const targetId = newLogicalId();
    await h.olivia.mutation(api.changesets.appendChangesetOp, {
      ...h.w,
      operationId: newLogicalId(),
      changesetId,
      op: {
        opType: "create",
        targetKind: "issue",
        targetId,
        targetScopeKey: `team:${h.s.teamA}`,
        patch: { issueId: targetId, teamId: h.s.teamA, title: "Drafted" },
      } as never,
    });
    const before = await h.t.run((ctx) => ctx.db.query("changesets").collect());
    // The draft has no key yet: a pull request that guesses RMK-1 links nothing.
    putPr(makePr(7, { title: "RMK-1 work" }));
    await process(h, 7);
    expect(await linksOf(h)).toEqual([]);
    expect(await h.t.run((ctx) => ctx.db.query("changesets").collect())).toEqual(before);

    await h.olivia.mutation(api.changesets.publishChangeset, {
      ...h.w,
      operationId: newLogicalId(),
      changesetId,
    });
    await process(h, 7, "pull_request", "edited");
    expect(await activeLinks(h)).toHaveLength(1);
    expect(await statusOf(h, targetId)).toBe(h.byName("In Progress"));
  });
});

// ---- AC14: recovery ----------------------------------------------------------------------------

describe("AC14: backoff, sweeper, redelivery, refresh and pruning", () => {
  it("a failing event backs off and the next attempt waits longer", async () => {
    const h = await seed();
    putPr(makePr(7));
    world.failing.set(`/repositories/${REPO_ID}/pulls/7`, { status: 502 });
    const first = await process(h, 7);
    expect(first.status).toBe("failed");
    const firstWait = first.nextRetryAt! - Date.now();
    expect(firstWait).toBeGreaterThan(0);
    expect(firstWait).toBeLessThanOrEqual(60_000);

    // The event is not claimed before its retry time.
    vi.advanceTimersByTime(firstWait + 1000);
    await h.t.action(internal.githubActions.processEvent, { eventId: first._id });
    const second = (await events(h.t)).find((row) => row._id === first._id)!;
    expect(second.attempts).toBe(2);
    expect(second.nextRetryAt! - Date.now()).toBeGreaterThan(firstWait);
  });

  it("the sweeper returns an event whose lease expired to pending", async () => {
    const h = await seed();
    const eventId = await h.t.run((ctx) =>
      ctx.db.insert("externalEvents", {
        provider: "github",
        deliveryId: "stuck",
        event: "pull_request",
        installationId: INSTALLATION,
        repoExternalId: String(REPO_ID),
        prNumber: 7,
        status: "processing",
        attempts: 1,
        processingStartedAt: Date.now() - 10 * 60_000,
        receivedAt: Date.now() - 10 * 60_000,
      }),
    );
    const spent = await h.t.run((ctx) =>
      ctx.db.insert("externalEvents", {
        provider: "github",
        deliveryId: "spent",
        event: "pull_request",
        installationId: INSTALLATION,
        repoExternalId: String(REPO_ID),
        prNumber: 8,
        status: "processing",
        attempts: 6,
        processingStartedAt: Date.now() - 10 * 60_000,
        receivedAt: Date.now() - 10 * 60_000,
      }),
    );
    await h.t.mutation(internal.githubInternal.sweepStuckEvents, {});
    const rows = await events(h.t);
    expect(rows.find((event) => event._id === eventId)?.status).toBe("pending");
    // An event that spent every attempt ends as failed instead of looping.
    expect(rows.find((event) => event._id === spent)?.status).toBe("failed");
  });

  it("recovers a stale pending event and schedules it", async () => {
    const h = await seed();
    const issue = await createIssue(h, "A");
    putPr(makePr(7, { title: `${issue.key} work` }));
    const staleAt = Date.now() - PROCESSING_LEASE_MS - 1;
    const eventId = await h.t.run((ctx) =>
      ctx.db.insert("externalEvents", {
        provider: "github",
        deliveryId: "stale-pending",
        event: "pull_request",
        action: "opened",
        installationId: INSTALLATION,
        repoExternalId: String(REPO_ID),
        prNumber: 7,
        status: "pending",
        attempts: 0,
        receivedAt: staleAt,
      }),
    );
    const swept = await h.t.mutation(internal.githubInternal.sweepStuckEvents, {});
    expect(swept).toEqual({ recovered: 1, failed: 0 });
    const recovered = (await events(h.t)).find((event) => event._id === eventId)!;
    expect(recovered.status).toBe("pending");
    expect(recovered.receivedAt).toBeGreaterThan(staleAt);
    // The scheduled recovery runs the event to completion.
    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await events(h.t)).find((event) => event._id === eventId)?.status).toBe("processed");
  });

  it("recovers overdue failed events, including a spent rate-limit wait, past permanent failures", async () => {
    const h = await seed();
    const now = Date.now();
    const insert = (deliveryId: string, nextRetryAt?: number, attempts = 1) =>
      h.t.run((ctx) =>
        ctx.db.insert("externalEvents", {
          provider: "github",
          deliveryId,
          event: "pull_request",
          installationId: INSTALLATION,
          repoExternalId: String(REPO_ID),
          prNumber: 7,
          status: "failed",
          attempts,
          receivedAt: now,
          ...(nextRetryAt === undefined ? {} : { nextRetryAt }),
        }),
      );
    // 25 permanent failures ahead must not take the sweeper's batch.
    for (let i = 0; i < 25; i++) await insert(`permanent-${i}`);
    const overdue = await insert("overdue", now - PROCESSING_LEASE_MS - 1, 1);
    // A rate-limit wait after six attempts still has an explicit next retry.
    const overdueSpent = await insert("overdue-spent", now - PROCESSING_LEASE_MS - 1, 7);
    const future = await insert("future", now + PROCESSING_LEASE_MS, 1);

    const swept = await h.t.mutation(internal.githubInternal.sweepStuckEvents, {});
    expect(swept).toEqual({ recovered: 2, failed: 0 });
    const rows = await events(h.t);
    for (const id of [overdue, overdueSpent]) {
      const row = rows.find((event) => event._id === id)!;
      expect(row.status).toBe("pending");
      expect(row.nextRetryAt).toBeUndefined();
      expect(row.receivedAt).toBeGreaterThan(now);
    }
    expect(rows.find((event) => event._id === future)?.status).toBe("failed");
    expect(rows.find((event) => event._id === future)?.nextRetryAt).toBe(now + PROCESSING_LEASE_MS);
    expect(rows.filter((event) => event.deliveryId.startsWith("permanent-"))).toHaveLength(25);
    expect(
      rows
        .filter((event) => event.deliveryId.startsWith("permanent-"))
        .every((row) => row.status === "failed" && row.nextRetryAt === undefined),
    ).toBe(true);
  });

  it("a processing reset is not picked up again by an overlapping sweep and claimEvent allows one claim", async () => {
    const h = await seed();
    const now = Date.now();
    const eventId = await h.t.run((ctx) =>
      ctx.db.insert("externalEvents", {
        provider: "github",
        deliveryId: "expired-lease",
        event: "pull_request",
        installationId: INSTALLATION,
        repoExternalId: String(REPO_ID),
        prNumber: 7,
        status: "processing",
        attempts: 1,
        processingStartedAt: now - PROCESSING_LEASE_MS - 1,
        receivedAt: now - PROCESSING_LEASE_MS - 1,
      }),
    );
    expect(await h.t.mutation(internal.githubInternal.sweepStuckEvents, {})).toEqual({
      recovered: 1,
      failed: 0,
    });
    // An overlapping sweep sees the row as freshly pending, not stale: no duplicate schedule.
    expect(await h.t.mutation(internal.githubInternal.sweepStuckEvents, {})).toEqual({
      recovered: 0,
      failed: 0,
    });
    const claimed = await h.t.mutation(internal.githubInternal.claimEvent, { eventId });
    expect(claimed).toMatchObject({ attempts: 2 });
    const row = (await events(h.t)).find((event) => event._id === eventId)!;
    expect(row.status).toBe("processing");
    expect(row.processingStartedAt).toBe(claimed!.leaseStartedAt);
    expect(await h.t.mutation(internal.githubInternal.claimEvent, { eventId })).toBeNull();
  });

  it("the sixth failed attempt gives up", async () => {
    const h = await seed();
    putPr(makePr(7));
    world.failing.set(`/repositories/${REPO_ID}/pulls/7`, { status: 502 });
    let row = await process(h, 7);
    for (let attempt = 2; attempt <= 6; attempt++) {
      expect(row.status).toBe("failed");
      vi.advanceTimersByTime(3 * 3_600_000);
      await h.t.action(internal.githubActions.processEvent, { eventId: row._id });
      row = (await events(h.t)).find((event) => event._id === row._id)!;
    }
    expect(row.attempts).toBe(6);
    expect(row.status).toBe("failed");
    expect(row.nextRetryAt).toBeUndefined();
  });

  it("redelivers a failed delivery once and never a 4xx or 503 one", async () => {
    const h = await seed();
    const recent = new Date(Date.now() - 60_000).toISOString();
    world.deliveries = [
      { id: 1, guid: "g-1", status_code: 502, delivered_at: recent },
      { id: 2, guid: "g-2", status_code: 0, delivered_at: recent },
      { id: 3, guid: "g-3", status_code: 422, delivered_at: recent },
      { id: 4, guid: "g-4", status_code: 200, delivered_at: recent },
      { id: 5, guid: "g-5", status_code: 503, delivered_at: recent },
    ];
    await h.t.action(internal.githubActions.redeliverFailedDeliveries, {});
    expect(world.redelivered.sort()).toEqual([1, 2]);
    world.redelivered = [];
    await h.t.action(internal.githubActions.redeliverFailedDeliveries, {});
    expect(world.redelivered).toEqual([]);
  });

  it("a run cut short by the cap leaves the rest for the next run", async () => {
    const h = await seed();
    const recent = new Date(Date.now() - 60_000).toISOString();
    world.deliveries = Array.from({ length: 30 }, (_, index) => ({
      id: 100 - index,
      guid: `g-${index}`,
      status_code: 502,
      delivered_at: recent,
    }));
    await h.t.action(internal.githubActions.redeliverFailedDeliveries, {});
    expect(world.redelivered).toHaveLength(20);
    await h.t.action(internal.githubActions.redeliverFailedDeliveries, {});
    expect(new Set(world.redelivered).size).toBe(30);
    expect(world.redelivered).toHaveLength(30);
  });

  it("a redelivery GitHub refused is asked for again next time", async () => {
    const h = await seed();
    const recent = new Date(Date.now() - 60_000).toISOString();
    world.deliveries = [{ id: 1, guid: "g-1", status_code: 502, delivered_at: recent }];
    world.failing.set("/app/hook/deliveries/1/attempts", { status: 502 });
    await expect(
      h.t.action(internal.githubActions.redeliverFailedDeliveries, {}),
    ).rejects.toThrow();
    world.failing.clear();
    await h.t.action(internal.githubActions.redeliverFailedDeliveries, {});
    expect(world.redelivered).toEqual([1]);
  });

  it("a redelivery GitHub answers with a 4xx is given up on and does not stall the others", async () => {
    const h = await seed();
    const recent = new Date(Date.now() - 60_000).toISOString();
    world.deliveries = [
      { id: 2, guid: "g-2", status_code: 502, delivered_at: recent },
      { id: 1, guid: "g-1", status_code: 502, delivered_at: recent },
    ];
    world.failing.set("/app/hook/deliveries/2/attempts", { status: 404 });
    await h.t.action(internal.githubActions.redeliverFailedDeliveries, {});
    expect(world.redelivered).toEqual([1]);
    world.failing.clear();
    // The refused one is not asked for again, and the cursor moved past both.
    await h.t.action(internal.githubActions.redeliverFailedDeliveries, {});
    expect(world.redelivered).toEqual([1]);
  });

  it("the daily refresh re-reads the open pull requests it knows", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    putPr(makePr(7, { title: `${a.key} work` }));
    await process(h, 7);
    // GitHub merged it while no webhook arrived.
    putPr(
      makePr(7, {
        title: `${a.key} work`,
        state: "closed",
        merged: true,
        merged_at: new Date(Date.now()).toISOString(),
      }),
    );
    vi.advanceTimersByTime(60_000);
    await h.t.action(internal.githubActions.refreshOpenPullRequests, {});
    expect(await statusOf(h, a.issueId)).toBe(h.byName("Done"));
  });

  const pullFetches = () =>
    requests.filter((request) =>
      new RegExp(`^GET /repositories/${REPO_ID}/pulls/\\d+$`).test(request),
    ).length;

  async function twoOpenPullRequests() {
    const h = await seed();
    const a = await createIssue(h, "A");
    const b = await createIssue(h, "B");
    for (const [number, issue] of [
      [7, a],
      [8, b],
    ] as const) {
      putPr(makePr(number, { title: `${issue.key} work` }));
      await process(h, number);
    }
    vi.advanceTimersByTime(60_000);
    requests.length = 0;
    return h;
  }

  it("the daily refresh stops when GitHub rate limits it", async () => {
    const h = await twoOpenPullRequests();
    for (const number of [7, 8]) {
      world.failing.set(`/repositories/${REPO_ID}/pulls/${number}`, {
        status: 403,
        headers: { "retry-after": "60" },
      });
    }
    await h.t.action(internal.githubActions.refreshOpenPullRequests, {});
    // The first rate-limited read ends the run: the second pull request is never asked for.
    expect(pullFetches()).toBe(1);
  });

  it("syncs repositories inline so a failed installation event retries through the inbox", async () => {
    const h = await seed();
    world.failing.set("/installation/repositories", { status: 502 });
    const row = await process(h, 0, "installation", "created");
    expect(row.status).toBe("failed");
    expect(row.nextRetryAt).toBeGreaterThan(Date.now());
    expect(requests).toContain("GET /installation/repositories");
    const installation = await h.t.run((ctx) => ctx.db.query("githubInstallations").first());
    expect(installation?.status).toBe("active");
  });

  it("keeps cached repositories the capped repository listing did not reach", async () => {
    const h = await seed();
    await h.t.run((ctx) =>
      ctx.db.insert("installationRepos", {
        workspaceId: h.s.workspaceId,
        installationLogicalId: h.installationLogicalId,
        repoExternalId: "99",
        repoFullName: "acme/old",
        defaultBranch: "main",
        isPrivate: true,
        syncedAt: Date.now(),
      }),
    );
    const repo = {
      repoExternalId: String(REPO_ID),
      repoFullName: "acme/renamed",
      defaultBranch: "main",
      isPrivate: true,
    };
    await h.t.mutation(internal.githubInternal.replaceInstallationRepos, {
      installationLogicalId: h.installationLogicalId,
      repos: [repo],
      truncated: true,
    });
    let rows = await h.t.run((ctx) => ctx.db.query("installationRepos").collect());
    expect(rows.map((row) => row.repoExternalId).sort()).toEqual([String(REPO_ID), "99"]);
    expect(rows.find((row) => row.repoExternalId === String(REPO_ID))?.repoFullName).toBe(
      "acme/renamed",
    );

    await h.t.mutation(internal.githubInternal.replaceInstallationRepos, {
      installationLogicalId: h.installationLogicalId,
      repos: [repo],
    });
    rows = await h.t.run((ctx) => ctx.db.query("installationRepos").collect());
    expect(rows.map((row) => row.repoExternalId)).toEqual([String(REPO_ID)]);
  });

  it("redelivers a 64-bit delivery id exactly and keeps the cursor exact", async () => {
    const h = await seed();
    const recent = new Date(Date.now() - 60_000).toISOString();
    world.deliveriesRaw = `[{"id":9007199254740993,"guid":"g-big","delivered_at":"${recent}","redelivery":false,"status_code":502,"event":"push"},{"id":9007199254740992,"guid":"g-small","delivered_at":"${recent}","redelivery":false,"status_code":502,"event":"push"}]`;
    await h.t.action(internal.githubActions.redeliverFailedDeliveries, {});
    expect(world.redeliveredIds).toEqual(["9007199254740993", "9007199254740992"]);
    const cursor = await h.t.query(internal.githubInternal.getDeliveryCursor, {});
    expect(cursor?.lastDeliveryId).toBe("9007199254740993");
  });

  /** Installation 2002 in the same workspace, with one repository in its cache. */
  const addSecondInstallation = (h: Awaited<ReturnType<typeof seed>>, repoExternalId: string) =>
    h.t.run(async (ctx) => {
      const id = newLogicalId();
      const now = Date.now();
      await ctx.db.insert("githubInstallations", {
        id,
        workspaceId: h.s.workspaceId,
        provider: "github",
        installationId: "2002",
        accountLogin: "other",
        accountType: "Organization",
        status: "active",
        installedByMemberId: h.s.olivia.memberId,
        createdAt: now,
        updatedAt: now,
      });
      await ctx.db.insert("installationRepos", {
        workspaceId: h.s.workspaceId,
        installationLogicalId: id,
        repoExternalId,
        repoFullName: "other/repo",
        defaultBranch: "main",
        isPrivate: true,
        syncedAt: now,
      });
    });

  it("the daily refresh reads a pull request only through the account that holds its repository", async () => {
    const h = await twoOpenPullRequests();
    await addSecondInstallation(h, "555");
    await h.t.action(internal.githubActions.refreshOpenPullRequests, {});
    expect(pullFetches()).toBe(2);
    expect(requests).not.toContain("POST /app/installations/2002/access_tokens");
  });

  it("the daily refresh tracks quota per installation instead of sharing one counter", async () => {
    const h = await twoOpenPullRequests();
    await addSecondInstallation(h, String(REPO_ID));
    // Installation 1001's first successful read reports a low quota: only its own remaining
    // pull requests are skipped; installation 2002 still refreshes both.
    world.remainingByToken.set("Bearer ghs_token_1", "10");
    await h.t.action(internal.githubActions.refreshOpenPullRequests, {});
    expect(pullFetches()).toBe(3);
  });

  it("the daily refresh moves on to the next installation when one is rate limited", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    putPr(makePr(7, { title: `${a.key} work` }));
    await process(h, 7);
    await addSecondInstallation(h, String(REPO_ID));
    putPr(
      makePr(7, {
        title: `${a.key} work`,
        state: "closed",
        merged: true,
        merged_at: new Date(Date.now()).toISOString(),
      }),
    );
    world.rateLimitedTokens.add("Bearer ghs_token_1");
    vi.advanceTimersByTime(60_000);
    await h.t.action(internal.githubActions.refreshOpenPullRequests, {});
    expect(await statusOf(h, a.issueId)).toBe(h.byName("Done"));
  });

  it("the daily refresh skips a degraded installation instead of hammering it", async () => {
    const h = await twoOpenPullRequests();
    for (const number of [7, 8]) {
      world.failing.set(`/repositories/${REPO_ID}/pulls/${number}`, { status: 401 });
    }
    await h.t.action(internal.githubActions.refreshOpenPullRequests, {});
    // One pull request is read (twice: the refused cached token is retried once); the other never.
    expect(
      new Set(requests.filter((request) => request.includes(`/repositories/${REPO_ID}/pulls/`)))
        .size,
    ).toBe(1);
    const installation = await h.t.run((ctx) => ctx.db.query("githubInstallations").first());
    expect(installation?.status).toBe("degraded");
  });

  it("prunes finished events but keeps the ones in flight", async () => {
    const h = await seed();
    const old = Date.now() - 40 * 24 * 3_600_000;
    await h.t.run(async (ctx) => {
      const row = (status: "processed" | "pending", id: string) => ({
        provider: "github" as const,
        deliveryId: id,
        event: "pull_request",
        status,
        attempts: 1,
        receivedAt: old,
        ...(status === "processed" ? { processedAt: old } : {}),
      });
      await ctx.db.insert("externalEvents", row("processed", "old-done"));
      await ctx.db.insert("externalEvents", row("pending", "old-pending"));
    });
    await h.t.mutation(internal.githubInternal.pruneOldRecords, {});
    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = (await events(h.t)).map((event) => event.deliveryId);
    expect(left).toEqual(["old-pending"]);
  });

  it("prunes old terminal events even behind 200 older pending rows", async () => {
    const h = await seed({ transactionLimits: true });
    const now = Date.now();
    const oldPending = now - 40 * 24 * 3_600_000;
    const oldTerminal = now - 35 * 24 * 3_600_000;
    await h.t.run(async (ctx) => {
      for (let i = 0; i < 200; i++) {
        await ctx.db.insert("externalEvents", {
          provider: "github",
          deliveryId: `old-pending-${i}`,
          event: "pull_request",
          status: "pending",
          attempts: 0,
          receivedAt: oldPending,
        });
      }
      for (const status of ["processed", "failed", "handled_terminal"] as const) {
        await ctx.db.insert("externalEvents", {
          provider: "github",
          deliveryId: `old-${status}`,
          event: "pull_request",
          status,
          attempts: 1,
          receivedAt: oldTerminal,
          ...(status === "processed" || status === "handled_terminal"
            ? { processedAt: oldTerminal }
            : {}),
        });
      }
    });
    await h.t.mutation(internal.githubInternal.pruneOldRecords, {});
    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    const rows = await events(h.t);
    expect(rows.filter((row) => row.status === "pending")).toHaveLength(200);
    expect(rows.filter((row) => row.deliveryId.startsWith("old-"))).toHaveLength(200);
    expect(
      rows.some((row) => ["processed", "failed", "handled_terminal"].includes(row.status)),
    ).toBe(false);
  });

  it("refreshing the repository cache is throttled", async () => {
    const h = await seed();
    const codes: string[] = [];
    for (let i = 0; i < 8; i++) {
      try {
        await h.olivia.mutation(api.github.refreshInstallationRepos, h.w);
        codes.push("OK");
      } catch (error) {
        codes.push((error as { data?: { code?: string } }).data?.code ?? "ERR");
      }
    }
    expect(codes.slice(0, 5)).toEqual(Array(5).fill("OK"));
    expect(codes.at(-1)).toBe("RATE_LIMITED");
  });

  it("the webhook endpoint hands a delivery to the handler end to end", async () => {
    const h = await seed();
    const a = await createIssue(h, "A");
    putPr(makePr(7, { title: `${a.key} work` }));
    const body = JSON.stringify({
      action: "opened",
      installation: { id: Number(INSTALLATION) },
      repository: { id: REPO_ID },
      pull_request: { number: 7 },
    });
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode("whsec"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const mac = new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body)),
    );
    const signature = `sha256=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
    const response = await h.t.fetch("/webhooks/github", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-github-event": "pull_request",
        "x-github-delivery": "wire-1",
        "x-hub-signature-256": signature,
      },
      body,
    });
    expect(response.status).toBe(200);
    await h.t.finishAllScheduledFunctions(vi.runAllTimers);
    expect((await events(h.t))[0]?.status).toBe("processed");
    expect(await statusOf(h, a.issueId)).toBe(h.byName("In Progress"));
  });
});

describe("the review cycle through pull request snapshots", () => {
  it("moves an issue Code Review <-> Changes Requested, to Manual QA on merge, and back on a second pull request", async () => {
    const h = await seed();
    const scope = { ...h.w, teamId: h.s.teamA };
    for (const rule of await h.olivia.query(api.github.listRules, scope)) {
      await h.olivia.mutation(api.github.archiveRule, { ...h.w, ruleId: rule.id });
    }
    const makeStatus = async (name: string, category: "review") =>
      (
        await h.olivia.mutation(api.statuses.createStatus, {
          ...h.w,
          operationId: newLogicalId(),
          teamId: h.s.teamA,
          name,
          category,
        })
      ).statusId;
    const codeReview = await makeStatus("Code Review", "review");
    const changesRequested = await makeStatus("Changes Requested", "review");
    const manualQa = await makeStatus("Manual QA", "review");
    const rule = async (
      position: number,
      trigger: "open_without_changes_requested" | "any_changes_requested" | "all_closing_merged",
      statusId: string,
      allowBackward: boolean,
    ) =>
      await h.olivia.mutation(api.github.createRule, {
        ...h.w,
        teamId: h.s.teamA,
        trigger,
        action: { kind: "set_status", statusId },
        position,
        allowBackward,
      });
    await rule(10, "open_without_changes_requested", codeReview, true);
    await rule(20, "any_changes_requested", changesRequested, false);
    await rule(30, "all_closing_merged", manualQa, false);
    expect(
      (await h.olivia.query(api.github.listRules, scope)).find(
        (row) => row.trigger === "open_without_changes_requested",
      ),
    ).toMatchObject({ allowBackward: true });

    const a = await createIssue(h, "Review cycle");
    const title = `${a.key} work`;
    putPr(makePr(7, { title }));
    await process(h, 7);
    expect(await statusOf(h, a.issueId)).toBe(codeReview);

    const requestedAt = new Date(Date.now()).toISOString();
    world.reviews.set(7, [
      {
        id: 1,
        user: { id: 77, login: "rev" },
        state: "CHANGES_REQUESTED",
        submitted_at: requestedAt,
      },
    ]);
    await process(h, 7, "pull_request_review", "submitted");
    expect((await activeLinks(h))[0]?.reviewState).toBe("changes_requested");
    expect(await statusOf(h, a.issueId)).toBe(changesRequested);

    putPr(makePr(7, { title, requested_reviewers: [{ id: 77, login: "rev", type: "User" }] }));
    await process(h, 7, "pull_request", "review_requested");
    expect((await activeLinks(h))[0]?.reviewState).toBe("requested");
    expect(await statusOf(h, a.issueId)).toBe(codeReview);

    putPr(
      makePr(7, {
        title,
        state: "closed",
        merged: true,
        merged_at: new Date(Date.now()).toISOString(),
      }),
    );
    await process(h, 7, "pull_request", "closed");
    expect(await statusOf(h, a.issueId)).toBe(manualQa);

    putPr(makePr(8, { title }));
    await process(h, 8);
    expect(await statusOf(h, a.issueId)).toBe(codeReview);
    expect((await activeLinks(h)).map((link) => link.number).sort()).toEqual([7, 8]);
  });
});

// ---- rule CRUD ----------------------------------------------------------------------------------

describe("rule administration", () => {
  it("an admin or a team lead edits rules; a plain member cannot", async () => {
    const h = await seed();
    const args = {
      ...h.w,
      teamId: h.s.teamA,
      trigger: "any_open" as const,
      action: { kind: "no_action" as const },
    };
    await expect(h.alice.mutation(api.github.createRule, args)).rejects.toThrow();
    const { ruleId } = await h.olivia.mutation(api.github.createRule, {
      ...args,
      targetBranchGlob: "release/*",
    });
    await h.olivia.mutation(api.github.updateRule, {
      ...h.w,
      ruleId,
      patch: { targetBranchGlob: null, enabled: false },
    });
    await h.olivia.mutation(api.github.updateRule, {
      ...h.w,
      ruleId,
      patch: { allowBackward: true },
    });
    const listed = await h.olivia.query(api.github.listRules, { ...h.w, teamId: h.s.teamA });
    expect(listed.find((rule) => rule.id === ruleId)).toMatchObject({
      targetBranchGlob: null,
      enabled: false,
      allowBackward: true,
    });
    await h.olivia.mutation(api.github.updateRule, {
      ...h.w,
      ruleId,
      patch: { position: 99 },
    });
    expect(
      (await h.olivia.query(api.github.listRules, { ...h.w, teamId: h.s.teamA })).find(
        (rule) => rule.id === ruleId,
      )?.allowBackward,
    ).toBe(true);
    await h.olivia.mutation(api.github.archiveRule, { ...h.w, ruleId });
    expect(
      (await h.olivia.query(api.github.listRules, { ...h.w, teamId: h.s.teamA })).some(
        (rule) => rule.id === ruleId,
      ),
    ).toBe(false);
  });

  it("rejects an invalid glob, a status of another team and a repository the team did not link", async () => {
    const h = await seed();
    const code = async (promise: Promise<unknown>) => {
      try {
        await promise;
        return "OK";
      } catch (error) {
        return (error as { data?: { code?: string } }).data?.code ?? "ERR";
      }
    };
    const base = {
      ...h.w,
      teamId: h.s.teamA,
      trigger: "any_open" as const,
      action: { kind: "no_action" as const },
    };
    expect(
      await code(
        h.olivia.mutation(api.github.createRule, { ...base, targetBranchGlob: "a".repeat(200) }),
      ),
    ).toBe("VALIDATION");
    expect(
      await code(h.olivia.mutation(api.github.createRule, { ...base, repoLinkId: newLogicalId() })),
    ).toBe("VALIDATION");
    const teamBStatuses = await h.olivia.query(api.statuses.listStatuses, {
      ...h.w,
      teamId: h.s.teamB,
    });
    expect(
      await code(
        h.olivia.mutation(api.github.createRule, {
          ...base,
          action: { kind: "set_status" as const, statusId: teamBStatuses[0]!.id },
        }),
      ),
    ).toBe("VALIDATION");
  });
});

describe("pull requests of archived and trashed issues", () => {
  const trash = (h: Harness, issueId: string) =>
    h.olivia.mutation(api.issues.deleteIssues, {
      ...h.w,
      operationId: newLogicalId(),
      issueIds: [issueId],
    });
  const restore = (h: Harness, issueId: string) =>
    h.olivia.mutation(api.issues.restoreIssues, {
      ...h.w,
      operationId: newLogicalId(),
      issueIds: [issueId],
    });
  const archive = (h: Harness, issueId: string) =>
    h.olivia.mutation(api.issues.archiveIssue, {
      ...h.w,
      operationId: newLogicalId(),
      issueId,
    });
  const merged = () => ({
    state: "closed" as const,
    merged: true,
    merged_at: new Date(Date.now()).toISOString(),
  });

  it.each([
    ["trashed", trash],
    ["archived", archive],
  ])("keeps the link of a %s issue, and runs no rule for it", async (_name, remove) => {
    const h = await seed();
    const issue = await createIssue(h, "Wire it up");
    const title = `${issue.key}: wire it up`;
    putPr(makePr(7, { title }));
    await process(h, 7);
    expect((await activeLinks(h)).map((link) => link.rootId)).toEqual([issue.issueId]);

    await remove(h, issue.issueId);
    const statusId = await statusOf(h, issue.issueId);
    putPr(makePr(7, { title, ...merged() }));
    await process(h, 7, "pull_request", "closed");
    const links = await linksOf(h);
    expect(links).toHaveLength(1);
    // The link stays and follows the pull request; the issue's status does not move.
    expect(links[0]).toMatchObject({ rootId: issue.issueId, state: "merged" });
    expect(links[0]).not.toHaveProperty("unlinkedAt");
    expect(await statusOf(h, issue.issueId)).toBe(statusId);

    await restore(h, issue.issueId);
    expect((await activeLinks(h)).map((link) => link.rootId)).toEqual([issue.issueId]);
  });

  it.each([
    ["trashed", trash],
    ["archived", archive],
  ])("creates no link to a %s issue", async (_name, remove) => {
    const h = await seed();
    const issue = await createIssue(h, "Wire it up");
    await remove(h, issue.issueId);
    const statusId = await statusOf(h, issue.issueId);
    putPr(makePr(8, { title: `${issue.key}: wire it up`, ...merged() }));
    await process(h, 8, "pull_request", "closed");
    expect(await linksOf(h)).toEqual([]);
    expect(await statusOf(h, issue.issueId)).toBe(statusId);
  });

  it("unlinks a trashed issue the pull request stopped naming", async () => {
    const h = await seed();
    const issue = await createIssue(h, "Wire it up");
    putPr(makePr(9, { title: `${issue.key}: wire it up` }));
    await process(h, 9);
    await trash(h, issue.issueId);
    putPr(makePr(9, { title: "Something else" }));
    await process(h, 9, "pull_request", "edited");
    expect(await activeLinks(h)).toEqual([]);
  });
});
