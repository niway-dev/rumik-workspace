import { formatBranchName } from "@rumik/domain/git";
import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { loadIssue } from "../convex/model/issues";
import { claimLease } from "../convex/model/leases";
import { hashToken } from "../convex/lib/tokens";
import { runAsAgent, seedAgent } from "./agentHelpers";
import { identityFor, newTest, seedWorkspace, type TestConvex } from "./helpers";

afterEach(() => {
  vi.useRealTimers();
});

type Json = Record<string, any>;
type Scope = "read" | "drafts:write" | "publish" | "lease";

async function call(t: TestConvex, name: string, key: string, body?: unknown) {
  const response = await t.fetch(`/agent/v1/${name}`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, text, json: (text === "" ? {} : JSON.parse(text)) as Json };
}

/** Olivia (owner), Bob (teams A and B) with an agent; statuses of team A by category. */
async function setup(
  opts: { scopes?: Scope[]; teamIds?: string[]; member?: "bob" | "alice" } = {},
) {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const delegator = opts.member === "alice" ? s.alice : s.bob;
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: delegator.memberId,
    ...(opts.scopes === undefined ? {} : { scopes: opts.scopes }),
    ...(opts.teamIds === undefined ? {} : { teamIds: opts.teamIds }),
  });
  const statuses = await t.run((ctx) =>
    ctx.db
      .query("statuses")
      .withIndex("by_ws_team", (q) => q.eq("workspaceId", s.workspaceId).eq("teamId", s.teamA))
      .collect(),
  );
  const statusOf = (category: string) => statuses.find((row) => row.category === category)!.id;
  const createIssue = async (
    teamId: string,
    title: string,
    extra: Record<string, unknown> = {},
  ) => {
    const issueId = newLogicalId();
    await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      teamId,
      title,
      ...extra,
    });
    const row = await t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
    return { issueId, key: `RMK-${row!.number}` };
  };
  return { t, s, w, olivia, agent, delegator, statusOf, createIssue };
}
type Setup = Awaited<ReturnType<typeof setup>>;

const TOKEN_HASH_FIELDS = ["tokenHash", "expireJobId", "keyHash"];
function expectNoSecrets(text: string, x: Setup) {
  for (const field of TOKEN_HASH_FIELDS) expect(text).not.toContain(field);
  expect(text).not.toContain(x.agent.key);
  expect(text).not.toContain(x.agent.keyHash);
}

