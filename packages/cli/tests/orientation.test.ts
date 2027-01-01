import { readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { GUIDE } from "../src/guide";
import { COMMANDS } from "../src/main";
import { BASE, FakeServer, makeEnv } from "./harness";

describe("whoami", () => {
  it("prints a readable summary", async () => {
    const env = makeEnv();
    const r = await env.rumik(["whoami"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("agent:     Claude (agent-1)");
    expect(r.out).toContain("acts for:  Ana");
    expect(r.out).toContain("CORE (Core), WEB (Web)");
    expect(env.server.callsTo("agent.whoami")[0]!.client).toBe("cli");
  });

  it("--json is the stable-keyed object and the same bytes twice", async () => {
    const env = makeEnv();
    const a = await env.rumik(["whoami", "--json"]);
    const b = await env.rumik(["whoami", "--json"]);
    expect(a.out).toBe(b.out);
    expect(a.out.endsWith("\n")).toBe(true);
    expect(Object.keys(a.json)).toEqual(Object.keys(a.json).toSorted());
    expect(a.json.scopes).toContain("lease");
  });
});

describe("context", () => {
  it("lists statuses, labels and projects per team", async () => {
    const env = makeEnv();
    const r = await env.rumik(["context"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("In Progress (started)");
    expect(r.out).toContain("Bug, API");
    expect(r.out).toContain("Importer");
  });

  it("caches the answer on disk for a short time and --refresh bypasses it", async () => {
    const env = makeEnv();
    await env.rumik(["context", "--json"]);
    await env.rumik(["context", "--json"]);
    expect(env.server.callsTo("agent.whoami")).toHaveLength(1);
    await env.rumik(["context", "--refresh", "--json"]);
    expect(env.server.callsTo("agent.whoami")).toHaveLength(2);
    // The cache is a 0600 file under the cache dir, never in the working directory.
    expect(readdirSync(env.cwd)).toEqual([]);
  });

  it("refetches once the cache is older than its lifetime", async () => {
    const env = makeEnv();
    await env.rumik(["context", "--json"]);
    env.server.now += 10 * 60_000;
    await env.rumik(["context", "--json"]);
    expect(env.server.callsTo("agent.whoami")).toHaveLength(2);
  });

  it("filters to one team and rejects an unknown one with the valid keys", async () => {
    const env = makeEnv();
    const one = await env.rumik(["context", "--team", "core", "--json"]);
    expect(one.json.teams.map((t: { teamKey: string }) => t.teamKey)).toEqual(["CORE"]);
    const bad = await env.rumik(["context", "--team", "NOPE"]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("CORE");
    expect(bad.err).toContain("WEB");
  });
});

describe("guide", () => {
  it("prints the guide without any credential or request", async () => {
    const env = makeEnv({ env: {} });
    const r = await env.rumik(["guide"]);
    expect(r.code).toBe(0);
    expect(r.out).toBe(GUIDE.endsWith("\n") ? GUIDE : `${GUIDE}\n`);
    expect(env.server.calls).toHaveLength(0);
  });

  it("stays near 400 tokens and carries the five Markdown rules", () => {
    const words = GUIDE.split(/\s+/).length;
    expect(words).toBeLessThan(450);
    expect(words).toBeGreaterThan(200);
    expect(GUIDE).toContain("[[CORE-11]]");
    expect(GUIDE).toMatch(/MARKDOWN/);
    const rules = GUIDE.slice(GUIDE.indexOf("MARKDOWN"));
    expect(rules.match(/^\s*[1-9]\. /gm)).toHaveLength(5);
  });

  it("names the repository link and --workspace", () => {
    expect(GUIDE).toContain("rumik.json");
    expect(GUIDE).toContain("--workspace");
  });

  it("only names commands that exist", () => {
    const known = new Set(COMMANDS.map((c) => c.path.join(" ")));
    const groups = new Set(COMMANDS.map((c) => c.path[0]!));
    const mentioned = [...GUIDE.matchAll(/\brumik ([a-z]+)(?: ([a-z]+))?/g)];
    expect(mentioned.length).toBeGreaterThan(10);
    for (const [, first, second] of mentioned) {
      const single = known.has(first!);
      const pair = second !== undefined && known.has(`${first} ${second}`);
      expect(
        single || pair || (groups.has(first!) && second === undefined),
        `rumik ${first} ${second}`,
      ).toBe(true);
    }
    for (const bare of ["docs list", "docs get", "docs create", "docs update", "docs publish"]) {
      expect(known.has(bare)).toBe(true);
    }
  });
});

describe("doctor", () => {
  it("passes on a healthy setup", async () => {
    const env = makeEnv();
    const r = await env.rumik(["doctor", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.ok).toBe(true);
    expect(r.json.checks.map((c: { name: string }) => c.name)).toEqual([
      "credentials",
      "url",
      "key",
      "connection",
      "scopes",
      "context",
      "version",
    ]);
    expect(r.json.checks.every((c: { status: string }) => c.status === "ok")).toBe(true);
  });

  it("warns about a missing scope and says what it unlocks", async () => {
    const server = new FakeServer();
    server.scopes = ["read"];
    const env = makeEnv({ server });
    const r = await env.rumik(["doctor"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/WARN\s+scopes/);
    expect(r.out).toContain("missing");
    expect(r.out).toContain("lease");
  });

  it("does not warn when the optional workflow:write scope is missing", async () => {
    const server = new FakeServer();
    server.scopes = ["read", "drafts:write", "publish", "lease"];
    const env = makeEnv({ server });
    const r = await env.rumik(["doctor", "--json"]);
    expect(r.code).toBe(0);
    const scopes = r.json.checks.find((check: { name: string }) => check.name === "scopes");
    expect(scopes.status).toBe("ok");
    expect(scopes.detail).not.toContain("all four");
    expect(scopes.detail).toContain("read");
  });

  it("warns when the key expires within a week", async () => {
    const server = new FakeServer();
    server.keyExpiresAt = server.now + 2 * 86_400_000;
    const env = makeEnv({ server });
    const r = await env.rumik(["doctor", "--json"]);
    const expiry = r.json.checks.find((c: { name: string }) => c.name === "expiry");
    expect(expiry.status).toBe("warn");
  });

  it("exits 3 with the failed check when the key is refused", async () => {
    const env = makeEnv({ env: { RUMIK_URL: BASE, RUMIK_API_KEY: `rmk_${"z".repeat(43)}` } });
    const r = await env.rumik(["doctor"]);
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/FAIL\s+connection/);
    expect(r.out).toMatch(/SKIPPED\s+scopes/i);
  });

  it("exits 3 and skips the network when there are no credentials", async () => {
    const env = makeEnv({ env: {} });
    const r = await env.rumik(["doctor"]);
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/FAIL\s+credentials/);
    expect(env.server.calls).toHaveLength(0);
  });

  it("exits 3 and skips the network when only one env var is set, even with a stored profile", async () => {
    const env = makeEnv({ env: {} });
    const key = `rmk_${"d".repeat(43)}`;
    env.server.validKeys.add(key);
    expect((await env.rumik(["auth", "login", "--url", BASE, "--key", key])).code).toBe(0);
    env.server.calls.length = 0;

    env.env.RUMIK_API_KEY = key;
    const r = await env.rumik(["doctor"]);
    expect(r.code).toBe(3);
    expect(r.out).toMatch(/FAIL\s+credentials/);
    expect(r.out).toContain("RUMIK_URL");
    expect(r.out + r.err).not.toContain(key);
    expect(env.server.calls).toHaveLength(0);
  });

  it("uses the explicit --profile over RUMIK_URL and RUMIK_API_KEY", async () => {
    const profileUrl = "https://profile-doc.convex.site";
    const profileKey = `rmk_${"p".repeat(43)}`;
    const env = makeEnv({ env: {}, server: new FakeServer({ baseUrl: profileUrl }) });
    env.server.validKeys.add(profileKey);
    expect(
      (
        await env.rumik([
          "auth",
          "login",
          "--url",
          profileUrl,
          "--key",
          profileKey,
          "--profile",
          "work",
        ])
      ).code,
    ).toBe(0);
    env.server.calls.length = 0;
    env.env.RUMIK_URL = BASE;
    env.env.RUMIK_API_KEY = `rmk_${"z".repeat(43)}`;

    const r = await env.rumik(["doctor", "--profile", "work"]);
    expect(r.code).toBe(0);
    expect(env.server.calls[0]!.url).toBe(`${profileUrl}/agent/v1/agent.whoami`);
    expect(env.server.calls[0]!.authorization).toBe(`Bearer ${profileKey}`);
  });

  it("reports a malformed key without calling the server", async () => {
    const env = makeEnv({ env: { RUMIK_URL: BASE, RUMIK_API_KEY: "rmk_short" } });
    const r = await env.rumik(["doctor", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.checks.find((c: { name: string }) => c.name === "key").status).toBe("fail");
    expect(env.server.calls).toHaveLength(0);
  });

  it("reports an unreachable server as a connection failure", async () => {
    const env = makeEnv();
    const r = await env.rumik(["doctor"], {
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(r.code).toBe(1);
    expect(r.out).toContain("Could not reach the server");
  });
});
