import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BASE, FakeServer, KEY, makeEnv } from "./harness";

const configFile = (home: string) => join(home, ".config", "rumik", "config.json");

describe("auth login", () => {
  it("verifies the key, stores it with mode 0600 and never prints it", async () => {
    const env = makeEnv({ env: {} });
    const r = await env.rumik(["auth", "login", "--url", BASE, "--key", KEY]);
    expect(r.code).toBe(0);
    expect(r.out + r.err).not.toContain(KEY);
    const file = configFile(env.home);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(statSync(join(env.home, ".config", "rumik")).mode & 0o777).toBe(0o700);
    const stored = JSON.parse(readFileSync(file, "utf8"));
    expect(stored.profiles.default).toMatchObject({ url: BASE, apiKey: KEY });
    expect(stored.default).toBe("default");
    expect(env.server.calledRoutes()).toEqual(["agent.whoami"]);
  });

  it("defaults to Cloud only when the URL is omitted", async () => {
    const cloud = "https://adamant-lion-638.convex.site";
    const env = makeEnv({ env: {}, server: new FakeServer({ baseUrl: cloud }) });
    const blank = await env.rumik(["auth", "login", "--url", "  ", "--key", KEY]);
    expect(blank.code).toBe(2);
    expect(env.server.calls).toHaveLength(0);
    expect((await env.rumik(["auth", "login", "--key", KEY])).code).toBe(0);
    expect(env.server.calls[0]?.url).toBe(
      "https://adamant-lion-638.convex.site/agent/v1/agent.whoami",
    );
  });

  it("does not replace a custom profile with Cloud even without verification", async () => {
    const env = makeEnv({ env: {} });
    await env.rumik(["auth", "login", "--url", BASE, "--key", KEY, "--no-verify"]);
    const result = await env.rumik(["auth", "login", "--key", KEY, "--no-verify"]);
    expect(result.code).toBe(2);
    expect(result.err).toContain("--url");
    expect(JSON.parse(readFileSync(configFile(env.home), "utf8")).profiles.default.url).toBe(BASE);
    expect(env.server.calls).toHaveLength(0);
  });

  it("respects XDG_CONFIG_HOME", async () => {
    const env = makeEnv({ env: { XDG_CONFIG_HOME: "/placeholder" } });
    const xdg = join(env.root, "xdg");
    env.env.XDG_CONFIG_HOME = xdg;
    const r = await env.rumik(["auth", "login", "--url", BASE, "--key", KEY]);
    expect(r.code).toBe(0);
    expect(existsSync(join(xdg, "rumik", "config.json"))).toBe(true);
    expect(existsSync(configFile(env.home))).toBe(false);
  });

  it("reads RUMIK_URL and RUMIK_API_KEY as defaults", async () => {
    const env = makeEnv({ env: { RUMIK_URL: BASE, RUMIK_API_KEY: KEY } });
    const r = await env.rumik(["auth", "login"]);
    expect(r.code).toBe(0);
    expect(existsSync(configFile(env.home))).toBe(true);
  });

  it("never mixes flags with RUMIK_URL or RUMIK_API_KEY", async () => {
    const otherUrl = "https://account-b.convex.site";
    const otherKey = `rmk_${"b".repeat(43)}`;
    const env = makeEnv({
      env: { RUMIK_URL: BASE, RUMIK_API_KEY: KEY },
      server: new FakeServer({ baseUrl: otherUrl }),
    });
    env.server.validKeys.add(otherKey);

    const urlOnly = await env.rumik(["auth", "login", "--url", otherUrl]);
    expect(urlOnly.code).toBe(2);
    expect(urlOnly.err).toContain("--key");
    expect(urlOnly.out + urlOnly.err).not.toContain(KEY);
    expect(env.server.calls).toHaveLength(0);

    const keyOnly = await env.rumik(["auth", "login", "--key", otherKey]);
    expect(keyOnly.code).toBe(2);
    expect(keyOnly.err).toContain("--url");
    expect(keyOnly.out + keyOnly.err).not.toContain(otherKey);
    expect(keyOnly.out + keyOnly.err).not.toContain(KEY);
    expect(env.server.calls).toHaveLength(0);

    const explicitBoth = await env.rumik(["auth", "login", "--url", otherUrl, "--key", otherKey]);
    expect(explicitBoth.code).toBe(0);
    expect(env.server.calls).toHaveLength(1);
    expect(env.server.calls[0]!.url).toBe(`${otherUrl}/agent/v1/agent.whoami`);
    expect(env.server.calls[0]!.authorization).toBe(`Bearer ${otherKey}`);
    const stored = JSON.parse(readFileSync(configFile(env.home), "utf8"));
    expect(stored.profiles.default).toEqual({
      url: otherUrl,
      apiKey: otherKey,
      workspaceId: "ws-1",
      workspace: "acme",
    });
  });

  it("refuses a single env var when auth login is called without flags", async () => {
    const onlyUrl = makeEnv({ unset: ["RUMIK_API_KEY"] });
    const r1 = await onlyUrl.rumik(["auth", "login"]);
    expect(r1.code).toBe(2);
    expect(r1.err).toContain("RUMIK_API_KEY");
    expect(r1.err).toContain("RUMIK_URL");
    expect(onlyUrl.server.calls).toHaveLength(0);

    const onlyKey = makeEnv({ unset: ["RUMIK_URL"] });
    const r2 = await onlyKey.rumik(["auth", "login"]);
    expect(r2.code).toBe(2);
    expect(r2.err).toContain("RUMIK_URL");
    expect(r2.err).toContain("RUMIK_API_KEY");
    expect(r2.out + r2.err).not.toContain(KEY);
    expect(onlyKey.server.calls).toHaveLength(0);
  });

  it("does not save a key the server refuses", async () => {
    const env = makeEnv({ env: {} });
    const bad = `rmk_${"b".repeat(43)}`;
    const r = await env.rumik(["auth", "login", "--url", BASE, "--key", bad]);
    expect(r.code).toBe(3);
    expect(existsSync(configFile(env.home))).toBe(false);
  });

  it("rejects a malformed key before any request", async () => {
    const env = makeEnv({ env: {} });
    const r = await env.rumik(["auth", "login", "--url", BASE, "--key", "nope"]);
    expect(r.code).toBe(2);
    expect(env.server.calls).toHaveLength(0);
  });

  it("--no-verify saves without a request", async () => {
    const env = makeEnv({ env: {} });
    const r = await env.rumik(["auth", "login", "--url", BASE, "--key", KEY, "--no-verify"]);
    expect(r.code).toBe(0);
    expect(env.server.calls).toHaveLength(0);
    expect(existsSync(configFile(env.home))).toBe(true);
  });

  it("keeps several profiles and chooses one with --profile", async () => {
    const env = makeEnv({ env: {} });
    await env.rumik(["auth", "login", "--url", BASE, "--key", KEY]);
    await env.rumik(["auth", "login", "--url", BASE, "--key", KEY, "--profile", "staging"]);
    const stored = JSON.parse(readFileSync(configFile(env.home), "utf8"));
    expect(Object.keys(stored.profiles).sort()).toEqual(["default", "staging"]);
    expect(stored.default).toBe("default");
    const r = await env.rumik(["auth", "status", "--profile", "staging", "--json"]);
    expect(r.json.active.profile).toBe("staging");
    const missing = await env.rumik(["auth", "status", "--profile", "nope"]);
    expect(missing.code).toBe(3);
  });
});

