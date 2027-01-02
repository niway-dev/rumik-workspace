import { makeFunctionReference } from "convex/server";
import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import http from "../convex/http";
import { AGENT_ROUTES } from "../convex/lib/agentRoutes";
import { OPS_ROUTES } from "../convex/lib/opsRoutes";
import { DOC_ROOT_CASES, PUBLIC_WRITE_CASES, rows, type PublicCase } from "./crossTeamCases";
import {
  AGENT_INTRUDERS,
  AGENT_VECTORS,
  agentIntruder,
  KEY_ATTACKERS,
  legitAgent,
  postAgent,
  ROUTE_CASES,
} from "./crossTeamRoutes";
import { INTRUDERS, intruder, VECTORS, VIEW_GRANT_TARGETS } from "./crossTeamVectors";
import {
  ATTACKERS,
  changesBetween,
  describeChanges,
  isTeamARow,
  outcomeOf,
  seedWorld,
  snapshot,
  touches,
  type Actor,
  type Attacker,
  type Change,
  type World,
} from "./crossTeamWorld";

// Every public write gets a case here: docs/features/workspace-and-teams.md

type Registered = { isPublic?: boolean; isMutation?: boolean; isAction?: boolean };

const sources = import.meta.glob<Record<string, unknown>>(
  [
    "../convex/**/*.{js,mjs,cjs,ts,tsx,mts,cts,jsx}",
    "!../convex/_generated/**",
    "!../convex/convex.config.ts",
  ],
  { eager: true },
);

