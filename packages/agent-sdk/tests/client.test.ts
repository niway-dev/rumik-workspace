import { describe, expect, it, vi } from "vitest";
import { RumikClient } from "../src/client";
import { RumikApiError } from "../src/errors";
import { newLeaseToken, newUuidV7 } from "../src/ids";
import { BASE, KEY, UUID_V7, fail, fakeFetch, noSleep, ok, type Call } from "./helpers";

const CONTEXT = {
  agent: { id: "a1", name: "Agent" },
  delegator: { id: "m1", displayName: "Bob" },
  workspace: { id: "w1", name: "Acme", slug: "acme", issuePrefix: "RMK" },
  scopes: ["read", "drafts:write", "publish", "lease"],
  personalScope: false,
  teams: [
    { id: "t1", key: "CORE", name: "Core" },
    { id: "t2", key: "WEB", name: "Web" },
  ],
  context: {
    workspace: {
      labels: [{ id: "l-ws", name: "Customer", scopeKey: "ws" }],
      projects: [{ id: "p-ws", name: "Launch", scopeKey: "ws" }],
    },
    teams: [
      {
        teamKey: "CORE",
        teamId: "t1",
        statuses: [
          { id: "s1", name: "Backlog", category: "backlog" },
          { id: "s2", name: "In Progress", category: "started" },
          { id: "s3", name: "Done", category: "completed" },
        ],
        labels: [{ id: "l1", name: "Bug", scopeKey: "team:t1" }],
        projects: [{ id: "p1", name: "Importer", scopeKey: "team:t1" }],
      },
      { teamKey: "WEB", teamId: "t2", statuses: [], labels: [], projects: [] },
    ],
  },
};

function setup(
  routes: Record<string, (call: Call) => Response> = {},
  options: { now?: () => number; ttl?: number } = {},
) {
  const f = fakeFetch((call) => {
    if (call.route === "agent.whoami") return ok(CONTEXT);
    const handler = routes[call.route];
    if (handler === undefined) return fail(500, "INTERNAL", `unexpected ${call.route}`);
    return handler(call);
  });
  const s = noSleep();
  const client = new RumikClient({
    baseUrl: BASE,
    apiKey: KEY,
    fetch: f.fetch,
    sleep: s.sleep,
    ...(options.now === undefined ? {} : { now: options.now }),
    ...(options.ttl === undefined ? {} : { contextTtlMs: options.ttl }),
  });
  const routesCalled = () => f.calls.map((c) => c.route);
  return { client, ...f, ...s, routesCalled };
}