describe("auth status", () => {
  it("masks the key and makes no request", async () => {
    const env = makeEnv({ env: {} });
    await env.rumik(["auth", "login", "--url", BASE, "--key", KEY]);
    env.server.calls.length = 0;
    const r = await env.rumik(["auth", "status"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(BASE);
    expect(r.out).toContain("rmk_aaaaaaaa...");
    expect(r.out).not.toContain(KEY);
    expect(env.server.calls).toHaveLength(0);
  });

  it("exits 3 with the fix when nothing is configured", async () => {
    const env = makeEnv({ env: {} });
    const r = await env.rumik(["auth", "status"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("rumik auth login");
  });

  it("the environment wins over the file", async () => {
    const env = makeEnv({ env: {} });
    await env.rumik(["auth", "login", "--url", BASE, "--key", KEY]);
    env.env.RUMIK_URL = "https://other.convex.site";
    env.env.RUMIK_API_KEY = `rmk_${"c".repeat(43)}`;
    const r = await env.rumik(["auth", "status", "--json"]);
    expect(r.json.active.url).toBe("https://other.convex.site");
    expect(r.json.active.source).toEqual({ url: "env", apiKey: "env" });
    expect(r.json.active.keyPrefix).toBe("rmk_cccccccc...");
  });

  it("refuses a config file readable by others", async () => {
    const env = makeEnv({ env: {} });
    const file = configFile(env.home);
    mkdirSync(join(env.home, ".config", "rumik"), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ profiles: { default: { url: BASE, key: KEY } }, default: "default" }),
    );
    chmodSync(file, 0o644);
    const r = await env.rumik(["auth", "status"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("chmod 600");
  });
});

describe("credential source precedence", () => {
  const URL_A = "https://account-a.convex.site";
  const KEY_A = `rmk_${"a".repeat(43)}`;
  const URL_B = "https://account-b.convex.site";
  const KEY_B = `rmk_${"b".repeat(43)}`;
  const URL_ENV = "https://env-ci.convex.site";
  const KEY_ENV = `rmk_${"e".repeat(43)}`;

  async function setupTwoProfiles() {
    const serverA = new FakeServer({ baseUrl: URL_A });
    const serverB = new FakeServer({ baseUrl: URL_B });
    const serverEnv = new FakeServer({ baseUrl: URL_ENV });
    serverA.validKeys.add(KEY_A);
    serverB.validKeys.add(KEY_B);
    serverEnv.validKeys.add(KEY_ENV);
    const env = makeEnv({ env: {}, servers: [serverA, serverB, serverEnv] });
    expect(
      (await env.rumik(["auth", "login", "--url", URL_A, "--key", KEY_A, "--profile", "work"]))
        .code,
    ).toBe(0);
    expect(
      (await env.rumik(["auth", "login", "--url", URL_B, "--key", KEY_B, "--profile", "staging"]))
        .code,
    ).toBe(0);
    for (const server of env.servers) server.calls.length = 0;
    return env;
  }

  it("1. explicit --profile beats both env vars and RUMIK_PROFILE, and errors when missing", async () => {
    const env = await setupTwoProfiles();
    env.env.RUMIK_URL = URL_ENV;
    env.env.RUMIK_API_KEY = KEY_ENV;
    env.env.RUMIK_PROFILE = "work";

    const status = await env.rumik(["auth", "status", "--profile", "staging", "--json"]);
    expect(status.code).toBe(0);
    expect(status.json.active).toMatchObject({
      profile: "staging",
      url: URL_B,
      keyPrefix: "rmk_bbbbbbbb...",
      source: { url: "file", apiKey: "file" },
    });

    const serverB = env.servers[1]!;
    const who = await env.rumik(["whoami", "--profile", "staging"]);
    expect(who.code).toBe(0);
    expect(serverB.calls).toHaveLength(1);
    expect(serverB.calls[0]!.url).toBe(`${URL_B}/agent/v1/agent.whoami`);
    expect(serverB.calls[0]!.authorization).toBe(`Bearer ${KEY_B}`);

    env.unsetEnv("RUMIK_API_KEY");
    const whoPartial = await env.rumik(["whoami", "--profile", "staging"]);
    expect(whoPartial.code).toBe(0);
    expect(serverB.calls).toHaveLength(2);
    expect(serverB.calls[1]!.url).toBe(`${URL_B}/agent/v1/agent.whoami`);
    expect(serverB.calls[1]!.authorization).toBe(`Bearer ${KEY_B}`);

    env.env.RUMIK_API_KEY = KEY_ENV;
    const missing = await env.rumik(["whoami", "--profile", "nope"]);
    expect(missing.code).toBe(3);
    expect(missing.err).toContain("nope");
    expect(missing.out + missing.err).not.toContain(KEY_ENV);
    expect(serverB.calls).toHaveLength(2);
  });

  it("2. both env vars beat RUMIK_PROFILE and the stored default profile", async () => {
    const env = await setupTwoProfiles();
    env.env.RUMIK_URL = URL_ENV;
    env.env.RUMIK_API_KEY = KEY_ENV;
    env.env.RUMIK_PROFILE = "staging";

    const serverEnv = env.servers[2]!;
    const who = await env.rumik(["whoami"]);
    expect(who.code).toBe(0);
    expect(serverEnv.calls).toHaveLength(1);
    expect(serverEnv.calls[0]!.url).toBe(`${URL_ENV}/agent/v1/agent.whoami`);
    expect(serverEnv.calls[0]!.authorization).toBe(`Bearer ${KEY_ENV}`);
  });

  it("3. exactly one env var is an error that names the missing one and never falls through to a profile", async () => {
    const env = await setupTwoProfiles();
    env.env.RUMIK_PROFILE = "staging";
    env.env.RUMIK_URL = URL_ENV;

    const urlOnly = await env.rumik(["whoami"]);
    expect(urlOnly.code).toBe(3);
    expect(urlOnly.err).toContain("RUMIK_API_KEY");
    expect(urlOnly.err).toMatch(/unset\s+RUMIK_URL/i);
    expect(urlOnly.err).toMatch(/set\s+RUMIK_API_KEY/i);
    expect(urlOnly.out + urlOnly.err).not.toContain(KEY_A);
    expect(urlOnly.out + urlOnly.err).not.toContain(KEY_B);
    expect(env.servers.flatMap((server) => server.calls)).toHaveLength(0);

    env.unsetEnv("RUMIK_URL");
    env.env.RUMIK_API_KEY = KEY_ENV;

    const keyOnly = await env.rumik(["whoami"]);
    expect(keyOnly.code).toBe(3);
    expect(keyOnly.err).toContain("RUMIK_URL");
    expect(keyOnly.err).toMatch(/unset\s+RUMIK_API_KEY/i);
    expect(keyOnly.err).toMatch(/set\s+RUMIK_URL/i);
    expect(keyOnly.out + keyOnly.err).not.toContain(KEY_ENV);
    expect(env.servers.flatMap((server) => server.calls)).toHaveLength(0);
  });

  it("4. with no env vars, RUMIK_PROFILE wins, and without it keys for different servers stop", async () => {
    const env = await setupTwoProfiles();
    env.env.RUMIK_PROFILE = "staging";

    const serverB = env.servers[1]!;
    const viaEnvProfile = await env.rumik(["whoami"]);
    expect(viaEnvProfile.code).toBe(0);
    expect(serverB.calls).toHaveLength(1);
    expect(serverB.calls[0]!.url).toBe(`${URL_B}/agent/v1/agent.whoami`);
    expect(serverB.calls[0]!.authorization).toBe(`Bearer ${KEY_B}`);

    env.unsetEnv("RUMIK_PROFILE");
    const serverA = env.servers[0]!;
    const viaDefault = await env.rumik(["whoami"]);
    expect(viaDefault.code).toBe(0);
    expect(serverA.calls).toHaveLength(1);
    expect(serverA.calls[0]!.url).toBe(`${URL_A}/agent/v1/agent.whoami`);
    expect(serverA.calls[0]!.authorization).toBe(`Bearer ${KEY_A}`);

    const stop = await env.rumik(["issues", "list", "--json"]);
    expect(stop.code).toBe(2);
    expect(stop.json.error.reason).toBe("destination_required");
    expect(serverA.callsTo("issues.list")).toHaveLength(0);
    expect(env.servers[1]!.callsTo("issues.list")).toHaveLength(0);
  });
});

describe("auth logout", () => {
  it("removes the profile", async () => {
    const env = makeEnv({ env: {} });
    await env.rumik(["auth", "login", "--url", BASE, "--key", KEY]);
    const r = await env.rumik(["auth", "logout"]);
    expect(r.code).toBe(0);
    const again = await env.rumik(["auth", "status"]);
    expect(again.code).toBe(3);
  });
});