const publicWrites = new Map<string, "mutation" | "action">();
for (const [path, exported] of Object.entries(sources)) {
  const moduleName = path.replace(/^\.\.\/convex\//, "").replace(/\.[a-z]+$/, "");
  for (const [name, value] of Object.entries(exported)) {
    const fn = value as Registered;
    if (typeof value !== "function" || fn.isPublic !== true) continue;
    if (fn.isMutation === true) publicWrites.set(`${moduleName}:${name}`, "mutation");
    if (fn.isAction === true) publicWrites.set(`${moduleName}:${name}`, "action");
  }
}

const AUTHORIZATION = ["FORBIDDEN", "NOT_FOUND"];
const EXPECTED_CODES: Record<Attacker, readonly string[]> = {
  anonymous: ["UNAUTHENTICATED"],
  outsider: ["FORBIDDEN"],
  otherOwnerInVictim: ["FORBIDDEN"],
  otherOwnerSmuggling: AUTHORIZATION,
  teamBMember: AUTHORIZATION,
  teamBLead: AUTHORIZATION,
  suspended: ["MEMBER_REVOKED"],
  removed: ["MEMBER_REVOKED"],
  formerMember: [...AUTHORIZATION, "ACCESS_LOST"],
};

const tablesOf = (changes: Change[]) => changes.map((c) => `${c.kind} ${c.table}`).join(", ");

const callerOf = (attacker: Attacker): Actor => {
  if (attacker === "otherOwnerInVictim" || attacker === "otherOwnerSmuggling") return "otherOwner";
  return attacker === "formerMember" ? "alice" : attacker;
};

async function leaveTeamA(w: World) {
  await w.as.olivia.mutation(api.teams.removeTeamMember, {
    workspaceId: w.workspaceId,
    teamId: w.teamA,
    memberId: w.members.alice,
  });
}

const ALL_CASES: Record<string, PublicCase> = { ...PUBLIC_WRITE_CASES, ...DOC_ROOT_CASES };

function invoke(w: World, actor: Actor, name: string, args: Record<string, unknown>) {
  const caller = w.as[actor];
  const key = name.split(" ")[0]!;
  return publicWrites.get(key) === "action"
    ? caller.action(makeFunctionReference<"action">(key), args)
    : caller.mutation(makeFunctionReference<"mutation">(key), args);
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("CONVEX_SITE_URL", "https://deployment.convex.site");
  vi.stubEnv("BETTER_AUTH_SECRET", "test-auth-secret-0123456789abcdef");
  vi.stubEnv("GITHUB_APP_ID", "12345");
  vi.stubEnv("GITHUB_APP_SLUG", "rumik-test");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", "not-a-real-key");
  vi.stubEnv("GITHUB_APP_WEBHOOK_SECRET", "whsec");
  vi.stubEnv("GITHUB_APP_CLIENT_ID", "Iv1.test");
  vi.stubEnv("GITHUB_APP_CLIENT_SECRET", "secret");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("cross-team write matrix: completeness", () => {
  it("has exactly one case per public mutation and action", () => {
    const cases = Object.keys(PUBLIC_WRITE_CASES).sort();
    expect(cases).toEqual([...publicWrites.keys()].sort());
  });

  it("gives a reason for every call an outsider may make", () => {
    for (const [key, testCase] of Object.entries(PUBLIC_WRITE_CASES)) {
      for (const allowance of Object.values(testCase.allowed ?? {})) {
        expect(allowance.reason.trim(), key).not.toBe("");
      }
    }
  });
});

async function expectDenied(w: World, key: string, testCase: PublicCase, attacker: Attacker) {
  const args = await testCase.args(w);
  const sent =
    attacker === "otherOwnerSmuggling" ? { ...args, workspaceId: w.otherWorkspaceId } : args;
  const watched = testCase.observe;
  const seen = await watched?.(w, args);
  if (attacker === "formerMember") await leaveTeamA(w);
  const before = await snapshot(w.t);
  const outcome = await outcomeOf(() => invoke(w, callerOf(attacker), key, sent));
  if (watched !== undefined) {
    const now = await watched(w, args, attacker === "formerMember" ? "olivia" : "alice");
    if (testCase.allowed?.[attacker]?.changesObserved === true) expect(now).not.toEqual(seen);
    else expect(now, "the victim's live state changed").toEqual(seen);
  }
  const changes = changesBetween(before, await snapshot(w.t));
  const allowance = testCase.allowed?.[attacker];

  if (allowance === undefined) {
    const extra = testCase.codes?.[attacker]?.codes ?? [];
    expect(outcome, "the call must be rejected").toMatchObject({ ok: false });
    expect(describeChanges(changes), `a denied call wrote: ${tablesOf(changes)}`).toEqual([]);
    if (!outcome.ok) {
      expect([...EXPECTED_CODES[attacker], ...extra], outcome.detail).toContain(outcome.code);
    }
    return;
  }

  expect(outcome, allowance.reason).toMatchObject({ ok: true });
  const unexpected = changes.filter((change) => !allowance.writes.includes(change.table));
  expect(
    describeChanges(unexpected),
    `wrote outside the declared tables: ${tablesOf(unexpected)}`,
  ).toEqual([]);
  const foreign = changes.filter(
    (change) =>
      (change.table !== "teamJoinRequests" && touches(change, (row) => isTeamARow(w, row))) ||
      (callerOf(attacker) === "otherOwner" &&
        touches(change, (row) => row.workspaceId === w.workspaceId)),
  );
  expect(describeChanges(foreign), "changed a victim row").toEqual([]);
}

describe.each(Object.entries(ALL_CASES))("%s", (key, testCase) => {
  it("lets the legitimate caller through with these args", async () => {
    const w = await seedWorld();
    const args = await testCase.args(w);
    const seen = await testCase.observe?.(w, args);
    const before = await snapshot(w.t);
    const outcome = await outcomeOf(() => invoke(w, testCase.as, key, args));
    expect(outcome, outcome.ok ? "" : outcome.detail).toMatchObject({ ok: true });
    if (testCase.observe === undefined) {
      expect(changesBetween(before, await snapshot(w.t)).length).toBeGreaterThan(0);
    } else {
      expect(await testCase.observe(w, args)).not.toEqual(seen);
    }
  });

  it.each(ATTACKERS.filter((a) => !(testCase.identityOnly && a === "otherOwnerSmuggling")))(
    "%s",
    async (attacker) => {
      await expectDenied(await seedWorld(), key, testCase, attacker);
    },
  );
});

async function insertViewGrant(w: World, docId: string) {
  await w.t.run(async (ctx) => {
    const doc = (await ctx.db
      .query("docs")
      .withIndex("by_logical_id", (q) => q.eq("id", docId))
      .first())!;
    await ctx.db.insert("docGrants", {
      id: newLogicalId(),
      workspaceId: w.workspaceId,
      scopeKey: `team:${w.teamB}`,
      rev: 1,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      createdBy: { kind: "member", id: w.members.olivia },
      docId,
      sourceTeamId: w.teamA,
      sourceScopeKey: doc.scopeKey,
      granteeTeamId: w.teamB,
      role: "view",
      grantedByMemberId: w.members.olivia,
      docNumber: doc.number,
      docTitle: doc.title,
      docSlug: doc.slug,
      docStatus: doc.status,
    });
  });
}

describe.each(VIEW_GRANT_TARGETS)("a view grant on the doc: %s", (key) => {
  it.each(["teamBMember", "teamBLead"] as const)("%s still cannot write", async (actor) => {
    const w = await seedWorld();
    const testCase = ALL_CASES[key]!;
    const args = await testCase.args(w);
    const { docId, rootId } = args as { docId?: string; rootId?: string };
    await insertViewGrant(w, (docId ?? rootId)!);
    const before = await snapshot(w.t);
    const outcome = await outcomeOf(() => invoke(w, actor, key, args));
    const changes = changesBetween(before, await snapshot(w.t));
    expect(outcome, "a view grantee wrote").toMatchObject({ ok: false });
    expect(describeChanges(changes), `a denied call wrote: ${tablesOf(changes)}`).toEqual([]);
    if (!outcome.ok) expect(AUTHORIZATION, outcome.detail).toContain(outcome.code);
  });
});

describe.each(Object.entries(VECTORS))("own rows pointed at team A: %s", (_name, vector) => {
  it.each(vector.only ?? INTRUDERS)("%s", async (name) => {
    const w = await seedWorld();
    const me = intruder(w, name);
    const first = await vector.call(w, me);
    const start = await snapshot(w.t);
    let before = start;
    let outcome = await outcomeOf(() => invoke(w, name, first.fn, first.args));
    if (first.next !== undefined && outcome.ok) {
      before = await snapshot(w.t);
      outcome = await outcomeOf(() => invoke(w, name, first.next!.fn, first.next!.args));
    }
    const after = await snapshot(w.t);
    const changes = changesBetween(before, after);
    const foreign = changesBetween(start, after).filter(
      (change) =>
        touches(change, (row) => isTeamARow(w, row)) ||
        (name === "otherOwner" && touches(change, (row) => row.workspaceId === w.workspaceId)),
    );
    expect(describeChanges(foreign), `touched team A: ${tablesOf(foreign)}`).toEqual([]);
    const reason = vector.lands?.[name];
    if (reason === undefined) {
      expect(outcome, `accepted and wrote: ${tablesOf(changes)}`).toMatchObject({ ok: false });
      expect(describeChanges(changes), `a denied call wrote: ${tablesOf(changes)}`).toEqual([]);
    } else {
      expect(outcome, reason).toMatchObject({ ok: true });
    }
    if (!outcome.ok) expect(outcome.code, outcome.detail).not.toBe("not-an-app-error");
  });
});

const writeRoutes = AGENT_ROUTES.filter((route) => route.scope !== "read" && route.scope !== "any");

it("has a cross-team case for every agent write route, and no stale one", () => {
  expect(Object.keys(ROUTE_CASES).sort()).toEqual(writeRoutes.map((route) => route.name).sort());
});

describe.each(Object.entries(ROUTE_CASES))("agent route %s", (route, routeCase) => {
  async function seeded() {
    const w = await seedWorld();
    const legit = await legitAgent(w, routeCase.delegator, { allTeams: routeCase.allTeams });
    return { w, legit, body: await routeCase.body(w, legit) };
  }

  it("accepts the legitimate key", async () => {
    const { w, legit, body } = await seeded();
    const before = await snapshot(w.t);
    const result = await postAgent(w, route, legit.key, body);
    expect(result.status, result.text).toBe(200);
    expect(changesBetween(before, await snapshot(w.t))).not.toEqual([]);
  });

  const attackers = Object.entries(KEY_ATTACKERS).filter(
    ([name]) => !routeCase.notAttackers?.includes(name),
  );
  it.each(attackers)("refuses %s", async (_name, attacker) => {
    const { w, legit, body } = await seeded();
    const key = await attacker.key(w, legit);
    const before = await snapshot(w.t);
    const result = await postAgent(w, route, key, body);
    const changes = changesBetween(before, await snapshot(w.t));
    expect(result.status, result.text).toBeGreaterThanOrEqual(400);
    expect(describeChanges(changes), `a refused request wrote: ${tablesOf(changes)}`).toEqual([]);
    expect(attacker.codes, result.text).toContain(result.code);
  });
});

describe.each(Object.entries(AGENT_VECTORS))("own key pointed at team A: %s", (_name, vector) => {
  it.each(AGENT_INTRUDERS)("%s", async (name) => {
    const w = await seedWorld();
    const me = await agentIntruder(w, name);
    const first = await vector(w, me);
    const start = await snapshot(w.t);
    let before = start;
    let result = await postAgent(w, first.route, me.key, first.body);
    if (first.next !== undefined && result.status === 200) {
      before = await snapshot(w.t);
      result = await postAgent(w, first.next.route, me.key, first.next.body);
    }
    const after = await snapshot(w.t);
    const changes = changesBetween(before, after);
    const foreign = changesBetween(start, after).filter(
      (change) =>
        touches(change, (row) => isTeamARow(w, row)) ||
        (name === "otherWorkspaceKey" &&
          touches(change, (row) => row.workspaceId === w.workspaceId)),
    );
    expect(describeChanges(foreign), `touched team A: ${tablesOf(foreign)}`).toEqual([]);
    expect(result.status, result.text).toBeGreaterThanOrEqual(400);
    expect(result.status, result.text).toBeLessThan(500);
    expect(describeChanges(changes), `a refused request wrote: ${tablesOf(changes)}`).toEqual([]);
  });
});

it("stamps no function both internal and public", () => {
  const both: string[] = [];
  let internals = 0;
  for (const [path, exported] of Object.entries(sources)) {
    for (const [name, value] of Object.entries(exported)) {
      const stamped = value as (Registered & { isInternal?: boolean }) | undefined;
      if (stamped?.isInternal !== true) continue;
      internals += 1;
      if (stamped.isPublic === true) both.push(`${path}:${name}`);
    }
  }
  expect(internals).toBeGreaterThan(0);
  expect(both).toEqual([]);
});

const HTTP_FAMILIES: Record<string, string> = {
  "/agent/v1/": "the agent route matrix above",
  "/webhooks/github": "below",
  "/integrations/github/": "below",
  "/ops/v1/": "below",
  "/files/v1/": "below",
  "/api/admin-kit/":
    "the operator waitlist: its tables live in the adminKit component, no team data (adminKitRoutes.test.ts)",
  "/api/auth/": "Better Auth's own sign-up, sign-in and email routes: no team data",
  "/auth/desktop/": "relays a one-time token to the app; no database access",
  "/.well-known/": "read-only public metadata",
};

it("has every HTTP route in a known family", () => {
  const unknown = http
    .getRoutes()
    .map(([path]) => path)
    .filter((path) => !Object.keys(HTTP_FAMILIES).some((family) => path.startsWith(family)));
  expect(unknown).toEqual([]);
});

const OPS_SECRET = "ops-secret-".padEnd(40, "x");

async function signature(body: string, secret: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
  return `sha256=${Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

describe("other HTTP routes: a stranger writes nothing", () => {
  const webhookBody = JSON.stringify({
    action: "opened",
    installation: { id: 1001 },
    repository: { id: 42 },
    pull_request: { number: 7 },
  });
  const deliver = (w: World, secret: string | null) => async () =>
    await w.t.fetch("/webhooks/github", {
      method: "POST",
      headers: {
        "x-github-event": "pull_request",
        "x-github-delivery": "delivery-1",
        ...(secret === null ? {} : { "x-hub-signature-256": await signature(webhookBody, secret) }),
      },
      body: webhookBody,
    });

  async function unchanged(w: World, request: () => Promise<Response>) {
    const before = await snapshot(w.t);
    const response = await request();
    const changes = changesBetween(before, await snapshot(w.t));
    expect(describeChanges(changes), `the request wrote: ${tablesOf(changes)}`).toEqual([]);
    return response.status;
  }

  it("refuses a webhook without a valid signature", async () => {
    const w = await seedWorld();
    expect([400, 401]).toContain(await unchanged(w, deliver(w, null)));
    expect(await unchanged(w, deliver(w, "not-the-secret"))).toBe(401);
    expect((await deliver(w, "whsec")()).status).toBe(200);
  });

  it.each(["/integrations/github/manifest/callback", "/integrations/github/oauth/callback"])(
    "%s writes nothing for a forged state",
    async (path) => {
      const w = await seedWorld();
      const query = "code=forged&state=forged&installation_id=1001&setup_action=install";
      await unchanged(w, () => w.t.fetch(`${path}?${query}`, { method: "GET" }));
      await unchanged(w, () => w.t.fetch(path, { method: "GET" }));
    },
  );

  it.each(OPS_ROUTES.map((route) => route.name))(
    "ops %s refuses a caller without the operator secret",
    async (name) => {
      vi.stubEnv("OPS_API_SECRET", OPS_SECRET);
      const w = await seedWorld();
      for (const authorization of [null, "Bearer wrong", `Bearer ${OPS_SECRET}x`]) {
        const status = await unchanged(w, () =>
          w.t.fetch(`/ops/v1/${name}`, {
            method: "POST",
            headers: authorization === null ? {} : { authorization },
            body: JSON.stringify({ email: "x@example.com", workspaceSlug: "rumik" }),
          }),
        );
        expect(status).toBe(401);
      }
    },
  );

  it("refuses a file URL without a valid signature", async () => {
    const w = await seedWorld();
    const { attachmentId } = await rows.upload(w);
    for (const query of ["", "?exp=9999999999&sig=forged"]) {
      const status = await unchanged(w, () =>
        w.t.fetch(`/files/v1/${attachmentId}${query}`, { method: "GET" }),
      );
      expect(status).toBeGreaterThanOrEqual(400);
    }
  });
});