describe("generated ids", () => {
  it("makes UUIDv7 operation ids and lease tokens the server accepts", () => {
    expect(newUuidV7()).toMatch(UUID_V7);
    const token = newLeaseToken();
    expect(token.length).toBeGreaterThanOrEqual(32);
    expect(token).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(newLeaseToken()).not.toBe(token);
  });

  it("never starts a lease token with a dash, which a command line reads as another flag", () => {
    // 0xf8 is the byte whose first six bits encode "-".
    const draws = [0xf8, 0xf8, 0x00];
    const random = vi.spyOn(crypto, "getRandomValues").mockImplementation((array) => {
      (array as Uint8Array).fill(draws.shift() ?? 0);
      return array;
    });
    try {
      expect(newLeaseToken()).toBe("A".repeat(43));
      expect(draws).toHaveLength(0);
    } finally {
      random.mockRestore();
    }
  });

  it("generates operationId, issueId and the body operationId when the caller sends none", async () => {
    const s = setup({
      "issues.create": () => ok({ draft: false, issueId: "x", number: 1, key: "RMK-1" }),
      "issues.update": () => ok({ rev: 2, bodyRev: 1 }),
    });
    const created = await s.client.issues.create({
      teamKey: "core",
      title: "Hello",
      description: "Some **text**\n",
    });
    const sent = s.calls.find((c) => c.route === "issues.create")!.body;
    expect(sent.operationId).toMatch(UUID_V7);
    expect(sent.issueId).toMatch(UUID_V7);
    expect(sent.operationId).not.toBe(sent.issueId);
    expect(created).toMatchObject({ operationId: sent.operationId, issueId: sent.issueId });

    const updated = await s.client.issues.update("rmk-1", {
      description: { markdown: "New\n", baseRev: 1 },
    });
    const update = s.calls.find((c) => c.route === "issues.update")!.body;
    expect(update.operationId).toMatch(UUID_V7);
    expect(update.body.operationId).toMatch(UUID_V7);
    expect(update.body.operationId).not.toBe(update.operationId);
    expect(update.body.baseRev).toBe(1);
    expect(updated.bodyOperationId).toBe(update.body.operationId);
  });

  it("keeps ids the caller passes, so a retry across processes replays", async () => {
    const s = setup({ "comments.create": () => ok({ commentId: "c" }) });
    const id = newUuidV7();
    await s.client.comments.create("RMK-3", { body: "x", operationId: id });
    await s.client.comments.create("RMK-3", { body: "x", operationId: id });
    expect(s.calls.map((c) => c.body.operationId)).toEqual([id, id]);
  });

  it("makes a lease token for issues.start and returns it for renew and release", async () => {
    const s = setup({
      "issues.start": () => ok({ issue: {}, branchName: "feat/rmk-1", lease: {} }),
      "leases.renew": () => ok({ lease: {} }),
      "leases.release": () => ok({ lease: {} }),
    });
    const started = await s.client.issues.start("RMK-1", { ttlMinutes: 30 });
    expect(started.leaseToken.length).toBeGreaterThanOrEqual(32);
    await s.client.leases.renew("RMK-1", { leaseToken: started.leaseToken });
    await s.client.leases.release("RMK-1", { leaseToken: started.leaseToken });
    const [start, renew, release] = s.calls.map((c) => c.body);
    expect(start).toMatchObject({ key: "RMK-1", ttlMinutes: 30, leaseToken: started.leaseToken });
    expect(renew.leaseToken).toBe(started.leaseToken);
    expect(release.leaseToken).toBe(started.leaseToken);
    expect(new Set([start.operationId, renew.operationId, release.operationId]).size).toBe(3);
  });
});

describe("context cache", () => {
  it("reads whoami once inside the TTL and again after it", async () => {
    let clock = 1_000;
    const s = setup({}, { now: () => clock, ttl: 60_000 });
    await s.client.resolveTeamKey("core");
    await s.client.resolveTeamKey("WEB");
    expect(s.routesCalled()).toEqual(["agent.whoami"]);
    expect(s.calls[0]!.body).toEqual({ includeContext: true });
    clock += 59_000;
    await s.client.resolveTeamKey("core");
    expect(s.routesCalled()).toEqual(["agent.whoami"]);
    clock += 2_000;
    await s.client.resolveTeamKey("core");
    expect(s.routesCalled()).toEqual(["agent.whoami", "agent.whoami"]);
  });

  it("refreshes once on an unknown name before it fails, then lists the valid options", async () => {
    let clock = 0;
    const s = setup({}, { now: () => clock });
    await s.client.context();
    clock += 10_000;
    const error = await s.client
      .resolveStatus("CORE", "Reviewing")
      .catch((e: unknown) => e as RumikApiError);
    expect(s.routesCalled()).toEqual(["agent.whoami", "agent.whoami"]);
    expect(error).toBeInstanceOf(RumikApiError);
    expect(error).toMatchObject({
      code: "VALIDATION",
      origin: "local",
      field: "status",
      reason: "unknown_name",
      options: ["Backlog", "In Progress", "Done"],
    });
    expect(error.message).toBe(
      'Unknown status "Reviewing" in team CORE. Valid statuss: Backlog, In Progress, Done.',
    );
  });

  it("can be cleared and refreshed on demand", async () => {
    const s = setup();
    await s.client.context();
    await s.client.context();
    expect(s.routesCalled()).toHaveLength(1);
    await s.client.context({ refresh: true });
    await s.client.clearContext();
    await s.client.context();
    expect(s.routesCalled()).toHaveLength(3);
  });
});

