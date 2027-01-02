import { PEOPLE_NOTICE_VERSION, PEOPLE_RETENTION_DAYS } from "@rumik/domain/people";
import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../convex/_generated/api";
import type { Id } from "../convex/_generated/dataModel";
import { AGENT_ROUTES } from "../convex/lib/agentRoutes";
import {
  ASSIGN_BATCH,
  ASSIGN_SCAN,
  PEOPLE_LINK_BUDGET,
  PEOPLE_PAGE,
} from "../convex/model/agentImport";
import { seedAgent } from "./agentHelpers";
import { allRows, drain, newDeletionTest } from "./deletionWorld";
import { seedWorkspace } from "./helpers";

// See docs/features/linear-importer.md.

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

type Json = Record<string, any>;
type Scope =
  | "read"
  | "drafts:write"
  | "publish"
  | "lease"
  | "workflow:write"
  | "structure:write"
  | "people:import";
const ALL: Scope[] = ["read", "drafts:write", "publish", "people:import"];
const DAY_MS = 24 * 60 * 60 * 1000;

const NADIA = { externalId: "user-nadia", name: "Nadia Orrin", email: "nadia@outside.example" };
const TEO = { externalId: "user-teo", name: "Teo Vail", email: "teo@outside.example" };
const EMAILS = [NADIA.email, TEO.email];

