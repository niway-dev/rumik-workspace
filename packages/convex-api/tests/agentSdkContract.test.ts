import { RumikApiError, RumikClient, ROUTES } from "@rumik/agent-sdk";
import prosemirrorSyncTest from "@convex-dev/prosemirror-sync/test";
import presenceTest from "@convex-dev/presence/test";
import { newLogicalId } from "@rumik/domain/scope";
import { describe, expect, it, vi } from "vitest";
import { AGENT_ROUTES } from "../convex/lib/agentRoutes";
import { seedAgent } from "./agentHelpers";
import { newTest, seedWorkspace, type TestConvex } from "./helpers";

// `@rumik/agent-sdk` against the real routes. Part 1 compares the SDK's route manifest with
// `AGENT_ROUTES`, so a route or argument added on the server fails here until the SDK follows.
// Part 2 runs the SDK itself through the HTTP transport (`t.fetch`): names, Markdown, ids, typed
// errors, the lease flow and the docs flow.

describe("the SDK route manifest", () => {
  it("lists exactly the routes of AGENT_ROUTES, with the same kind and scope", () => {
    const server = Object.fromEntries(
      AGENT_ROUTES.map((route) => [route.name, { kind: route.kind, scope: route.scope }]),
    );
    const sdk = Object.fromEntries(
      Object.entries(ROUTES).map(([name, spec]) => [name, { kind: spec.kind, scope: spec.scope }]),
    );
    expect(sdk).toEqual(server);
  });

  it("names the same arguments, with the same required flags, on every route", () => {
    for (const route of AGENT_ROUTES) {
      const sdk = (ROUTES as Record<string, { args: Record<string, boolean> }>)[route.name];
      const server = Object.fromEntries(route.args.map((arg) => [arg.name, arg.required]));
      expect(sdk?.args, route.name).toEqual(server);
    }
  });
});

type Scope =
  | "read"
  | "drafts:write"
  | "publish"
  | "lease"
  | "workflow:write"
  | "structure:write"
  | "people:import";
const ALL: Scope[] = [
  "read",
  "drafts:write",
  "publish",
  "lease",
  "workflow:write",
  "structure:write",
  "people:import",
];

/** The SDK's `fetch`, pointed at the Convex test HTTP router. */
const viaTest = (t: TestConvex, seen: Headers[] = []) =>
  (async (url: string, init?: RequestInit) => {
    seen.push(new Headers(init?.headers));
    return await t.fetch(new URL(url).pathname, init);
  }) as typeof fetch;

async function setup(scopes: Scope[] = ALL, clientKind?: "cli" | "mcp") {
  const t = newTest();
  prosemirrorSyncTest.register(t);
  presenceTest.register(t);
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.alice.memberId,
    scopes,
    teamIds: [s.teamA],
  });
  const headers: Headers[] = [];
  const client = new RumikClient({
    baseUrl: "https://example.convex.site",
    apiKey: agent.key,
    fetch: viaTest(t, headers),
    ...(clientKind === undefined ? {} : { client: clientKind }),
  });
  return { t, s, w, agent, client, headers, olivia: t.withIdentity(s.olivia.identity) };
}