describe("name resolution", () => {
  it("resolves a team by key in any case or id, and lists the keys when unknown", async () => {
    const s = setup();
    expect(await s.client.resolveTeamKey(" core ")).toBe("CORE");
    expect(await s.client.resolveTeamKey("t2")).toBe("WEB");
    await expect(s.client.resolveTeamKey("OPS")).rejects.toMatchObject({
      field: "teamKey",
      options: ["CORE", "WEB"],
    });
  });

  it("resolves statuses, labels and projects by name or id, team rows before workspace rows", async () => {
    const s = setup();
    expect((await s.client.resolveStatus("CORE", "in progress")).id).toBe("s2");
    expect((await s.client.resolveStatus("CORE", "s3")).name).toBe("Done");
    expect((await s.client.resolveLabels("CORE", ["bug", "CUSTOMER"])).map((l) => l.id)).toEqual([
      "l1",
      "l-ws",
    ]);
    expect((await s.client.resolveProject("CORE", "importer")).id).toBe("p1");
    expect((await s.client.resolveProject("CORE", "Launch")).id).toBe("p-ws");
    await expect(s.client.resolveLabels("CORE", ["bug", "nope"])).rejects.toMatchObject({
      field: "labels",
      options: ["Bug", "Customer"],
    });
    await expect(s.client.resolveProject("CORE", "nope")).rejects.toMatchObject({
      options: ["Importer", "Launch"],
    });
  });

  it("refuses an ambiguous name and points at the ids", async () => {
    const s = setup();
    const ctx = CONTEXT.context.teams[0]!;
    ctx.labels.push({ id: "l2", name: "bug", scopeKey: "team:t1" });
    try {
      await expect(s.client.resolveLabels("CORE", ["Bug"])).rejects.toMatchObject({
        reason: "ambiguous_name",
        options: ["l1", "l2"],
      });
    } finally {
      ctx.labels.pop();
    }
  });

  it("checks CORE-11 and DOC-3 locally, before any request", async () => {
    const s = setup();
    expect(s.client.issueKey(" core-11 ")).toBe("CORE-11");
    expect(s.client.docKey("doc-3")).toBe("DOC-3");
    for (const bad of ["CORE", "CORE-0", "C-1", "TOOLONG-1", "CORE-1x", ""]) {
      expect(() => s.client.issueKey(bad), bad).toThrow(RumikApiError);
    }
    expect(() => s.client.docKey("RMK-3")).toThrow(/DOC-/);
    await expect(s.client.issues.get("nope")).rejects.toMatchObject({ reason: "bad_key" });
    await expect(s.client.docs.get("DOC-x")).rejects.toMatchObject({ reason: "bad_key" });
    expect(s.calls).toHaveLength(0);
  });

  it("sends the team key as typed when the key lacks the read scope", async () => {
    const f = fakeFetch((call) =>
      call.route === "agent.whoami"
        ? fail(403, "FORBIDDEN", "scope", { reason: "scope" })
        : ok({ draft: true, changesetId: "c" }),
    );
    const client = new RumikClient({ baseUrl: BASE, apiKey: KEY, fetch: f.fetch });
    await client.issues.create({ teamKey: "core", title: "t" });
    expect(f.calls.at(-1)!.body.teamKey).toBe("CORE");
  });
});

describe("issues list status and start guard options", () => {
  it("passes statusId to issues.list and ifStatusId to issues.start", async () => {
    const s = setup({
      "issues.list": () => ok({ issues: [], nextCursor: null }),
      "issues.start": () => ok({ issue: {}, branchName: "b", lease: {} }),
    });
    await s.client.issues.list({ teamKey: "CORE", statusId: "s1" });
    await s.client.issues.start("RMK-1", { ifStatusId: "s1" });
    expect(s.calls.find((c) => c.route === "issues.list")!.body).toMatchObject({
      teamKey: "CORE",
      statusId: "s1",
    });
    expect(s.calls.find((c) => c.route === "issues.start")!.body).toMatchObject({
      key: "RMK-1",
      ifStatusId: "s1",
    });
  });
});

