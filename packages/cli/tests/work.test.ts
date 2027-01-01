import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeServer, makeEnv, type Env } from "./harness";

const snap = (env: Env) => join(env.cwd, ".rumik", "sessions", "ws-1", "CORE-11.json");

describe("comments", () => {
  it("lists comments and adds one", async () => {
    const env = makeEnv();
    env.server.humanComment("CORE-11", "From Bob.");
    const add = await env.rumik([
      "comments",
      "add",
      "CORE-11",
      "--body",
      "Fixed in core-11-fix-login.",
    ]);
    expect(add.code).toBe(0);
    expect(add.out).toMatch(/Commented on CORE-11 \[c-\d+\]/);
    const list = await env.rumik(["comments", "list", "CORE-11"]);
    expect(list.out).toContain("From Bob.");
    expect(list.out).toContain("Fixed in core-11-fix-login.");
    const json = await env.rumik(["comments", "list", "CORE-11", "--json"]);
    expect(json.json.comments).toHaveLength(2);
  });

  it("replies to a comment and reads the text from a file or stdin", async () => {
    const env = makeEnv({ stdin: "Via stdin.\n" });
    const id = env.server.humanComment("CORE-11", "Question?");
    await env.rumik(["comments", "add", "CORE-11", "--body-file", "-", "--reply-to", id]);
    const sent = env.server.callsTo("comments.create")[0]!.body;
    expect(sent.parentCommentId).toBe(id);
    expect(sent.body).toBe("Via stdin.\n");
    expect(typeof sent.operationId).toBe("string");
  });

  it("needs text, and the publish scope", async () => {
    const env = makeEnv();
    const empty = await env.rumik(["comments", "add", "CORE-11"]);
    expect(empty.code).toBe(2);
    const server = new FakeServer();
    server.scopes = ["read", "lease"];
    const limited = makeEnv({ server });
    const denied = await limited.rumik(["comments", "add", "CORE-11", "--body", "x"]);
    expect(denied.code).toBe(3);
  });
});

describe("leases", () => {
  it("renews with the token from the snapshot and moves the stored expiry", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    const token = JSON.parse(readFileSync(snap(env), "utf8")).leaseToken;
    env.server.now += 10 * 60_000;
    const r = await env.rumik([
      "leases",
      "renew",
      "CORE-11",
      "--ttl",
      "30",
      "--run-url",
      "https://ci/2",
    ]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("the lease now ends 2026-12-17T10:40:00Z");
    expect(env.server.callsTo("leases.renew")[0]!.body).toMatchObject({
      key: "CORE-11",
      leaseToken: token,
      ttlMinutes: 30,
      runUrl: "https://ci/2",
    });
    const stored = JSON.parse(readFileSync(snap(env), "utf8"));
    expect(stored.lease.expiresAt).toBe(Date.UTC(2026, 11, 17, 10, 40, 0));
  });

  it("takes --lease-token when there is no snapshot", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    const token = JSON.parse(readFileSync(snap(env), "utf8")).leaseToken;
    const other = makeEnv({ server: env.server });
    const r = await other.rumik(["leases", "renew", "CORE-11", "--lease-token", token]);
    expect(r.code).toBe(0);
  });

  it("without a token says how to get one", async () => {
    const env = makeEnv();
    const r = await env.rumik(["leases", "renew", "CORE-11"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("rumik issues start CORE-11");
    expect(env.server.calls).toHaveLength(0);
  });

  it("a wrong token is a permission error", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    const r = await env.rumik([
      "leases",
      "renew",
      "CORE-11",
      "--lease-token",
      "wrong-token-wrong-token",
    ]);
    expect(r.code).toBe(3);
  });

  it("release frees the lease and deletes the snapshot unless asked to keep it", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    const kept = await env.rumik(["leases", "release", "CORE-11", "--keep-snapshot", "--json"]);
    expect(kept.json).toMatchObject({ key: "CORE-11", released: true, snapshotDeleted: false });
    expect(existsSync(snap(env))).toBe(true);
    const again = makeEnv({ server: env.server });
    // Start again (the lease is free), then release and drop the snapshot.
    await again.rumik(["issues", "start", "CORE-11"]);
    const r = await again.rumik(["leases", "release", "CORE-11"]);
    expect(r.out).toContain("Session snapshot deleted.");
    expect(existsSync(snap(again))).toBe(false);
    expect(env.server.issues.get("CORE-11")!.holder).toBeNull();
  });
});

describe("drafts", () => {
  it("publishes the changeset a draft create returned", async () => {
    const server = new FakeServer();
    server.scopes = ["read", "drafts:write"];
    const env = makeEnv({ server });
    const created = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "Draft",
      "--json",
    ]);
    const changesetId = created.json.changesetId as string;
    expect(created.json.draft).toBe(true);
    server.scopes = ["read", "drafts:write", "publish"];
    const r = await env.rumik(["drafts", "publish", changesetId, "--json"]);
    expect(r.code).toBe(0);
    expect(r.json).toMatchObject({ changesetId, published: true });
  });

  it("needs the publish scope and a known changeset", async () => {
    const server = new FakeServer();
    server.scopes = ["read", "drafts:write"];
    const env = makeEnv({ server });
    expect((await env.rumik(["drafts", "publish", "cs-1"])).code).toBe(3);
    server.scopes.push("publish");
    expect((await env.rumik(["drafts", "publish", "cs-404"])).code).toBe(1);
  });
});