describe("issues.list", () => {
  it("resolves teamKey, returns views with keys and no _id", async () => {
    const x = await setup();
    const a = await x.createIssue(x.s.teamA, "In A");
    await x.createIssue(x.s.teamB, "In B");
    const { status, json, text } = await call(x.t, "issues.list", x.agent.key, { teamKey: "TMA" });
    expect(status).toBe(200);
    expect(json.data.nextCursor).toBeNull();
    expect(json.data.issues).toHaveLength(1);
    expect(json.data.issues[0]).toMatchObject({ key: a.key, title: "In A", teamId: x.s.teamA });
    expect(json.data.issues[0]).not.toHaveProperty("_id");
    expectNoSecrets(text, x);
  });

  it("answers an unknown teamKey with 404", async () => {
    const x = await setup();
    const { status, json } = await call(x.t, "issues.list", x.agent.key, { teamKey: "NOPE" });
    expect(status).toBe(404);
    expect(json.error.code).toBe("NOT_FOUND");
  });

  it("filters by the category of each issue's status", async () => {
    const x = await setup();
    await x.createIssue(x.s.teamA, "Backlog one", { statusId: x.statusOf("backlog") });
    const started = await x.createIssue(x.s.teamA, "Started one", {
      statusId: x.statusOf("started"),
    });
    await x.createIssue(x.s.teamA, "Done one", { statusId: x.statusOf("completed") });
    const { json } = await call(x.t, "issues.list", x.agent.key, {
      teamKey: "TMA",
      statusCategory: "started",
    });
    expect(json.data.issues.map((issue: Json) => issue.key)).toEqual([started.key]);
  });

  it("filters by an exact status id and pages across cursors", async () => {
    const x = await setup();
    const backlog = x.statusOf("backlog");
    const started = x.statusOf("started");
    const target: string[] = [];
    for (let i = 0; i < 5; i++) {
      target.push((await x.createIssue(x.s.teamA, `Backlog ${i}`, { statusId: backlog })).key);
    }
    for (let i = 0; i < 2; i++) {
      await x.createIssue(x.s.teamA, `Started ${i}`, { statusId: started });
    }
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 6; page++) {
      const { status, json } = await call(x.t, "issues.list", x.agent.key, {
        teamKey: "TMA",
        statusId: backlog,
        limit: 2,
        ...(cursor === null ? {} : { cursor }),
      });
      expect(status).toBe(200);
      sizes.push(json.data.issues.length);
      seen.push(...json.data.issues.map((issue: Json) => issue.key));
      cursor = json.data.nextCursor;
      if (cursor === null) break;
    }
    expect(sizes).toEqual([2, 2, 1]);
    expect([...seen].sort()).toEqual([...target].sort());
    expect(new Set(seen).size).toBe(5);
  });

  it("refuses statusId with statusCategory, and a status id that is not the team's", async () => {
    const x = await setup();
    const both = await call(x.t, "issues.list", x.agent.key, {
      teamKey: "TMA",
      statusId: x.statusOf("backlog"),
      statusCategory: "backlog",
    });
    expect(both.status).toBe(400);
    expect(both.json.error).toMatchObject({ code: "VALIDATION", data: { field: "statusId" } });

    const otherTeamStatus = await x.t.run(async (ctx) => {
      const rows = await ctx.db
        .query("statuses")
        .withIndex("by_ws_team", (q) =>
          q.eq("workspaceId", x.s.workspaceId).eq("teamId", x.s.teamB),
        )
        .collect();
      return rows[0]!.id;
    });
    for (const statusId of [otherTeamStatus, "not-a-status"]) {
      const refused = await call(x.t, "issues.list", x.agent.key, { teamKey: "TMA", statusId });
      expect(refused.status, statusId).toBe(400);
      expect(refused.json.error).toMatchObject({ code: "VALIDATION", data: { field: "statusId" } });
    }
  });

  it("pages 3, 3 and 1 across cursors without duplicates or gaps", async () => {
    const x = await setup();
    const keys: string[] = [];
    for (let i = 0; i < 7; i++) keys.push((await x.createIssue(x.s.teamA, `Issue ${i}`)).key);
    const seen: string[] = [];
    const sizes: number[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 5; page++) {
      const { status, json } = await call(x.t, "issues.list", x.agent.key, {
        teamKey: "TMA",
        limit: 3,
        ...(cursor === null ? {} : { cursor }),
      });
      expect(status).toBe(200);
      sizes.push(json.data.issues.length);
      seen.push(...json.data.issues.map((issue: Json) => issue.key));
      cursor = json.data.nextCursor;
      if (cursor === null) break;
    }
    expect(sizes).toEqual([3, 3, 1]);
    expect(new Set(seen).size).toBe(7);
    expect([...seen].sort()).toEqual([...keys].sort());
  });

  it("ends with a null cursor when the last page is exactly full", async () => {
    const x = await setup();
    for (let i = 0; i < 4; i++) await x.createIssue(x.s.teamA, `Issue ${i}`);
    const first = await call(x.t, "issues.list", x.agent.key, { teamKey: "TMA", limit: 2 });
    const second = await call(x.t, "issues.list", x.agent.key, {
      teamKey: "TMA",
      limit: 2,
      cursor: first.json.data.nextCursor,
    });
    expect(second.json.data.issues).toHaveLength(2);
    expect(second.json.data.nextCursor).toBeNull();
  });

  it("keeps filling a page past rows the filter drops", async () => {
    const x = await setup();
    for (let i = 0; i < 5; i++) {
      await x.createIssue(x.s.teamA, `Backlog ${i}`, { statusId: x.statusOf("backlog") });
    }
    await x.createIssue(x.s.teamA, "Started", { statusId: x.statusOf("started") });
    const { json } = await call(x.t, "issues.list", x.agent.key, {
      teamKey: "TMA",
      statusCategory: "started",
      limit: 1,
    });
    expect(json.data.issues).toHaveLength(1);
    expect(json.data.nextCursor).toBeNull();
  });

  it("refuses limit 101 and 0 with 400 and a malformed cursor", async () => {
    const x = await setup();
    for (const limit of [101, 0, 1.5]) {
      const { status, json } = await call(x.t, "issues.list", x.agent.key, {
        teamKey: "TMA",
        limit,
      });
      expect(status, `limit ${limit}`).toBe(400);
      expect(json.error.code).toBe("VALIDATION");
    }
    const bad = await call(x.t, "issues.list", x.agent.key, { teamKey: "TMA", cursor: "!!" });
    expect(bad.status).toBe(400);
  });

  it("accepts limit 100", async () => {
    const x = await setup();
    const { status } = await call(x.t, "issues.list", x.agent.key, { teamKey: "TMA", limit: 100 });
    expect(status).toBe(200);
  });

  it("skips archived issues", async () => {
    const x = await setup();
    const keep = await x.createIssue(x.s.teamA, "Keep");
    const gone = await x.createIssue(x.s.teamA, "Gone");
    await x.olivia.mutation(api.issues.archiveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: gone.issueId,
    });
    const { json } = await call(x.t, "issues.list", x.agent.key, { teamKey: "TMA" });
    expect(json.data.issues.map((issue: Json) => issue.key)).toEqual([keep.key]);
  });

  it("refuses a key without the read scope with 403 reason scope", async () => {
    const x = await setup({ scopes: ["lease"] });
    const { status, json } = await call(x.t, "issues.list", x.agent.key, { teamKey: "TMA" });
    expect(status).toBe(403);
    expect(json.error.data).toMatchObject({ reason: "scope" });
  });
});