describe("issues.create and issues.update resolve names to ids", () => {
  it("sends statusId, labelIds, projectId and descriptionJson", async () => {
    const s = setup({
      "issues.create": () => ok({ draft: false, issueId: "i", number: 5, key: "RMK-5" }),
    });
    await s.client.issues.create({
      teamKey: "CORE",
      title: "Fix it",
      status: "In Progress",
      labels: ["bug", "Customer"],
      project: "Importer",
      priority: 2,
      specDocKey: "doc-3",
      description: "Steps:\n\n1. one\n2. two\n",
    });
    const body = s.calls.find((c) => c.route === "issues.create")!.body;
    expect(body).toMatchObject({
      teamKey: "CORE",
      title: "Fix it",
      statusId: "s2",
      labelIds: ["l1", "l-ws"],
      projectId: "p1",
      priority: 2,
      specDocKey: "DOC-3",
    });
    expect(JSON.parse(body.descriptionJson).type).toBe("doc");
  });

  it("stops before the request when the description has an unsupported construct", async () => {
    const s = setup();
    await expect(
      s.client.issues.create({ teamKey: "CORE", title: "t", description: "ok\n\n<b>x</b>\n" }),
    ).rejects.toMatchObject({ line: 3, construct: "html", field: "description" });
    expect(s.calls).toHaveLength(0);
  });

  it("reads the issue's team to resolve names in an update, and clears with null", async () => {
    const s = setup({
      "issues.get": () =>
        ok({ issue: { scopeKey: "team:t1" }, lease: null, description: null, branchName: "b" }),
      "issues.update": () => ok({ rev: 3 }),
    });
    await s.client.issues.update("RMK-9", {
      patch: { status: "done", labels: ["bug"], project: null, title: "New" },
    });
    expect(s.routesCalled().filter((r) => r !== "agent.whoami")).toEqual([
      "issues.get",
      "issues.update",
    ]);
    expect(s.calls.at(-1)!.body.patch).toEqual({
      title: "New",
      statusId: "s3",
      labelIds: ["l1"],
      projectId: null,
    });
  });

  it("needs no read of the issue when the patch has no names, and refuses an empty update", async () => {
    const s = setup({ "issues.update": () => ok({ rev: 3 }) });
    await s.client.issues.update("RMK-9", { patch: { title: "x", assigneeMemberId: null } });
    expect(s.routesCalled()).toEqual(["issues.update"]);
    await expect(s.client.issues.update("RMK-9", {})).rejects.toMatchObject({ reason: "missing" });
  });
});

describe("Markdown on reads", () => {
  it("returns the description and the doc body as Markdown next to the raw JSON", async () => {
    const paragraph = (text: string) => ({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text }] }],
    });
    const s = setup({
      "issues.get": () =>
        ok({
          issue: { key: "RMK-1" },
          lease: null,
          description: { doc: paragraph("Hello"), bodyRev: 4 },
          branchName: "b",
        }),
      "docs.get": () =>
        ok({ doc: { key: "DOC-1" }, bodyRev: 2, content: paragraph("Doc text"), links: [] }),
    });
    const issue = await s.client.issues.get("rmk-1");
    expect(issue.descriptionMarkdown?.trim()).toBe("Hello");
    expect(issue.description?.bodyRev).toBe(4);
    const doc = await s.client.docs.get("doc-1");
    expect(doc.markdown.trim()).toBe("Doc text");
  });

  it("gives a doc with no body an empty Markdown string", async () => {
    const s = setup({ "docs.get": () => ok({ doc: {}, bodyRev: 0, content: null, links: [] }) });
    expect((await s.client.docs.get("DOC-1")).markdown).toBe("");
  });
});