describe("the SDK against /agent/v1", () => {
  it("reads who it is, with the context and the catalog", async () => {
    const x = await setup();
    const me = await x.client.whoami({ includeContext: true });
    expect(me).toMatchObject({ workspace: { issuePrefix: "RMK" } });
    expect(me.teams.map((team) => team.key)).toEqual(["TMA"]);
    const context = await x.client.context();
    expect(context.context.teams[0]!.teamKey).toBe("TMA");
    expect(context.context.teams[0]!.statuses.length).toBeGreaterThan(0);
    const catalog = await x.client.catalog();
    expect(catalog.routes.map((route) => route.name).sort()).toEqual(
      AGENT_ROUTES.map((route) => route.name).sort(),
    );
  });

  it("sends the key and the client name on every request", async () => {
    const x = await setup(ALL, "mcp");
    await x.client.whoami();
    expect(x.headers[0]!.get("authorization")).toBe(`Bearer ${x.agent.key}`);
    expect(x.headers[0]!.get("rumik-client")).toBe("mcp");
  });

  it("creates, reads, updates and follows an issue with Markdown and names", async () => {
    const x = await setup();
    const created = await x.client.issues.create({
      teamKey: "tma",
      title: "Import the backlog",
      description: "Steps:\n\n- one\n- **two**\n",
    });
    expect(created).toMatchObject({ draft: false, key: expect.stringMatching(/^RMK-\d+$/) });
    if (created.draft) throw new Error("expected a live issue");
    const first = await x.client.issues.get(created.key);
    expect(first.descriptionMarkdown).toContain("**two**");
    const bodyRev = first.description!.bodyRev;

    const statuses = (await x.client.context()).context.teams[0]!.statuses;
    const target = statuses.find((status) => status.category === "started")!;
    const updated = await x.client.issues.update(created.key, {
      patch: { title: "Import the whole backlog", status: target.name.toLowerCase() },
      description: { markdown: "Rewritten.\n", baseRev: bodyRev },
    });
    expect(updated.operationId).toBeDefined();

    const after = await x.client.issues.get(created.key);
    expect(after.issue).toMatchObject({ title: "Import the whole backlog", statusId: target.id });
    expect(after.descriptionMarkdown?.trim()).toBe("Rewritten.");

    const history = await x.client.issues.activity(created.key);
    expect(history.activity.length).toBeGreaterThanOrEqual(2);
    expect(history.truncated).toBe(false);
    const sinceRev = history.activity[0]!.rev;
    const later = await x.client.issues.activity(created.key, { sinceRev });
    expect(later.activity.every((entry) => entry.rev > sinceRev)).toBe(true);
    const one = await x.client.issues.activity(created.key, { limit: 1 });
    expect(one).toMatchObject({ truncated: true });
    expect(one.activity).toHaveLength(1);

    const listed = await x.client.issues.list({ teamKey: "TMA" });
    expect(listed.issues.map((issue) => issue.key)).toContain(created.key);
  });

  it("creates a project and uses it by name in the next issue", async () => {
    const x = await setup();
    await x.client.context();
    const project = await x.client.projects.create({ teamKey: "tma", name: "Trip Planner" });
    expect(project).toMatchObject({ name: "Trip Planner", created: true });
    const created = await x.client.issues.create({
      teamKey: "TMA",
      title: "Places first",
      project: "trip planner",
    });
    if (created.draft) throw new Error("expected a live issue");
    const { issue } = await x.client.issues.get(created.key);
    expect(issue.projectId).toBe(project.projectId);
  });

  it("replays a write with the same operationId", async () => {
    const x = await setup();
    const first = await x.client.issues.create({ teamKey: "TMA", title: "Once" });
    const again = await x.client.issues.create({
      teamKey: "TMA",
      title: "Once",
      operationId: first.operationId,
      issueId: first.issueId,
    });
    expect(again).toMatchObject({ key: (first as { key: string }).key });
    const listed = await x.client.issues.list({ teamKey: "TMA" });
    expect(listed.issues.filter((issue) => issue.title === "Once")).toHaveLength(1);
  });

  it("comments, and runs the lease flow with a token the SDK made", async () => {
    const x = await setup();
    const created = await x.client.issues.create({ teamKey: "TMA", title: "Work" });
    if (created.draft) throw new Error("expected a live issue");
    await x.client.comments.create(created.key, { body: "Looking at it." });
    expect((await x.client.comments.list(created.key)).comments).toHaveLength(1);

    const started = await x.client.issues.start(created.key, { ttlMinutes: 30 });
    expect(started.leaseToken.length).toBeGreaterThanOrEqual(32);
    expect(started.branchName).toBeTruthy();
    await x.client.leases.renew(created.key, { leaseToken: started.leaseToken });
    const released = await x.client.leases.release(created.key, { leaseToken: started.leaseToken });
    expect(released.lease).toBeDefined();
  });

  it("links documents to an issue by key, reads them back and clears them", async () => {
    const x = await setup();
    const keys: string[] = [];
    for (const title of ["Spec", "Notes", "Research"]) {
      const doc = await x.client.docs.create({ teamKey: "TMA", title });
      keys.push(doc.key);
    }
    const [spec, notes, research] = keys as [string, string, string];
    const created = await x.client.issues.create({
      teamKey: "TMA",
      title: "Three documents",
      specDocKey: spec,
      docKeys: [notes, research.toLowerCase()],
    });
    if (created.draft) throw new Error("expected a live issue");
    const read = await x.client.issues.get(created.key);
    expect(read.issue.docIds).toHaveLength(2);
    expect(read.docs?.map((doc) => doc.key)).toEqual(keys);

    await x.client.issues.update(created.key, { patch: { docKeys: [] } });
    const cleared = await x.client.issues.get(created.key);
    expect(cleared.issue.docIds).toBeUndefined();
    expect(cleared.docs?.map((doc) => doc.key)).toEqual([spec]);
  });

  it("creates, reads, updates and publishes a doc as Markdown", async () => {
    const x = await setup();
    const created = await x.client.docs.create({
      title: "Plan",
      teamKey: "TMA",
      markdown: "# Plan\n\nFirst.\n",
    });
    expect(created).toMatchObject({ draft: false, key: expect.stringMatching(/^DOC-\d+$/) });
    if (created.draft) throw new Error("expected a live doc");
    const doc = await x.client.docs.get(created.key);
    expect(doc.markdown).toContain("# Plan");
    const updated = await x.client.docs.update(created.key, {
      body: {
        markdown: "# Plan\n\nFirst.\n\nSecond.\n",
        baseMarkdown: doc.markdown,
        baseBodyRev: doc.bodyRev,
      },
    });
    expect(updated.bodyOperationId).toBeDefined();
    expect((await x.client.docs.get(created.key)).markdown).toContain("Second.");
    expect((await x.client.docs.list({ teamKey: "TMA" })).docs.map((d) => d.key)).toContain(
      created.key,
    );
  });

  it("gets and applies a workflow document through the SDK", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.olivia.memberId,
      scopes: ["read", "workflow:write"],
    });
    const client = new RumikClient({
      baseUrl: "https://example.convex.site",
      apiKey: agent.key,
      fetch: viaTest(t),
    });
    const shown = await client.workflow.get({ teamKey: "TMA" });
    expect(shown.statuses.map((status) => status.name)).toContain("In Review");
    const document = {
      statuses: [{ name: "Triage", category: "backlog" as const }],
      rules: [{ on: "all_draft" as const, moveTo: null }],
    };
    const first = await client.workflow.apply({ teamKey: "tma", document });
    expect(first.changes.length).toBeGreaterThan(0);
    const second = await client.workflow.apply({ teamKey: "TMA", document });
    expect(second.changes).toEqual([]);
  });

  it("creates a team and a label, and replays an issue and moves it under a parent", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.olivia.memberId,
      scopes: ALL,
    });
    const client = new RumikClient({
      baseUrl: "https://example.convex.site",
      apiKey: agent.key,
      fetch: viaTest(t),
    });
    await client.context();
    const team = await client.teams.create({ name: "Legacy", key: "LEG" });
    expect(team).toMatchObject({ teamId: expect.any(String), name: "Legacy", key: "LEG" });
    const label = await client.labels.create({ teamKey: "leg", name: "Bug" });
    expect(label).toMatchObject({
      labelId: expect.any(String),
      color: "#808080",
      scopeKey: `team:${team.teamId}`,
      created: true,
    });
    const operationId = newLogicalId();
    const issueId = newLogicalId();
    const input = { operationId, issueId, teamKey: "LEG", title: "Child", labels: ["bug"] };
    const child = await client.issues.create(input);
    expect(child.replayed).toBeUndefined();
    expect(await client.issues.create(input)).toMatchObject({ replayed: true });

    const parent = await client.issues.create({ teamKey: "LEG", title: "Parent" });
    if (child.draft || parent.draft) throw new Error("expected live issues");
    await client.issues.update(child.key, { patch: { parentIssueId: parent.issueId } });
    expect((await client.issues.get(child.key)).issue.parentIssueId).toBe(parent.issueId);
    await client.issues.update(child.key, { patch: { parentIssueId: null } });
    expect((await client.issues.get(child.key)).issue.parentIssueId).toBeUndefined();
  });

  it("records an import, lists its people and assigns them", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const agent = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.olivia.memberId,
      scopes: ALL,
    });
    const client = new RumikClient({
      baseUrl: "https://example.convex.site",
      apiKey: agent.key,
      fetch: viaTest(t),
    });
    const issue = await client.issues.create({ teamKey: "TMA", title: "Imported" });
    const recorded = await client.import.record({
      teamKey: "tma",
      source: "linear",
      issues: [
        {
          issueId: issue.issueId,
          externalId: "iss-1",
          identifier: "ENG-1",
          url: "https://linear.app/invented/issue/ENG-1",
          originalCreatedAt: 1,
          personExternalId: "user-1",
        },
      ],
      people: [{ externalId: "user-1", name: "Invented Person", email: "gone@example.invalid" }],
    });
    expect(recorded).toMatchObject({ recorded: 1, people: 1 });
    const { people } = await client.import.people({ teamKey: "TMA" });
    expect(people).toEqual([
      { personId: expect.any(String), name: "Invented Person", issueCount: 1 },
    ]);
    const personId = people[0]!.personId;
    expect(
      await client.import.assign({ teamKey: "TMA", personId, memberId: s.alice.memberId }),
    ).toMatchObject({ assigned: 1, kept: 0, skipped: 0, more: false });
    expect(await client.import.forget({ teamKey: "TMA" })).toMatchObject({
      issues: 0,
      people: 0,
      more: false,
    });
  });

  it("raises typed errors the caller can branch on", async () => {
    const x = await setup(["read"]);
    const missing = await x.client.issues.get("RMK-9999").catch((e: unknown) => e);
    expect(missing).toBeInstanceOf(RumikApiError);
    expect(missing).toMatchObject({ code: "NOT_FOUND", status: 404, origin: "server" });

    const forbidden = await x.client.comments
      .create("RMK-1", { body: "no" })
      .catch((e: unknown) => e);
    expect(forbidden).toMatchObject({ code: "FORBIDDEN", status: 403 });

    const bad = await x.client.issues.activity("RMK-1", { limit: 0 }).catch((e: unknown) => e);
    expect(bad).toMatchObject({ code: "VALIDATION", field: "limit" });
  });

  it("reads an attachment of a readable issue and gets NOT_FOUND for an unknown id", async () => {
    vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-for-sdk-attachments");
    try {
      const x = await setup();
      const created = await x.client.issues.create({ teamKey: "TMA", title: "With a file" });
      if (created.draft) throw new Error("expected a live issue");
      const issue = await x.client.issues.get(created.key);
      const id = newLogicalId();
      await x.t.run(async (ctx) => {
        await ctx.db.insert("attachments", {
          id,
          workspaceId: x.s.workspaceId,
          rootKind: "issue",
          rootId: issue.issue.id,
          storageId: await ctx.storage.store(new Blob([new Uint8Array([0x25, 0x50, 0x44, 0x46])])),
          contentType: "application/pdf",
          fileName: "spec.pdf",
          size: 4,
          sha256: "h",
          uploadedBy: { kind: "member", id: x.s.olivia.memberId },
          state: "attached",
          createdAt: Date.now(),
          attachedAt: Date.now(),
        });
      });
      const { attachment } = await x.client.attachments.get(id);
      expect(attachment).toMatchObject({
        id,
        contentType: "application/pdf",
        fileName: "spec.pdf",
      });
      expect(attachment.url).toContain(`/files/v1/${id}`);
      const missing = await x.client.attachments.get(newLogicalId()).catch((e: unknown) => e);
      expect(missing).toMatchObject({ code: "NOT_FOUND", status: 404 });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("returns CONFLICT with currentRev on a stale description write", async () => {
    const x = await setup();
    const created = await x.client.issues.create({
      teamKey: "TMA",
      title: "Race",
      description: "v1\n",
    });
    if (created.draft) throw new Error("expected a live issue");
    const seen = (await x.client.issues.get(created.key)).description!.bodyRev;
    await x.client.issues.update(created.key, { description: { markdown: "v2\n", baseRev: seen } });
    const stale = await x.client.issues
      .update(created.key, { description: { markdown: "v3\n", baseRev: seen } })
      .catch((e: unknown) => e);
    expect(stale).toBeInstanceOf(RumikApiError);
    expect(stale).toMatchObject({ code: "CONFLICT", status: 409 });
    expect((stale as RumikApiError).currentRev).toBeGreaterThan(seen);
  });
});