describe("issues.get", () => {
  it("returns the issue, no lease, no description and the branch name", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Fix the thing");
    const { status, json, text } = await call(x.t, "issues.get", x.agent.key, { key: issue.key });
    expect(status).toBe(200);
    expect(json.data.issue).toMatchObject({ key: issue.key, title: "Fix the thing" });
    expect(json.data.lease).toBeNull();
    expect(json.data.description).toBeNull();
    expect(json.data.branchName).toBe(
      formatBranchName({ key: issue.key, title: "Fix the thing", labelNames: [], teamKey: "TMA" }),
    );
    expectNoSecrets(text, x);
  });

  it("uses the workspace template and the label names for the branch name", async () => {
    const x = await setup();
    await x.olivia.mutation(api.workspaces.updateWorkspace, {
      ...x.w,
      branchNameTemplate: "{team}/{type}/{key}-{slug}",
    });
    const { labelId } = await x.olivia.mutation(api.labels.createLabel, {
      ...x.w,
      operationId: newLogicalId(),
      scopeKey: "ws",
      name: "Bug",
      color: "#aabbcc",
    });
    const issue = await x.createIssue(x.s.teamA, "Crash on save", { labelIds: [labelId] });
    const { json } = await call(x.t, "issues.get", x.agent.key, { key: issue.key });
    expect(json.data.branchName).toBe(
      formatBranchName({
        key: issue.key,
        title: "Crash on save",
        labelNames: ["Bug"],
        teamKey: "TMA",
        template: "{team}/{type}/{key}-{slug}",
      }),
    );
    expect(json.data.branchName.startsWith("tma/fix/")).toBe(true);
  });

  it("returns the description as ProseMirror JSON with its bodyRev", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "With body");
    const doc = {
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "Hello" }] }],
    };
    const save = (baseRev: number, content: unknown) =>
      x.olivia.mutation(api.bodies.saveBody, {
        ...x.w,
        operationId: newLogicalId(),
        rootKind: "issue",
        rootId: issue.issueId,
        baseRev,
        content,
      });
    await save(0, { type: "doc", content: [] });
    await save(1, doc);
    const { json } = await call(x.t, "issues.get", x.agent.key, { key: issue.key });
    expect(json.data.description).toEqual({ doc, bodyRev: 2 });
  });

  it("returns the live lease holder and never its secrets", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Leased");
    await runAsAgent(x.t, x.agent.keyHash, async (ctx) =>
      claimLease(ctx, ctx.access, {
        issue: await loadIssue(ctx, ctx.access, issue.issueId),
        operationId: newLogicalId(),
        tokenHash: await hashToken("a-lease-token"),
      }),
    );
    const { json, text } = await call(x.t, "issues.get", x.agent.key, { key: issue.key });
    expect(json.data.lease).toMatchObject({
      issueId: issue.issueId,
      holder: { agentId: x.agent.agentId, onBehalfOfMemberId: x.delegator.memberId },
    });
    expectNoSecrets(text, x);
    expect(text).not.toContain(await hashToken("a-lease-token"));
  });

  it("returns a null lease once the holder expired", async () => {
    const x = await setup();
    const issue = await x.createIssue(x.s.teamA, "Expiring");
    await runAsAgent(x.t, x.agent.keyHash, async (ctx) =>
      claimLease(ctx, ctx.access, {
        issue: await loadIssue(ctx, ctx.access, issue.issueId),
        operationId: newLogicalId(),
        tokenHash: await hashToken("a-lease-token"),
      }),
    );
    await x.t.run(async (ctx) => {
      const row = await ctx.db.query("issueLeases").first();
      await ctx.db.patch(row!._id, { holder: { ...row!.holder!, expiresAt: Date.now() - 1000 } });
    });
    const { json } = await call(x.t, "issues.get", x.agent.key, { key: issue.key });
    expect(json.data.lease).toBeNull();
  });

  it("answers an unknown or malformed key with 404", async () => {
    const x = await setup();
    for (const key of ["RMK-9999", "nonsense"]) {
      const { status, json } = await call(x.t, "issues.get", x.agent.key, { key });
      expect(status, key).toBe(404);
      expect(json.error.code).toBe("NOT_FOUND");
    }
  });

  it("refuses a key without the read scope with 403 reason scope", async () => {
    const x = await setup({ scopes: ["lease"] });
    const issue = await x.createIssue(x.s.teamA, "Scoped");
    const { status, json } = await call(x.t, "issues.get", x.agent.key, { key: issue.key });
    expect(status).toBe(403);
    expect(json.error.data).toMatchObject({ reason: "scope" });
  });
});

