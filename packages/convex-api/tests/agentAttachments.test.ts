import { newLogicalId } from "@rumik/domain/scope";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../convex/_generated/api";
import { AGENT_ROUTES } from "../convex/lib/agentRoutes";
import { urlExpiry } from "../convex/lib/attachmentFiles";
import { seedAgent } from "./agentHelpers";
import { identityFor, newTest, seedWorkspace, type TestConvex } from "./helpers";

// `POST /agent/v1/attachments.get` (AC18): metadata and the member's signed URL for an attachment
// the key can read through its root. Everything else is the same NOT_FOUND.

type Json = Record<string, any>;
type Scope = "read" | "drafts:write" | "publish" | "lease";

beforeEach(() => {
  vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-for-agent-attachments");
});
afterEach(() => {
  vi.unstubAllEnvs();
});

const stubR2 = () => {
  vi.stubEnv("R2_ACCOUNT_ID", "acct");
  vi.stubEnv("R2_ACCESS_KEY_ID", "AKID");
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "secret");
  vi.stubEnv("R2_BUCKET", "rumik-files");
};

async function call(t: TestConvex, key: string, body: unknown) {
  const response = await t.fetch("/agent/v1/attachments.get", {
    method: "POST",
    headers: { authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const parsed = (text === "" ? {} : JSON.parse(text)) as Json;
  return { status: response.status, text, json: (parsed.data ?? {}) as Json, error: parsed.error };
}

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

/**
 * Olivia (team A and B lead) owns the content; Bob (teams A and B) delegates to an agent. Rows are
 * planted in the state `finalize` and a saved body leave them in, so the test covers the route's
 * permission rule, not the upload pipeline.
 */
async function setup(opts: { scopes?: Scope[]; allTeams?: boolean; personalScope?: boolean } = {}) {
  const t = newTest();
  const s = await seedWorkspace(t);
  const w = { workspaceId: s.workspaceId };
  const olivia = t.withIdentity(s.olivia.identity);
  const agent = await seedAgent(t, {
    workspaceId: s.workspaceId,
    memberId: s.bob.memberId,
    scopes: opts.scopes ?? ["read"],
    ...(opts.allTeams === true ? {} : { teamIds: [s.teamA] }),
    ...(opts.personalScope === undefined ? {} : { personalScope: opts.personalScope }),
  });
  const issue = async (teamId: string) => {
    const issueId = newLogicalId();
    await olivia.mutation(api.issues.createIssue, {
      ...w,
      operationId: newLogicalId(),
      issueId,
      teamId,
      title: "With a file",
    });
    return issueId;
  };
  const doc = async (scopeKey: string) => {
    const docId = newLogicalId();
    await olivia.mutation(api.docs.createDoc, {
      ...w,
      operationId: newLogicalId(),
      docId,
      scopeKey,
      title: "A doc",
    });
    return docId;
  };
  let seed = 0;
  /** An attachment row of a root, as `finalize` and a saved body leave it. */
  const attachment = (
    root: { kind: "issue" | "doc"; id: string },
    over: {
      state?: "pending" | "attached" | "orphaned";
      workspaceId?: string;
      fileName?: string;
    } = {},
  ) =>
    t.run(async (ctx) => {
      const id = newLogicalId();
      const bytes = Uint8Array.from([...PNG, ++seed]);
      await ctx.db.insert("attachments", {
        id,
        workspaceId: over.workspaceId ?? s.workspaceId,
        rootKind: root.kind,
        rootId: root.id,
        storageId: await ctx.storage.store(new Blob([bytes as BlobPart])),
        contentType: "image/png",
        size: bytes.length,
        sha256: `h${seed}`,
        ...(over.fileName === undefined ? {} : { fileName: over.fileName }),
        uploadedBy: { kind: "member", id: s.olivia.memberId },
        state: over.state ?? "attached",
        createdAt: Date.now(),
        ...(over.state === "orphaned" ? { orphanedAt: Date.now() } : { attachedAt: Date.now() }),
      });
      return id;
    });
  /** A real issue in a second workspace, which the key's workspace cannot see. */
  const foreignIssue = async () => {
    const mallory = t.withIdentity(identityFor("mallory@example.com"));
    const other = await mallory.mutation(api.workspaces.createWorkspace, {
      name: "Other",
      slug: "other",
      issuePrefix: "OTH",
      timezone: "UTC",
      displayName: "Mallory",
      firstTeam: { name: "Team O", key: "TMO" },
    });
    const teamO = await t.run(async (ctx) => {
      const row = await ctx.db
        .query("teams")
        .withIndex("by_ws_key", (q) => q.eq("workspaceId", other.workspaceId).eq("key", "TMO"))
        .first();
      return row!.id;
    });
    const issueId = newLogicalId();
    await mallory.mutation(api.issues.createIssue, {
      workspaceId: other.workspaceId,
      operationId: newLogicalId(),
      issueId,
      teamId: teamO,
      title: "Foreign",
    });
    return { workspaceId: other.workspaceId, issueId };
  };
  /** An R2 row of an issue; `verified` is whether `finalize` has set `finalizedAt`. */
  const r2Row = (rootId: string, verified: boolean) =>
    t.run(async (ctx) => {
      const id = newLogicalId();
      await ctx.db.insert("attachments", {
        id,
        workspaceId: s.workspaceId,
        rootKind: "issue",
        rootId,
        store: "r2",
        key: `files/${id}`,
        ...(verified ? { finalizedAt: Date.now() } : {}),
        contentType: "video/mp4",
        fileName: "demo.mp4",
        size: 4096,
        sha256: "A".repeat(43) + "=",
        uploadedBy: { kind: "member", id: s.olivia.memberId },
        state: "attached",
        createdAt: Date.now(),
        attachedAt: Date.now(),
      });
      return id;
    });
  const ask = (attachmentId: string, key = agent.key) => call(t, key, { attachmentId });
  return { t, s, w, olivia, agent, issue, doc, attachment, foreignIssue, r2Row, ask };
}

const NOT_FOUND = { status: 404, error: { code: "NOT_FOUND" } };

describe("AC18: attachments.get is a read route in the table and the catalog", () => {
  it("is listed with the read scope and a content model function", () => {
    const route = AGENT_ROUTES.find((entry) => entry.name === "attachments.get");
    expect(route).toBeDefined();
    expect(route?.scope).toBe("read");
    expect(route?.kind).toBe("read");
    expect(route?.models).toContain("model/agentAttachments:getAttachmentForAgent");
  });

  it("appears in agent.catalog as callable only with the read scope", async () => {
    const reads = await setup();
    const onlyLease = await setup({ scopes: ["lease"] });
    const catalog = async (x: Awaited<ReturnType<typeof setup>>) => {
      const response = await x.t.fetch("/agent/v1/agent.catalog", {
        method: "POST",
        headers: { authorization: `Bearer ${x.agent.key}` },
        body: "{}",
      });
      const body = (await response.json()) as { data: { routes: Json[] } };
      return body.data.routes.find((entry) => entry.name === "attachments.get");
    };
    expect(await catalog(reads)).toMatchObject({
      path: "/agent/v1/attachments.get",
      scope: "read",
      callable: true,
      args: [{ name: "attachmentId", required: true }],
    });
    expect(await catalog(onlyLease)).toMatchObject({ callable: false });
  });
});

describe("AC18: what a key can read", () => {
  it("returns metadata and the signed URL a member gets, for an issue image and a doc file", async () => {
    const x = await setup();
    const issueFile = await x.attachment(
      { kind: "issue", id: await x.issue(x.s.teamA) },
      { fileName: "shot.png" },
    );
    const docFile = await x.attachment({ kind: "doc", id: await x.doc(`team:${x.s.teamA}`) });
    const result = await x.ask(issueFile);
    expect(result.status).toBe(200);
    expect(result.json.attachment).toMatchObject({
      id: issueFile,
      rootKind: "issue",
      state: "attached",
      contentType: "image/png",
      size: PNG.length + 1,
      fileName: "shot.png",
    });
    expect(result.json.attachment.expiresAt).toBeGreaterThan(Date.now());
    expect(result.json.attachment.expiresAt).toBeLessThanOrEqual(urlExpiry(Date.now()));
    // The test deployment has no site origin, so the URL is a path; a real one is absolute.
    const url = new URL(result.json.attachment.url, "https://x.convex.site");
    expect(url.pathname).toBe(`/files/v1/${issueFile}`);
    expect(url.searchParams.get("exp")).toBe(String(result.json.attachment.expiresAt));
    // The URL is the member's: the existing signed route serves it with no key.
    const served = await x.t.fetch(`${url.pathname}${url.search}`);
    expect(served.status).toBe(200);
    expect((await served.arrayBuffer()).byteLength).toBe(PNG.length + 1);
    expect((await x.ask(docFile)).json.attachment).toMatchObject({ id: docFile, rootKind: "doc" });
  });

  it("hands out the URL the member's resolveUrls returns for the same row", async () => {
    const x = await setup();
    const issueId = await x.issue(x.s.teamA);
    const id = await x.attachment({ kind: "issue", id: issueId });
    const bob = x.t.withIdentity(x.s.bob.identity);
    const member = await bob.query(api.attachments.resolveUrls, {
      ...x.w,
      rootKind: "issue",
      rootId: issueId,
      window: Math.floor(Date.now() / 3_600_000),
    });
    expect((await x.ask(id)).json.attachment.url).toBe(member.urls[id]);
  });

  it("gives an R2 row the hour-signed GET, and none for a row `finalize` has not verified", async () => {
    stubR2();
    const x = await setup();
    const rootId = await x.issue(x.s.teamA);
    const id = await x.r2Row(rootId, true);
    const first = (await x.ask(id)).json.attachment;
    const url = new URL(first.url);
    expect(url.host).toBe("acct.r2.cloudflarestorage.com");
    expect(url.pathname).toBe(`/rumik-files/files/${id}`);
    expect(first).toMatchObject({ contentType: "video/mp4", fileName: "demo.mp4", size: 4096 });
    // The same hour gives the same URL, as for a member.
    expect((await x.ask(id)).json.attachment.url).toBe(first.url);
    expect(await x.ask(await x.r2Row(rootId, false))).toMatchObject(NOT_FOUND);
  });

  it("reads an orphaned row like an attached one", async () => {
    const x = await setup();
    const id = await x.attachment(
      { kind: "issue", id: await x.issue(x.s.teamA) },
      { state: "orphaned" },
    );
    expect((await x.ask(id)).json.attachment).toMatchObject({ id, state: "orphaned" });
  });
});

describe("AC18: a missing scope is FORBIDDEN", () => {
  it("refuses a key without read, even for a readable attachment", async () => {
    const x = await setup({ scopes: ["lease", "drafts:write", "publish"] });
    const id = await x.attachment({ kind: "issue", id: await x.issue(x.s.teamA) });
    const result = await x.ask(id);
    expect(result.status).toBe(403);
    expect(result.error).toMatchObject({ code: "FORBIDDEN", data: { reason: "scope" } });
  });
});

describe("AC18: every unreadable case is the same NOT_FOUND", () => {
  it("answers one body for each case, and none leaks which one it was", async () => {
    stubR2();
    const x = await setup();
    const olivia = x.s.olivia.memberId;

    const foreign = await x.foreignIssue();
    const teamAIssue = await x.issue(x.s.teamA);
    const cases: Record<string, string> = {
      missing: newLogicalId(),
      pending: await x.attachment({ kind: "issue", id: teamAIssue }, { state: "pending" }),
      "other workspace": await x.attachment(
        { kind: "issue", id: foreign.issueId },
        { workspaceId: foreign.workspaceId },
      ),
      // A row that claims this workspace but whose root lives in another one.
      "root in another workspace": await x.attachment({ kind: "issue", id: foreign.issueId }),
      // A row whose root does not exist.
      "missing root": await x.attachment({ kind: "issue", id: newLogicalId() }),
      "unverified R2 row": await x.r2Row(teamAIssue, false),
      // The key's teamIds is [team A]: Bob is in team B, the key is not.
      "other team": await x.attachment({ kind: "issue", id: await x.issue(x.s.teamB) }),
      "other team doc": await x.attachment({ kind: "doc", id: await x.doc(`team:${x.s.teamB}`) }),
      // A private draft doc of another member (and of the delegator, without personalScope).
      "personal draft": await x.attachment({ kind: "doc", id: await x.doc(`user:${olivia}`) }),
    };
    const bobDraft = x.t.withIdentity(x.s.bob.identity);
    const bobDocId = newLogicalId();
    await bobDraft.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId: bobDocId,
      scopeKey: `user:${x.s.bob.memberId}`,
      title: "Bob's draft",
    });
    cases["delegator's draft without personalScope"] = await x.attachment({
      kind: "doc",
      id: bobDocId,
    });

    const answers: Record<string, { status: number; text: string }> = {};
    for (const [name, id] of Object.entries(cases)) {
      const result = await x.ask(id);
      expect(result, name).toMatchObject(NOT_FOUND);
      answers[name] = { status: result.status, text: result.text };
    }
    // One body for all of them, so an id cannot be probed for which case it falls in.
    expect(new Set(Object.values(answers).map((a) => a.text)).size).toBe(1);
  });

  it("reads the delegator's own draft with personalScope, and still never a stranger's", async () => {
    const x = await setup({ personalScope: true });
    const bob = x.t.withIdentity(x.s.bob.identity);
    const docId = newLogicalId();
    await bob.mutation(api.docs.createDoc, {
      ...x.w,
      operationId: newLogicalId(),
      docId,
      scopeKey: `user:${x.s.bob.memberId}`,
      title: "Bob's draft",
    });
    const mine = await x.attachment({ kind: "doc", id: docId });
    const strangers = await x.attachment({
      kind: "doc",
      id: await x.doc(`user:${x.s.olivia.memberId}`),
    });
    expect((await x.ask(mine)).json.attachment).toMatchObject({ id: mine });
    expect(await x.ask(strangers)).toMatchObject(NOT_FOUND);
  });

  it("a key limited to team A cannot read team B's attachment, a key for all teams can", async () => {
    const limited = await setup();
    const all = await setup({ allTeams: true });
    const statuses = async (x: Awaited<ReturnType<typeof setup>>) => {
      const a = await x.attachment({ kind: "issue", id: await x.issue(x.s.teamA) });
      const b = await x.attachment({ kind: "issue", id: await x.issue(x.s.teamB) });
      return [(await x.ask(a)).status, (await x.ask(b)).status];
    };
    expect(await statuses(limited)).toEqual([200, 404]);
    expect(await statuses(all)).toEqual([200, 200]);
  });

  it("reads a doc of another team through a grant to the key's team, until it is revoked", async () => {
    const x = await setup();
    const docId = await x.doc(`team:${x.s.teamB}`);
    const id = await x.attachment({ kind: "doc", id: docId });
    expect(await x.ask(id)).toMatchObject(NOT_FOUND);
    await x.olivia.mutation(api.docGrants.grantToTeam, {
      ...x.w,
      operationId: newLogicalId(),
      grantId: newLogicalId(),
      docId,
      granteeTeamId: x.s.teamA,
      role: "view",
    });
    expect((await x.ask(id)).json.attachment).toMatchObject({ id, rootKind: "doc" });
    await x.olivia.mutation(api.docGrants.revokeDocGrant, {
      ...x.w,
      docId,
      granteeTeamId: x.s.teamA,
    });
    expect(await x.ask(id)).toMatchObject(NOT_FOUND);
  });

  it("a revoked key is refused before the attachment is read", async () => {
    const t = newTest();
    const s = await seedWorkspace(t);
    const revoked = await seedAgent(t, {
      workspaceId: s.workspaceId,
      memberId: s.bob.memberId,
      scopes: ["read"],
      revokedAt: Date.now() - 1000,
    });
    const result = await call(t, revoked.key, { attachmentId: newLogicalId() });
    expect(result.status).toBe(401);
    expect(result.error).toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("refuses an id that is not a UUIDv7 with VALIDATION naming the argument", async () => {
    const x = await setup();
    const result = await call(x.t, x.agent.key, { attachmentId: "not-an-id" });
    expect(result.status).toBe(400);
    expect(result.error).toMatchObject({ code: "VALIDATION", data: { field: "attachmentId" } });
  });
});
