import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BASE, KEY, makeEnv } from "./harness";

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