describe("AC10: reads follow the delegator's current teams", () => {
  it("refuses team B reads after the delegator leaves B, and still reads A", async () => {
    const x = await setup();
    const inA = await x.createIssue(x.s.teamA, "In A");
    const inB = await x.createIssue(x.s.teamB, "In B");
    expect((await call(x.t, "issues.list", x.agent.key, { teamKey: "TMB" })).status).toBe(200);
    expect((await call(x.t, "issues.get", x.agent.key, { key: inB.key })).status).toBe(200);

    await x.olivia.mutation(api.teams.removeTeamMember, {
      ...x.w,
      teamId: x.s.teamB,
      memberId: x.delegator.memberId,
    });

    const list = await call(x.t, "issues.list", x.agent.key, { teamKey: "TMB" });
    expect([403, 404]).toContain(list.status);
    const get = await call(x.t, "issues.get", x.agent.key, { key: inB.key });
    expect([403, 404]).toContain(get.status);
    expect(get.text).not.toContain("In B");
    expect((await call(x.t, "issues.list", x.agent.key, { teamKey: "TMA" })).status).toBe(200);
    const getA = await call(x.t, "issues.get", x.agent.key, { key: inA.key });
    expect(getA.status).toBe(200);
  });

  it("keeps a key with teamIds [A] out of team B though the delegator is in B", async () => {
    const x = await setup();
    const inB = await x.createIssue(x.s.teamB, "In B");
    const narrow = await seedAgent(x.t, {
      workspaceId: x.s.workspaceId,
      memberId: x.delegator.memberId,
      teamIds: [x.s.teamA],
      scopes: ["read", "lease"],
    });
    const list = await call(x.t, "issues.list", narrow.key, { teamKey: "TMB" });
    expect([403, 404]).toContain(list.status);
    const listByStatus = await call(x.t, "issues.list", narrow.key, {
      teamKey: "TMB",
      statusId: await statusIdOfTeam(x.t, x.s.workspaceId, x.s.teamB, "backlog"),
    });
    expect(listByStatus.status).toBe(404);
    expect(listByStatus.json.error.code).toBe("NOT_FOUND");
    const get = await call(x.t, "issues.get", narrow.key, { key: inB.key });
    expect([403, 404]).toContain(get.status);
    expect((await call(x.t, "issues.list", narrow.key, { teamKey: "TMA" })).status).toBe(200);
  });

  it("answers a key of another workspace with NOT_FOUND from a status-filtered list and writes nothing", async () => {
    const x = await setup();
    const inA = await x.createIssue(x.s.teamA, "In A");
    const identity = identityFor("zoe@example.com");
    const zoe = x.t.withIdentity(identity);
    const { workspaceId } = await zoe.mutation(api.workspaces.createWorkspace, {
      name: "Other Studio",
      slug: "other-studio",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Zoe",
      firstTeam: { name: "Other Team", key: "OTA" },
    });
    const memberId = await x.t.run(async (ctx) => {
      const member = await ctx.db
        .query("members")
        .withIndex("by_ws_user", (q) =>
          q.eq("workspaceId", workspaceId).eq("userId", identity.tokenIdentifier),
        )
        .first();
      return member!.id;
    });
    const otherAgent = await seedAgent(x.t, {
      workspaceId,
      memberId,
      scopes: ["read", "lease"],
    });
    const before = await x.t.run((ctx) => ctx.db.query("operations").collect());
    const list = await call(x.t, "issues.list", otherAgent.key, {
      teamKey: "TMA",
      statusId: await statusIdOfTeam(x.t, x.s.workspaceId, x.s.teamA, "backlog"),
    });
    expect(list.status).toBe(404);
    expect(list.json.error.code).toBe("NOT_FOUND");
    expect(list.text).not.toContain(inA.key);
    expect(await x.t.run((ctx) => ctx.db.query("operations").collect())).toEqual(before);
  });
});