async function setup() {
  const t = newDeletionTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const responses: string[] = [];
  const keyFor = async (
    memberId: string,
    scopes: Scope[] = ALL,
    extra: { teamIds?: string[]; peopleNoticeVersion?: string } = {},
  ) => (await seedAgent(t, { workspaceId: s.workspaceId, memberId, scopes, ...extra })).key;
  const call = async (name: string, key: string, body: Json) => {
    const response = await t.fetch(`/agent/v1/${name}`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    responses.push(text);
    const parsed = (text === "" ? {} : JSON.parse(text)) as Json;
    return { status: response.status, data: parsed.data as Json, error: parsed.error as Json };
  };
  const key = await keyFor(s.olivia.memberId);
  const issue = async (title: string, teamKey = "TMA") => {
    const issueId = newLogicalId();
    const created = await call("issues.create", key, {
      operationId: newLogicalId(),
      issueId,
      teamKey,
      title,
    });
    expect(created.status).toBe(200);
    return { issueId, key: created.data.key as string };
  };
  const origin = (issueId: string, person?: { externalId: string }) => ({
    issueId,
    externalId: `ext-${issueId}`,
    identifier: "ENG-1",
    url: "https://linear.app/invented/issue/ENG-1/a-title",
    originalCreatedAt: 1_700_000_000_000,
    ...(person === undefined ? {} : { personExternalId: person.externalId }),
  });
  const record = (
    withKey: string,
    issues: Json[],
    people?: Json[],
    extra: Json = {},
    teamKey = "TMA",
  ) =>
    call("import.record", withKey, {
      operationId: newLogicalId(),
      teamKey,
      importSource: "linear",
      issues,
      ...(people === undefined ? {} : { people }),
      ...extra,
    });
  const people = async (teamKey = "TMA", withKey = key) =>
    await call("import.people", withKey, { teamKey });
  const assign = (personId: string, memberId: string, withKey = key, teamKey = "TMA") =>
    call("import.assign", withKey, {
      operationId: newLogicalId(),
      teamKey,
      personId,
      memberId,
    });
  const forget = (personId?: string, withKey = key, teamKey = "TMA") =>
    call("import.forget", withKey, {
      operationId: newLogicalId(),
      teamKey,
      ...(personId === undefined ? {} : { personId }),
    });
  const storedPeople = () => t.run((ctx) => ctx.db.query("importedPeople").collect());
  const storedIssues = () => t.run((ctx) => ctx.db.query("importedIssues").collect());
  const issueRow = (issueId: string) =>
    t.run((ctx) =>
      ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first(),
    );
  const bothTeams = async () => {
    const inA = await issue("In team A");
    const inB = await issue("In team B", "TMB");
    expect((await record(key, [origin(inA.issueId, NADIA)], [NADIA])).status).toBe(200);
    expect((await record(key, [origin(inB.issueId, TEO)], [TEO], {}, "TMB")).status).toBe(200);
    const rows = await storedPeople();
    const idOf = (externalId: string) => rows.find((row) => row.externalId === externalId)!.id;
    return { inA, inB, nadiaId: idOf(NADIA.externalId), teoId: idOf(TEO.externalId) };
  };
  return {
    t,
    s,
    w,
    olivia,
    responses,
    key,
    keyFor,
    call,
    issue,
    origin,
    record,
    people,
    assign,
    forget,
    storedPeople,
    storedIssues,
    issueRow,
    bothTeams,
  };
}

const refused = (reason?: string) => ({
  status: 403,
  error: { code: "FORBIDDEN", ...(reason === undefined ? {} : { data: { reason } }) },
});

describe("consent: people are stored only with people:import, the current notice and an admin", () => {
  const cases = [
    {
      name: "a key without people:import",
      reason: "scope",
      keyFor: (x: Awaited<ReturnType<typeof setup>>) =>
        x.keyFor(x.s.olivia.memberId, ["read", "drafts:write", "publish"]),
    },
    {
      name: "a key whose delegator is not an owner or admin",
      reason: "role",
      keyFor: (x: Awaited<ReturnType<typeof setup>>) => x.keyFor(x.s.alice.memberId),
    },
    {
      name: "a key that accepted an older notice",
      reason: "notice",
      keyFor: (x: Awaited<ReturnType<typeof setup>>) =>
        x.keyFor(x.s.olivia.memberId, ALL, { peopleNoticeVersion: "2020-01-01" }),
    },
  ];

  it.each(cases)("refuses $name and stores no row of the call", async ({ reason, keyFor }) => {
    const x = await setup();
    const { issueId } = await x.issue("Imported");
    const result = await x.record(await keyFor(x), [x.origin(issueId, NADIA)], [NADIA]);
    expect(result).toMatchObject(refused(reason));
    expect(await x.storedPeople()).toEqual([]);
    expect(await x.storedIssues()).toEqual([]);
  });

  it("checks the delegator's role at call time, after the key was minted", async () => {
    const x = await setup();
    const { issueId } = await x.issue("Imported");
    const carol = await x.keyFor(x.s.carol.memberId);
    await x.t.run(async (ctx) => {
      const member = await ctx.db
        .query("members")
        .withIndex("by_logical_id", (q) => q.eq("id", x.s.carol.memberId))
        .first();
      await ctx.db.patch(member!._id, { role: "member" });
    });
    const result = await x.record(carol, [x.origin(issueId, NADIA)], [NADIA]);
    expect(result.status).toBe(403);
    expect(await x.storedIssues()).toEqual([]);
  });

  it("records origins without people with publish alone, also for a member's key", async () => {
    const x = await setup();
    const { issueId } = await x.issue("Imported");
    const key = await x.keyFor(x.s.alice.memberId, ["read", "publish"]);
    expect(await x.record(key, [x.origin(issueId)])).toMatchObject({
      status: 200,
      data: { recorded: 1, people: 0 },
    });
    expect(await x.storedIssues()).toMatchObject([{ issueId, teamId: x.s.teamA }]);
    expect(await x.storedPeople()).toEqual([]);
  });

  it("stores who accepted, which notice and a term of 12 months that a second run keeps", async () => {
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 2), toFake: ["Date"] });
    const x = await setup();
    const { issueId } = await x.issue("Imported");
    const send = () =>
      x.record(
        x.key,
        [x.origin(issueId, NADIA)],
        [{ ...NADIA, email: "  Nadia@Outside.Example " }],
      );
    expect((await send()).status).toBe(200);
    const [first] = await x.storedPeople();
    expect(first).toMatchObject({
      email: NADIA.email,
      noticeVersion: PEOPLE_NOTICE_VERSION,
      actor: { kind: "agent" },
      onBehalfOf: { kind: "member", id: x.s.olivia.memberId },
    });
    expect(first!.createdAt).toBeGreaterThanOrEqual(Date.UTC(2027, 0, 2));
    expect(first!.expiresAt - first!.createdAt).toBe(PEOPLE_RETENTION_DAYS * DAY_MS);
    vi.setSystemTime(Date.now() + 100 * DAY_MS);
    expect((await send()).status).toBe(200);
    expect(await x.storedPeople()).toMatchObject([
      { id: first!.id, createdAt: first!.createdAt, expiresAt: first!.expiresAt },
    ]);
  });

  it("refuses a person no issue of the call names, and a name that is not in people", async () => {
    const x = await setup();
    const { issueId } = await x.issue("Imported");
    expect((await x.record(x.key, [x.origin(issueId)], [NADIA])).status).toBe(400);
    expect((await x.record(x.key, [x.origin(issueId, NADIA)])).status).toBe(400);
    expect(await x.storedIssues()).toEqual([]);
    expect(await x.storedPeople()).toEqual([]);
  });

  it("refuses the whole call for one issue outside the key, with its index", async () => {
    const x = await setup();
    const inA = await x.issue("In team A");
    const inB = await x.issue("In team B", "TMB");
    const limited = await x.keyFor(x.s.olivia.memberId, ALL, { teamIds: [x.s.teamA] });
    const result = await x.record(
      limited,
      [x.origin(inA.issueId, NADIA), x.origin(inB.issueId)],
      [NADIA],
    );
    expect(result).toMatchObject({
      status: 404,
      error: { code: "NOT_FOUND", data: { field: "issues[1].issueId" } },
    });
    expect(await x.storedIssues()).toEqual([]);
    expect(await x.storedPeople()).toEqual([]);
  });

  it("takes at most 50 issues a call", async () => {
    const x = await setup();
    const many = Array.from({ length: 51 }, () => x.origin(newLogicalId()));
    expect(await x.record(x.key, many)).toMatchObject({
      status: 400,
      error: { data: { field: "issues" } },
    });
  });
});