describe("workflow", () => {
  it("gets and applies a document, and clears the cached context after a real apply only", async () => {
    let clock = 0;
    const s = setup(
      {
        "workflow.get": () => ok({ statuses: [], rules: [], unlinkedRepoRules: [] }),
        "workflow.apply": () => ok({ changes: [] }),
      },
      { now: () => clock },
    );
    const shown = await s.client.workflow.get({ teamKey: "core" });
    expect(shown).toEqual({ statuses: [], rules: [], unlinkedRepoRules: [] });
    expect(s.routesCalled()).toEqual(["agent.whoami", "workflow.get"]);
    expect(s.calls[1]!.body).toEqual({ teamKey: "CORE" });

    const document = { statuses: [{ name: "Triage", category: "backlog" as const }] };
    await s.client.workflow.apply({ teamKey: "core", document, dryRun: true });
    expect(s.calls.at(-1)!.body).toEqual({ teamKey: "CORE", document, dryRun: true });
    await s.client.workflow.apply({ teamKey: "core", document });
    expect(s.calls.at(-1)!.body).toEqual({ teamKey: "CORE", document });
    expect(s.routesCalled().filter((route) => route === "agent.whoami")).toHaveLength(1);

    clock += 1_000;
    await s.client.resolveTeamKey("core");
    expect(s.routesCalled().filter((route) => route === "agent.whoami")).toHaveLength(2);
  });
});

describe("docs writes", () => {
  it("creates with a body on its own operationId and converts baseMarkdown for a merge", async () => {
    const s = setup({
      "docs.create": () => ok({ draft: false, docId: "d", number: 4, key: "DOC-4", bodyRev: 1 }),
      "docs.update": () => ok({ rev: 2, merged: true }),
    });
    const created = await s.client.docs.create({
      title: "Spec",
      teamKey: "core",
      markdown: "# Spec\n",
    });
    const create = s.calls.find((c) => c.route === "docs.create")!.body;
    expect(create).toMatchObject({ teamKey: "CORE", title: "Spec" });
    expect(create.body.operationId).toMatch(UUID_V7);
    expect(create.body.operationId).not.toBe(create.operationId);
    expect(created.bodyOperationId).toBe(create.body.operationId);

    await s.client.docs.update("DOC-4", {
      body: { markdown: "# Spec v2\n", baseMarkdown: "# Spec\n", baseBodyRev: 1 },
    });
    const update = s.calls.find((c) => c.route === "docs.update")!.body;
    expect(update.body.baseBodyRev).toBe(1);
    expect(update.body.content.type).toBe("doc");
    expect(update.body.baseContent.type).toBe("doc");
    await expect(s.client.docs.update("DOC-4", {})).rejects.toMatchObject({ reason: "missing" });
  });
});

describe("drafts.proposeDocUpdate", () => {
  it("parks a body change as a doc update op carrying the content and the base as JSON text", async () => {
    const s = setup({ "drafts.create": () => ok({ changesetId: "cs", opCount: 1 }) });
    const content = { type: "doc", content: [{ type: "paragraph" }] } as never;
    const result = await s.client.drafts.proposeDocUpdate({
      changesetId: "cs",
      doc: { id: "doc-1", scopeKey: "team:t1" },
      baseBodyRev: 3,
      content,
      baseContent: content,
      patch: { title: "New" },
    });
    expect(result.opCount).toBe(1);
    expect(result.operationId).toMatch(UUID_V7);
    const body = s.calls.find((c) => c.route === "drafts.create")!.body;
    expect(body.op).toMatchObject({
      opType: "update",
      targetKind: "doc",
      targetId: "doc-1",
      targetScopeKey: "team:t1",
      baseRev: 3,
      patch: { title: "New", contentJson: JSON.stringify(content) },
    });
    expect(body.op.patch.baseContentJson).toBe(JSON.stringify(content));
  });
});