async function statusIdOfTeam(
  t: TestConvex,
  workspaceId: string,
  teamId: string,
  category: string,
): Promise<string> {
  return await t.run(async (ctx) => {
    const rows = await ctx.db
      .query("statuses")
      .withIndex("by_ws_team", (q) => q.eq("workspaceId", workspaceId).eq("teamId", teamId))
      .collect();
    return rows.find((row) => row.category === category)!.id;
  });
}

describe("AC20: no Markdown conversion in the Convex package", () => {
  const sources = import.meta.glob("../convex/**/*.ts", {
    query: "?raw",
    import: "default",
    eager: true,
  }) as Record<string, string>;

  // The server may import the pure editor schema (`@rumik/markdown/schema`, Tiptap only, layer 7.0,
  // to materialize OT documents), the dependency-free link extractor (`@rumik/markdown/links`,
  // layer 7.1, to rebuild `docLinks`), the dependency-free tag grammar (`@rumik/markdown/tags`,
  // to project `docs.inlineTags`) and the dependency-free mention helper (`@rumik/markdown/mentions`,
  // to neutralize stored mention labels) and the dependency-free attachment reference extractor
  // (`@rumik/markdown/attachments`, layer 4, so claims, orphaning and the draft refusal read an
  // image and a file block through one function). Any other subpath, the package root included, is the
  // Markdown conversion and stays out.
  const allowedImport = /@rumik\/markdown\/(?:schema|links|tags|mentions|attachments)(?=["'])/g;

  it("imports only the schema, links, tags, mentions and attachments entries of @rumik/markdown from sources under convex/", () => {
    const offenders = Object.entries(sources)
      .filter(([, source]) => source.replace(allowedImport, "").includes("@rumik/markdown"))
      .map(([file]) => file);
    expect(offenders).toEqual([]);
  });
});