describe("an agent cannot give itself the scope", () => {
  it("has no /agent/v1 route that creates an agent or a key", () => {
    const models = AGENT_ROUTES.flatMap((route) => route.models);
    expect(models.filter((name) => name.startsWith("model/agents:"))).toEqual([]);
  });

  it("refuses an agent key on the member functions, which need a signed-in session", async () => {
    const x = await setup();
    const { agentId } = await x.olivia.mutation(api.agents.createAgent, { ...x.w, name: "Imp" });
    const args = {
      ...x.w,
      agentId,
      scopes: ["people:import" as const],
      peopleNoticeVersion: PEOPLE_NOTICE_VERSION,
    };
    await expect(x.t.mutation(api.agents.mintAgentKey, args)).rejects.toThrow(/UNAUTHENTICATED/);
    const overAgentRoutes = await x.t.fetch("/agent/v1/agents.mintAgentKey", {
      method: "POST",
      headers: { authorization: `Bearer ${x.key}` },
      body: JSON.stringify(args),
    });
    expect(overAgentRoutes.status).toBe(404);
    const keys = await x.t.run((ctx) => ctx.db.query("agentKeys").collect());
    expect(keys.map((row) => row.scopes)).toEqual([ALL]);
  });

  it("mints the scope only with the notice the dialog showed", async () => {
    const x = await setup();
    const { agentId } = await x.olivia.mutation(api.agents.createAgent, { ...x.w, name: "Imp" });
    const mint = (extra: { peopleNoticeVersion?: string }) =>
      x.olivia.mutation(api.agents.mintAgentKey, {
        ...x.w,
        agentId,
        scopes: ["publish", "people:import"],
        ...extra,
      });
    await expect(mint({})).rejects.toThrow(/consent notice/);
    await expect(mint({ peopleNoticeVersion: "2020-01-01" })).rejects.toThrow(/consent notice/);
    const minted = await mint({ peopleNoticeVersion: PEOPLE_NOTICE_VERSION });
    const { issueId } = await x.issue("Imported");
    expect((await x.record(minted.key, [x.origin(issueId, NADIA)], [NADIA])).status).toBe(200);
  });
});

describe("no stored email leaves the server", () => {
  it("is in no response, feed row, log line, other table or workspace export", async () => {
    const lines: string[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args) => {
        lines.push(args.map((arg) => String(arg)).join(" "));
      });
    }
    const x = await setup();
    const one = await x.issue("Imported one");
    const two = await x.issue("Imported two");
    const people = [
      { ...NADIA, name: `Nadia Orrin <${NADIA.email}>` },
      { ...TEO, name: TEO.email },
    ];
    const origins = [x.origin(one.issueId, NADIA), x.origin(two.issueId, TEO)];
    expect((await x.record(x.key, origins, people)).status).toBe(200);

    const weak = await x.keyFor(x.s.olivia.memberId, ["publish"]);
    await x.record(weak, origins, people);
    await x.record(x.key, origins, people, { surprise: NADIA.email });
    await x.record(x.key, origins, people, { [TEO.email]: true });
    await x.record(x.key, origins, [{ ...NADIA, extra: NADIA.email }, TEO]);
    await x.record(x.key, origins, [{ ...NADIA, externalId: NADIA.email }, TEO]);
    await x.record(x.key, NADIA.email as never, people);
    await x.call("import.record", x.key, { people, issues: origins });

    const listed = await x.people();
    expect(listed.data.people).toMatchObject([
      { name: "Nadia Orrin", issueCount: 1 },
      { name: "Unnamed person", issueCount: 1 },
    ]);
    expect((await x.assign(listed.data.people[0].personId, x.s.alice.memberId)).status).toBe(200);
    await x.call("issues.get", x.key, { key: one.key });
    await x.call("issues.list", x.key, { teamKey: "TMA" });
    await x.call("issues.activity", x.key, { key: one.key });
    await x.call("comments.list", x.key, { key: one.key });
    await x.call("agent.whoami", x.key, { includeContext: true });
    await x.call("agent.catalog", x.key, {});

    const exported = await x.t.action(internal.workspaceExport.exportWorkspace, {
      slug: x.s.slug,
      confirmSlug: x.s.slug,
    });
    let exportText = "";
    for (const file of exported.files ?? []) {
      exportText += await x.t.run(async (ctx) =>
        (await ctx.storage.get(file.storageId as Id<"_storage">))!.text(),
      );
    }
    expect((await x.storedPeople()).map((row) => row.email)).toEqual([TEO.email]);
    const tables = await allRows(x.t);
    const { importedPeople: _kept, ...others } = tables;
    expect(tables.operations.length).toBeGreaterThan(0);
    expect(tables.auditEvents.length).toBeGreaterThan(0);

    for (const email of EMAILS) {
      expect(x.responses.join("\n"), "responses").not.toContain(email);
      expect(JSON.stringify(tables.operations), "feed").not.toContain(email);
      expect(JSON.stringify(others), "every other table").not.toContain(email);
      expect(lines.join("\n"), "log lines").not.toContain(email);
      expect(exportText, "workspace export").not.toContain(email);
    }
    expect(exportText).toContain("linear.app/invented");
    expect(exported.excluded.tables).toContain("importedPeople");
  });

  it("names a matching member by id and name, never by email", async () => {
    const x = await setup();
    const { issueId } = await x.issue("Imported");
    const alice = { externalId: "user-alice", name: "Al", email: "Alice@Example.com" };
    expect((await x.record(x.key, [x.origin(issueId, alice)], [alice])).status).toBe(200);
    const listed = await x.people();
    expect(listed.data.people).toEqual([
      {
        personId: expect.any(String),
        name: "Al",
        issueCount: 1,
        member: { id: x.s.alice.memberId, displayName: "Alice" },
      },
    ]);
    expect(x.responses.join("\n").toLowerCase()).not.toContain("alice@example.com");
  });

  it("shows a placeholder, never a part of the address, for a name that is only the address", async () => {
    const x = await setup();
    const { issueId } = await x.issue("Imported");
    const email = "quillon.brast@outside.example";
    const person = { externalId: "user-q", name: `<${email}>`, email };
    expect((await x.record(x.key, [x.origin(issueId, person)], [person])).status).toBe(200);
    expect((await x.people()).data.people).toMatchObject([{ name: "Unnamed person" }]);
    expect((await x.storedPeople()).map((row) => row.name)).toEqual(["Unnamed person"]);
    expect(x.responses.join("\n")).not.toContain("quillon");
  });

  it("is not a synced root", async () => {
    const { BOOTSTRAP_TABLES } = await import("../convex/lib/rootKinds");
    const synced = Object.values(BOOTSTRAP_TABLES).flat() as string[];
    expect(synced).not.toContain("importedPeople");
    expect(synced).not.toContain("importedIssues");
  });

  it("refuses import.people to a member who is not an admin: a match reveals membership", async () => {
    const x = await setup();
    await x.bothTeams();
    const member = await x.keyFor(x.s.alice.memberId);
    expect(await x.people("TMA", member)).toMatchObject(refused("role"));
    const noScope = await x.keyFor(x.s.olivia.memberId, ["read", "publish"]);
    expect(await x.people("TMA", noScope)).toMatchObject(refused("scope"));
  });
});

describe("a key limited to team A", () => {
  it("cannot see, assign or forget people linked only to team B", async () => {
    const x = await setup();
    const { inB, teoId } = await x.bothTeams();
    const limited = await x.keyFor(x.s.olivia.memberId, ALL, { teamIds: [x.s.teamA] });

    const listed = await x.people("TMA", limited);
    expect(listed.data.people.map((person: Json) => person.name)).toEqual([NADIA.name]);
    expect(await x.people("TMB", limited)).toMatchObject({ status: 404 });
    expect(await x.assign(teoId, x.s.bob.memberId, limited, "TMB")).toMatchObject({ status: 404 });
    expect(await x.forget(teoId, limited, "TMB")).toMatchObject({ status: 404 });
    expect(await x.assign(teoId, x.s.bob.memberId, limited)).toMatchObject({
      status: 200,
      data: { assigned: 0, kept: 0, skipped: 0, more: false },
    });
    expect(await x.forget(teoId, limited)).toMatchObject({
      status: 200,
      data: { issues: 0, people: 0 },
    });
    expect((await x.forget(undefined, limited)).data).toMatchObject({ issues: 1, people: 1 });

    expect((await x.storedPeople()).map((row) => row.id)).toEqual([teoId]);
    expect((await x.issueRow(inB.issueId))!.assigneeMemberId).toBeUndefined();
  });

  it("moves the link with the issue to its new team", async () => {
    const x = await setup();
    const { inB, teoId } = await x.bothTeams();
    await x.olivia.mutation(api.issues.moveIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: inB.issueId,
      toTeamId: x.s.teamA,
    });
    const limited = await x.keyFor(x.s.olivia.memberId, ALL, { teamIds: [x.s.teamA] });
    const listed = await x.people("TMA", limited);
    expect(listed.data.people.map((person: Json) => person.personId)).toContain(teoId);
    expect((await x.people("TMB")).data.people).toEqual([]);
  });
});

describe("import.assign", () => {
  it("fills only empty assignees, notifies nobody and unlinks each issue", async () => {
    const x = await setup();
    const empty = await x.issue("Nobody yet");
    const taken = await x.issue("Already Bob's");
    const origins = [x.origin(empty.issueId, NADIA), x.origin(taken.issueId, NADIA)];
    expect((await x.record(x.key, origins, [NADIA])).status).toBe(200);
    await x.olivia.mutation(api.issues.updateIssue, {
      ...x.w,
      operationId: newLogicalId(),
      issueId: taken.issueId,
      patch: { assigneeMemberId: x.s.bob.memberId },
    });
    const notifications = (await allRows(x.t)).notifications.length;
    const [person] = await x.storedPeople();

    const result = await x.assign(person!.id, x.s.alice.memberId);

    expect(result).toMatchObject({
      status: 200,
      data: { assigned: 1, kept: 1, skipped: 0, more: false },
    });
    expect((await x.issueRow(empty.issueId))!.assigneeMemberId).toBe(x.s.alice.memberId);
    expect((await x.issueRow(taken.issueId))!.assigneeMemberId).toBe(x.s.bob.memberId);
    expect((await allRows(x.t)).notifications).toHaveLength(notifications);
    expect(await x.storedPeople()).toEqual([]);
    expect((await x.storedIssues()).map((row) => row.personId)).toEqual([undefined, undefined]);
    expect(await x.assign(person!.id, x.s.alice.memberId)).toMatchObject({
      status: 200,
      data: { assigned: 0, kept: 0 },
    });
  });

  it("refuses a member who cannot read the team, with the reason, and changes nothing", async () => {
    const x = await setup();
    const { inB, teoId } = await x.bothTeams();
    const result = await x.assign(teoId, x.s.alice.memberId, x.key, "TMB");
    expect(result).toMatchObject({
      status: 400,
      error: {
        code: "VALIDATION",
        message: "The assignee cannot read this team",
        data: { field: "assigneeMemberId" },
      },
    });
    expect((await x.issueRow(inB.issueId))!.assigneeMemberId).toBeUndefined();
    expect((await x.storedPeople()).map((row) => row.id)).toContain(teoId);
  });

  it("needs publish and an admin as well as people:import", async () => {
    const x = await setup();
    const { nadiaId } = await x.bothTeams();
    const noPublish = await x.keyFor(x.s.olivia.memberId, ["read", "people:import"]);
    expect(await x.assign(nadiaId, x.s.alice.memberId, noPublish)).toMatchObject(refused("scope"));
    const member = await x.keyFor(x.s.alice.memberId);
    expect(await x.assign(nadiaId, x.s.alice.memberId, member)).toMatchObject(refused("role"));
    expect(await x.forget(nadiaId, member)).toMatchObject(refused("role"));
    expect(await x.storedPeople()).toHaveLength(2);
  });

  it("leaves an issue in the Trash linked", async () => {
    const x = await setup();
    const { inA, nadiaId } = await x.bothTeams();
    await x.olivia.mutation(api.issues.deleteIssues, {
      ...x.w,
      operationId: newLogicalId(),
      issueIds: [inA.issueId],
    });
    expect((await x.assign(nadiaId, x.s.alice.memberId)).data).toMatchObject({
      assigned: 0,
      skipped: 1,
    });
    expect((await x.storedPeople()).map((row) => row.id)).toContain(nadiaId);
  });

  it("works in batches of 50 and says when there is more", async () => {
    const x = await setup();
    const issues = [];
    for (let n = 0; n < 51; n += 1) issues.push(await x.issue(`Imported ${n}`));
    const origins = issues.map(({ issueId }) => x.origin(issueId, NADIA));
    const limit = await x.record(x.key, origins.slice(0, 50), [NADIA]);
    expect(limit.status).toBe(200);
    expect((await x.record(x.key, origins.slice(50), [NADIA])).status).toBe(200);
    const [person] = await x.storedPeople();
    const operationId = newLogicalId();
    const send = () =>
      x.call("import.assign", x.key, {
        operationId,
        teamKey: "TMA",
        personId: person!.id,
        memberId: x.s.alice.memberId,
      });
    expect((await send()).data).toMatchObject({ assigned: 50, more: true });
    expect((await send()).data).toMatchObject({ assigned: 1, more: false });
    expect(await x.storedPeople()).toEqual([]);
  });
});

describe("large imports", () => {
  async function link(
    x: Awaited<ReturnType<typeof setup>>,
    personId: string,
    count: number,
    issues?: { from: string; trashed: boolean },
  ) {
    await x.t.run(async (ctx) => {
      const template =
        issues === undefined
          ? null
          : await ctx.db
              .query("issues")
              .withIndex("by_logical_id", (q) => q.eq("id", issues.from))
              .first();
      for (let n = 0; n < count; n += 1) {
        const issueId = newLogicalId();
        if (template !== null) {
          const { _id, _creationTime, ...row } = template;
          await ctx.db.insert("issues", {
            ...row,
            id: issueId,
            ...(issues!.trashed ? { deletedAt: 1 } : {}),
          });
        }
        await ctx.db.insert("importedIssues", {
          workspaceId: x.s.workspaceId,
          teamId: x.s.teamA,
          issueId,
          source: "linear",
          externalId: `ext-${issueId}`,
          identifier: "ENG-1",
          url: "https://linear.app/invented/issue/ENG-1",
          originalCreatedAt: 1,
          personId,
        });
      }
    });
  }

  async function addPeople(x: Awaited<ReturnType<typeof setup>>, count: number) {
    const ids = Array.from({ length: count }, () => newLogicalId()).sort();
    await x.t.run(async (ctx) => {
      for (const [n, id] of ids.entries()) {
        await ctx.db.insert("importedPeople", {
          workspaceId: x.s.workspaceId,
          id,
          source: "linear",
          externalId: `user-${n}`,
          name: `Person ${n}`,
          email: `person-${n}@outside.example`,
          noticeVersion: PEOPLE_NOTICE_VERSION,
          actor: { kind: "agent", id: "agent" },
          onBehalfOf: { kind: "member", id: x.s.olivia.memberId },
          createdAt: Date.now(),
          expiresAt: Date.now() + DAY_MS,
        });
      }
    });
    return ids;
  }

  async function allPages(x: Awaited<ReturnType<typeof setup>>) {
    const pages: Json[][] = [];
    let cursor: string | undefined;
    do {
      const result = await x.call("import.people", x.key, {
        teamKey: "TMA",
        ...(cursor === undefined ? {} : { cursor }),
      });
      expect(result.status).toBe(200);
      pages.push(result.data.people);
      cursor = result.data.cursor;
    } while (cursor !== undefined);
    return pages;
  }

  it("assigns past more than a thousand skipped issues, a bounded read at a time", async () => {
    const x = await setup();
    const { issueId } = await x.issue("Template");
    const [personId] = await addPeople(x, 1);
    await link(x, personId!, 1_200, { from: issueId, trashed: true });
    await link(x, personId!, 60, { from: issueId, trashed: false });

    const calls: Json[] = [];
    let cursor: string | undefined;
    do {
      const result = await x.call("import.assign", x.key, {
        operationId: newLogicalId(),
        teamKey: "TMA",
        personId,
        memberId: x.s.alice.memberId,
        ...(cursor === undefined ? {} : { cursor }),
      });
      expect(result.status).toBe(200);
      calls.push(result.data);
      cursor = result.data.cursor;
    } while (cursor !== undefined && calls.length < 10);

    expect(calls.map(({ assigned, skipped, more }) => [assigned, skipped, more])).toEqual([
      [0, ASSIGN_SCAN, true],
      [0, ASSIGN_SCAN, true],
      [ASSIGN_BATCH, 200, true],
      [10, 0, false],
    ]);
    expect(await x.storedPeople()).toHaveLength(1);
    const linked = (await x.storedIssues()).filter((row) => row.personId !== undefined);
    expect(linked).toHaveLength(1_200);
  });

  it("pages people by a bounded number of links and says when a count is a lower bound", async () => {
    const x = await setup();
    const sizes = [1_500, 800, PEOPLE_LINK_BUDGET + 600, 1];
    const ids = await addPeople(x, sizes.length);
    for (const [n, id] of ids.entries()) await link(x, id, sizes[n]!);

    const pages = await allPages(x);

    expect(pages.map((page) => page.map((person) => person.personId))).toEqual(
      ids.map((id) => [id]),
    );
    expect(pages.flat().map((person) => [person.issueCount, person.moreIssues])).toEqual([
      [1_500, undefined],
      [800, undefined],
      [PEOPLE_LINK_BUDGET, true],
      [1, undefined],
    ]);
  });

  it("holds at most a page of people", async () => {
    const x = await setup();
    const ids = await addPeople(x, PEOPLE_PAGE + 1);
    for (const id of ids) await link(x, id, 1);
    const pages = await allPages(x);
    expect(pages.map((page) => page.length)).toEqual([PEOPLE_PAGE, 1]);
    expect(new Set(pages.flat().map((person) => person.personId))).toEqual(new Set(ids));
  });

  it("refuses a cursor it did not make", async () => {
    const x = await setup();
    const { nadiaId } = await x.bothTeams();
    expect(await x.call("import.people", x.key, { teamKey: "TMA", cursor: "x" })).toMatchObject({
      status: 400,
    });
    const result = await x.call("import.assign", x.key, {
      operationId: newLogicalId(),
      teamKey: "TMA",
      personId: nadiaId,
      memberId: x.s.alice.memberId,
      cursor: "x",
    });
    expect(result).toMatchObject({ status: 400, error: { data: { field: "cursor" } } });
  });
});

describe("rows that must go", () => {
  it("forgets one person or all of a team; a link of another team keeps the person", async () => {
    const x = await setup();
    const inA = await x.issue("In team A");
    const inB = await x.issue("In team B", "TMB");
    await x.record(x.key, [x.origin(inA.issueId, NADIA)], [NADIA]);
    await x.record(x.key, [x.origin(inB.issueId, NADIA)], [NADIA], {}, "TMB");
    expect(await x.storedPeople()).toHaveLength(1);
    const [person] = await x.storedPeople();

    expect((await x.forget(person!.id)).data).toEqual({ issues: 1, people: 0, more: false });
    expect(await x.storedPeople()).toHaveLength(1);
    expect((await x.forget(undefined, x.key, "TMB")).data).toEqual({
      issues: 1,
      people: 1,
      more: false,
    });
    expect(await x.storedPeople()).toEqual([]);
    expect((await x.storedIssues()).map((row) => row.personId)).toEqual([undefined, undefined]);
  });

  it("stops showing and prunes an expired person", async () => {
    vi.useFakeTimers({ now: Date.UTC(2027, 0, 2) });
    const x = await setup();
    const { nadiaId, teoId, inA } = await x.bothTeams();
    await x.t.run(async (ctx) => {
      const rows = await ctx.db.query("importedPeople").collect();
      const teo = rows.find((row) => row.id === teoId)!;
      await ctx.db.patch(teo._id, { expiresAt: teo.expiresAt + 10 * DAY_MS });
    });
    vi.setSystemTime(Date.now() + PEOPLE_RETENTION_DAYS * DAY_MS + 1);
    expect((await x.people()).data.people).toEqual([]);
    expect((await x.assign(nadiaId, x.s.alice.memberId)).data).toMatchObject({ assigned: 0 });
    expect((await x.issueRow(inA.issueId))!.assigneeMemberId).toBeUndefined();

    await x.t.mutation(internal.importedPeopleRetention.pruneExpiredPeople, {});
    await drain(x.t);

    expect((await x.storedPeople()).map((row) => row.id)).toEqual([teoId]);
    const links = (await x.storedIssues()).map((row) => row.personId);
    expect(links.sort()).toEqual([teoId, undefined].sort());
  });

  it("drops the origin and the person when the issue is purged from the Trash", async () => {
    vi.useFakeTimers();
    const x = await setup();
    const { inA, teoId } = await x.bothTeams();
    const ids = { ...x.w, issueIds: [inA.issueId] };
    await x.olivia.mutation(api.issues.deleteIssues, { ...ids, operationId: newLogicalId() });
    await x.olivia.mutation(api.issues.purgeIssues, { ...ids, operationId: newLogicalId() });
    await drain(x.t);

    expect(await x.issueRow(inA.issueId)).toBeNull();
    expect((await x.storedIssues()).map((row) => row.issueId)).not.toContain(inA.issueId);
    expect((await x.storedPeople()).map((row) => row.id)).toEqual([teoId]);
  });

  it("is exported and erased by email by an operator, for a person with no account", async () => {
    const x = await setup();
    const { teoId } = await x.bothTeams();
    const email = " NADIA@outside.example ";

    const exported = await x.t.action(internal.importedPeople.exportByEmail, { email });
    expect(exported.people).toMatchObject([
      { email: NADIA.email, name: NADIA.name, workspaceId: x.s.workspaceId },
    ]);
    expect(JSON.stringify(exported)).not.toContain(x.s.olivia.memberId);
    expect(await x.t.action(internal.importedPeople.eraseByEmail, { email })).toEqual({
      dryRun: true,
      people: 1,
    });
    expect(await x.storedPeople()).toHaveLength(2);
    await expect(
      x.t.action(internal.importedPeople.eraseByEmail, { email, confirmEmail: TEO.email }),
    ).rejects.toThrow(/confirmEmail/);

    expect(
      await x.t.action(internal.importedPeople.eraseByEmail, { email, confirmEmail: email }),
    ).toEqual({ dryRun: false, people: 1 });

    expect((await x.storedPeople()).map((row) => row.id)).toEqual([teoId]);
    expect((await x.storedIssues()).filter((row) => row.personId !== undefined)).toHaveLength(1);
    expect(JSON.stringify((await allRows(x.t)).auditEvents)).not.toContain(NADIA.email);
  });

  it("goes with an account's export and deletion, in a workspace it never joined", async () => {
    vi.useFakeTimers();
    vi.stubEnv("CONVEX_SITE_URL", "https://test.convex.site");
    const { buildPersonWorld, EMAIL } = await import("./accountWorld");
    const world = await buildPersonWorld();
    const stranger = newLogicalId();
    await world.t.run((ctx) =>
      ctx.db.insert("importedPeople", {
        workspaceId: stranger,
        id: newLogicalId(),
        source: "linear",
        externalId: "elsewhere",
        name: "Kept Elsewhere",
        email: EMAIL,
        noticeVersion: PEOPLE_NOTICE_VERSION,
        actor: { kind: "agent", id: "agent" },
        onBehalfOf: { kind: "member", id: "member" },
        createdAt: Date.now(),
        expiresAt: Date.now() + DAY_MS,
      }),
    );

    const exported = await world.t.action(internal.accountExport.exportAccount, {
      email: EMAIL,
      confirmEmail: EMAIL,
    });
    let text = "";
    for (const file of exported.files!.filter((entry) => entry.table === "importedPeople")) {
      text += await world.t.run(async (ctx) => (await ctx.storage.get(file.storageId))!.text());
    }
    expect(text).toContain("Kept Elsewhere");
    expect(text).toContain(stranger);

    await world.t.action(internal.accountDeletion.deleteAccount, {
      email: EMAIL,
      confirmEmail: EMAIL,
    });
    await drain(world.t);

    const left = (await allRows(world.t)).importedPeople;
    expect(left.filter((row) => row["email"] === EMAIL)).toEqual([]);
    expect(left.length).toBeGreaterThan(0);
    vi.unstubAllEnvs();
  });
});
