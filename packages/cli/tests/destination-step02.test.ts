import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { RUMIK_CLOUD_SITE_URL } from "@rumik/domain/deployment";
import { describe, expect, it } from "vitest";
import { FakeServer, KEY, makeEnv, type Env } from "./harness";

const URL_A = "https://server-a.example";
const URL_B = "https://server-b.example";
const URL_C = "https://server-c.example";
const URL_D = "https://server-d.example";
const KEY_A = KEY;
const KEY_A2 = `rmk_${"e".repeat(43)}`;
const KEY_B = `rmk_${"b".repeat(43)}`;
const KEY_B2 = `rmk_${"f".repeat(43)}`;
const KEY_C = `rmk_${"c".repeat(43)}`;
const KEY_D = `rmk_${"d".repeat(43)}`;
const KEY_CLOUD = `rmk_${"g".repeat(43)}`;

const sameOrigin = (url: string, base: string): boolean =>
  new URL(url).origin === new URL(base).origin;

const configFile = (home: string) => join(home, ".config", "rumik", "config.json");
const linkFile = (cwd: string) => join(cwd, "rumik.json");

function writeConfig(env: Env, value: unknown): void {
  mkdirSync(join(env.home, ".config", "rumik"), { recursive: true, mode: 0o700 });
  writeFileSync(configFile(env.home), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function readConfig(env: Env): any {
  return JSON.parse(readFileSync(configFile(env.home), "utf8"));
}

function writeLink(env: Env, value: unknown): void {
  mkdirSync(join(env.cwd, ".git"), { recursive: true });
  writeFileSync(linkFile(env.cwd), `${JSON.stringify(value)}\n`);
}

const PROFILES = {
  a: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
  b: { url: URL_B, apiKey: KEY_B, workspaceId: "ws-b", workspace: "server-b" },
};

function twoServers(options: { defaultProfile?: string | null; link?: boolean } = {}) {
  const serverA = new FakeServer({
    baseUrl: URL_A,
    workspace: { id: "ws-a", name: "Server A", slug: "server-a", issuePrefix: "SA" },
    teams: ["CORE"],
  });
  const serverB = new FakeServer({
    baseUrl: URL_B,
    workspace: { id: "ws-b", name: "Server B", slug: "server-b", issuePrefix: "SB" },
    teams: ["CORE", "TEAM1"],
  });
  serverA.validKeys = new Set([KEY_A, KEY_A2]);
  serverB.validKeys = new Set([KEY_B, KEY_B2]);
  const env = makeEnv({ env: {}, servers: [serverA, serverB] });
  const defaultProfile = options.defaultProfile === undefined ? "a" : options.defaultProfile;
  writeConfig(env, {
    ...(defaultProfile === null ? {} : { default: defaultProfile }),
    profiles: PROFILES,
  });
  if (options.link !== false) {
    writeLink(env, { workspace: "server-a", workspaceId: "ws-a", team: "CORE" });
  }
  return { env, serverA, serverB };
}

describe("RUMIK_URL=cloud and --url cloud", () => {
  function cloudEnv(envValues: Record<string, string>) {
    const cloud = new FakeServer({
      baseUrl: RUMIK_CLOUD_SITE_URL,
      workspace: { id: "ws-c", name: "Cloud", slug: "cloud-ws", issuePrefix: "CL" },
      teams: ["CORE"],
    });
    cloud.validKeys = new Set([KEY_CLOUD]);
    const env = makeEnv({ env: envValues, servers: [cloud] });
    return { env, cloud };
  }

  it("acceptance 10: RUMIK_URL=cloud reaches Rumik Cloud for commands", async () => {
    const { env, cloud } = cloudEnv({ RUMIK_URL: "cloud", RUMIK_API_KEY: KEY_CLOUD });
    const r = await env.rumik(["whoami", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.workspace.slug).toBe("cloud-ws");
    expect(cloud.calls[0]?.url).toBe(`${RUMIK_CLOUD_SITE_URL}/agent/v1/agent.whoami`);
    expect(cloud.calls[0]?.authorization).toBe(`Bearer ${KEY_CLOUD}`);
  });

  it("acceptance 10: RUMIK_URL=cloud works for auth login and stores the real URL", async () => {
    const { env, cloud } = cloudEnv({ RUMIK_URL: "cloud", RUMIK_API_KEY: KEY_CLOUD });
    const r = await env.rumik(["auth", "login", "--json"]);
    expect(r.code).toBe(0);
    expect(cloud.calls[0]?.url).toBe(`${RUMIK_CLOUD_SITE_URL}/agent/v1/agent.whoami`);
    expect(readConfig(env).profiles.default).toEqual({
      url: RUMIK_CLOUD_SITE_URL,
      apiKey: KEY_CLOUD,
      workspaceId: "ws-c",
      workspace: "cloud-ws",
    });
  });

  it("acceptance 10: --url cloud works for auth login", async () => {
    const { env, cloud } = cloudEnv({});
    const r = await env.rumik(["auth", "login", "--url", "cloud", "--key", KEY_CLOUD, "--json"]);
    expect(r.code).toBe(0);
    expect(cloud.calls[0]?.url).toBe(`${RUMIK_CLOUD_SITE_URL}/agent/v1/agent.whoami`);
    expect(readConfig(env).profiles.default.url).toBe(RUMIK_CLOUD_SITE_URL);
  });

  it("acceptance 10: a key alone in the environment is an error", async () => {
    const { env, cloud } = cloudEnv({ RUMIK_API_KEY: KEY_CLOUD });
    const r = await env.rumik(["whoami"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("RUMIK_URL");
    expect(cloud.calls).toHaveLength(0);
  });

  it("keeps the Cloud guard and suggests --url cloud", async () => {
    const serverA = new FakeServer({
      baseUrl: URL_A,
      workspace: { id: "ws-a", name: "Server A", slug: "server-a", issuePrefix: "SA" },
      teams: ["CORE"],
    });
    serverA.validKeys = new Set([KEY_A]);
    const env = makeEnv({ env: {}, servers: [serverA] });
    writeConfig(env, {
      default: "default",
      profiles: {
        default: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
      },
    });
    const r = await env.rumik(["auth", "login", "--key", KEY_A2]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--url cloud");
    expect(r.err).toContain("--url");
    expect(serverA.calls).toHaveLength(0);
  });

  it("with --url cloud and a self-hosted default, saves under the slug and keeps default", async () => {
    const cloud = new FakeServer({
      baseUrl: RUMIK_CLOUD_SITE_URL,
      workspace: { id: "ws-cloud", name: "Cloud", slug: "cloud-ws", issuePrefix: "CL" },
      teams: ["CORE"],
    });
    cloud.validKeys = new Set([KEY_CLOUD]);
    const env = makeEnv({ env: {}, servers: [cloud] });
    writeConfig(env, {
      default: "default",
      profiles: {
        default: {
          url: URL_A,
          apiKey: KEY_A,
          workspaceId: "ws-a",
          workspace: "server-a",
        },
      },
    });
    const r = await env.rumik(["auth", "login", "--url", "cloud", "--key", KEY_CLOUD, "--json"]);
    expect(r.code).toBe(0);
    const stored = readConfig(env);
    expect(stored.default).toBe("default");
    expect(stored.profiles.default).toEqual({
      url: URL_A,
      apiKey: KEY_A,
      workspaceId: "ws-a",
      workspace: "server-a",
    });
    expect(stored.profiles["cloud-ws"]).toEqual({
      url: RUMIK_CLOUD_SITE_URL,
      apiKey: KEY_CLOUD,
      workspaceId: "ws-cloud",
      workspace: "cloud-ws",
    });
  });
});

describe("login names", () => {
  function loginEnv() {
    const serverA = new FakeServer({
      baseUrl: URL_A,
      workspace: { id: "ws-a", name: "Server A", slug: "server-a", issuePrefix: "SA" },
      teams: ["CORE"],
    });
    const serverB = new FakeServer({
      baseUrl: URL_B,
      workspace: { id: "ws-b", name: "Server B", slug: "server-b", issuePrefix: "SB" },
      teams: ["CORE"],
    });
    serverA.validKeys = new Set([KEY_A, KEY_A2]);
    serverB.validKeys = new Set([KEY_B, KEY_B2]);
    const env = makeEnv({ env: {}, servers: [serverA, serverB] });
    return { env, serverA, serverB };
  }

  it("acceptance 11: --profile saves a free name, a same workspace and replaces another workspace", async () => {
    const { env } = loginEnv();
    const free = await env.rumik([
      "auth",
      "login",
      "--url",
      URL_A,
      "--key",
      KEY_A,
      "--profile",
      "work",
    ]);
    expect(free.code).toBe(0);
    expect(readConfig(env).profiles.work).toMatchObject({
      url: URL_A,
      apiKey: KEY_A,
      workspaceId: "ws-a",
      workspace: "server-a",
    });

    const same = await env.rumik([
      "auth",
      "login",
      "--url",
      URL_A,
      "--key",
      KEY_A2,
      "--profile",
      "work",
    ]);
    expect(same.code).toBe(0);
    expect(readConfig(env).profiles.work.apiKey).toBe(KEY_A2);

    const other = await env.rumik([
      "auth",
      "login",
      "--url",
      URL_B,
      "--key",
      KEY_B,
      "--profile",
      "work",
    ]);
    expect(other.code).toBe(0);
    expect(readConfig(env).profiles.work).toMatchObject({
      url: URL_B,
      apiKey: KEY_B,
      workspaceId: "ws-b",
      workspace: "server-b",
    });
  });

  it("acceptance 11: RUMIK_PROFILE saves free and same, refuses another workspace", async () => {
    {
      const { env } = loginEnv();
      env.env.RUMIK_PROFILE = "work";
      const r = await env.rumik(["auth", "login", "--url", URL_A, "--key", KEY_A]);
      expect(r.code).toBe(0);
      expect(readConfig(env).profiles.work.workspace).toBe("server-a");
    }
    {
      const { env } = loginEnv();
      writeConfig(env, {
        profiles: {
          work: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
        },
      });
      env.env.RUMIK_PROFILE = "work";
      const r = await env.rumik(["auth", "login", "--url", URL_A, "--key", KEY_A2]);
      expect(r.code).toBe(0);
      expect(readConfig(env).profiles.work.apiKey).toBe(KEY_A2);
    }
    {
      const { env, serverA, serverB } = loginEnv();
      writeConfig(env, {
        profiles: {
          work: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
        },
      });
      const before = readFileSync(configFile(env.home), "utf8");
      env.env.RUMIK_PROFILE = "work";
      const r = await env.rumik(["auth", "login", "--url", URL_B, "--key", KEY_B]);
      expect(r.code).toBe(2);
      expect(r.err).toContain("--profile");
      expect(readFileSync(configFile(env.home), "utf8")).toBe(before);
      expect(serverA.calls).toHaveLength(0);
      expect(serverB.callsTo("agent.whoami")).toHaveLength(1);
      expect(serverB.calls.every((call) => call.authorization === `Bearer ${KEY_B}`)).toBe(true);
    }
  });

  it("acceptance 11: without a name, default when free or same, the slug when default is another workspace", async () => {
    {
      const { env } = loginEnv();
      const r = await env.rumik(["auth", "login", "--url", URL_A, "--key", KEY_A]);
      expect(r.code).toBe(0);
      expect(readConfig(env).profiles.default.workspace).toBe("server-a");
    }
    {
      const { env } = loginEnv();
      writeConfig(env, {
        default: "default",
        profiles: {
          default: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
        },
      });
      const r = await env.rumik(["auth", "login", "--url", URL_A, "--key", KEY_A2]);
      expect(r.code).toBe(0);
      const stored = readConfig(env);
      expect(stored.default).toBe("default");
      expect(stored.profiles.default.apiKey).toBe(KEY_A2);
      expect(Object.keys(stored.profiles)).toEqual(["default"]);
    }
    {
      const { env } = loginEnv();
      writeConfig(env, {
        default: "default",
        profiles: {
          default: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
        },
      });
      const r = await env.rumik(["auth", "login", "--url", URL_B, "--key", KEY_B]);
      expect(r.code).toBe(0);
      const stored = readConfig(env);
      expect(stored.default).toBe("default");
      expect(stored.profiles.default.url).toBe(URL_A);
      expect(stored.profiles["server-b"]).toMatchObject({
        url: URL_B,
        apiKey: KEY_B,
        workspaceId: "ws-b",
        workspace: "server-b",
      });
    }
  });

  it("acceptance 11: stops with --profile when the slug holds another workspace", async () => {
    const serverA = new FakeServer({
      baseUrl: URL_A,
      workspace: { id: "ws-a", name: "Server A", slug: "server-a", issuePrefix: "SA" },
      teams: ["CORE"],
    });
    const serverB = new FakeServer({
      baseUrl: URL_B,
      workspace: { id: "ws-b", name: "Server B", slug: "server-b", issuePrefix: "SB" },
      teams: ["CORE"],
    });
    const serverC = new FakeServer({
      baseUrl: URL_C,
      workspace: { id: "ws-c", name: "Server C", slug: "server-c", issuePrefix: "SC" },
      teams: ["CORE"],
    });
    serverA.validKeys = new Set([KEY_A, KEY_A2]);
    serverB.validKeys = new Set([KEY_B, KEY_B2]);
    serverC.validKeys = new Set([KEY_C]);
    const env = makeEnv({ env: {}, servers: [serverA, serverB, serverC] });
    writeConfig(env, {
      default: "default",
      profiles: {
        default: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
        "server-b": { url: URL_C, apiKey: KEY_C, workspaceId: "ws-c", workspace: "server-c" },
      },
    });
    const before = readFileSync(configFile(env.home), "utf8");
    const r = await env.rumik(["auth", "login", "--url", URL_B, "--key", KEY_B]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--profile");
    expect(readFileSync(configFile(env.home), "utf8")).toBe(before);
    expect(serverB.callsTo("agent.whoami")).toHaveLength(1);
  });

  it("keeps concurrent config changes made while login probes", async () => {
    const { env, serverA, serverB } = loginEnv();
    writeConfig(env, {
      default: "default",
      profiles: {
        default: { url: URL_A, apiKey: KEY_A },
        work: { url: URL_B, apiKey: KEY_B, workspaceId: "ws-b", workspace: "server-b" },
      },
    });
    let changed = false;
    const fetch = async (url: string, init: RequestInit) => {
      const auth = new Headers(init.headers as Record<string, string>).get("authorization");
      if (!changed && sameOrigin(url, URL_A) && auth === `Bearer ${KEY_A}`) {
        changed = true;
        writeConfig(env, {
          default: "work",
          profiles: {
            default: { url: URL_A, apiKey: KEY_A },
            work: { url: URL_B, apiKey: KEY_B, workspaceId: "ws-b", workspace: "server-b" },
            other: { url: URL_A, apiKey: KEY_A2, workspaceId: "ws-a", workspace: "server-a" },
          },
        });
      }
      return sameOrigin(url, URL_A) ? serverA.fetch(url, init) : serverB.fetch(url, init);
    };
    const r = await env.rumik(["auth", "login", "--url", URL_A, "--key", KEY_A2], { fetch });
    expect(r.code).toBe(0);
    const stored = readConfig(env);
    expect(stored.default).toBe("work");
    expect(stored.profiles.other).toMatchObject({
      url: URL_A,
      apiKey: KEY_A2,
      workspaceId: "ws-a",
    });
    expect(stored.profiles.default).toEqual({
      url: URL_A,
      apiKey: KEY_A2,
      workspaceId: "ws-a",
      workspace: "server-a",
    });
  });

  it("checks login naming rules against the config after probing", async () => {
    const serverA = new FakeServer({
      baseUrl: URL_A,
      workspace: { id: "ws-a", name: "Server A", slug: "server-a", issuePrefix: "SA" },
      teams: ["CORE"],
    });
    const serverB = new FakeServer({
      baseUrl: URL_B,
      workspace: { id: "ws-b", name: "Server B", slug: "server-b", issuePrefix: "SB" },
      teams: ["CORE"],
    });
    const serverC = new FakeServer({
      baseUrl: URL_C,
      workspace: { id: "ws-c", name: "Server C", slug: "server-c", issuePrefix: "SC" },
      teams: ["CORE"],
    });
    serverA.validKeys = new Set([KEY_A, KEY_A2]);
    serverB.validKeys = new Set([KEY_B, KEY_B2]);
    serverC.validKeys = new Set([KEY_C]);
    const env = makeEnv({ env: {}, servers: [serverA, serverB, serverC] });
    writeConfig(env, {
      default: "default",
      profiles: {
        default: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
        "server-b": { url: URL_B, apiKey: KEY_B },
      },
    });
    let changed = false;
    const fetch = async (url: string, init: RequestInit) => {
      const auth = new Headers(init.headers as Record<string, string>).get("authorization");
      if (!changed && sameOrigin(url, URL_B) && auth === `Bearer ${KEY_B}`) {
        changed = true;
        writeConfig(env, {
          default: "default",
          profiles: {
            default: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
            "server-b": { url: URL_C, apiKey: KEY_C, workspaceId: "ws-c", workspace: "server-c" },
            other: { url: URL_A, apiKey: KEY_A2, workspaceId: "ws-a", workspace: "server-a" },
          },
        });
      }
      if (sameOrigin(url, URL_A)) return serverA.fetch(url, init);
      if (sameOrigin(url, URL_B)) return serverB.fetch(url, init);
      return serverC.fetch(url, init);
    };
    const r = await env.rumik(["auth", "login", "--url", URL_B, "--key", KEY_B2], { fetch });
    expect(r.code).toBe(2);
    expect(r.err).toContain("--profile");
    const stored = readConfig(env);
    expect(stored.profiles.other).toMatchObject({ url: URL_A, apiKey: KEY_A2 });
    expect(stored.profiles["server-b"]).toMatchObject({
      url: URL_C,
      apiKey: KEY_C,
      workspaceId: "ws-c",
      workspace: "server-c",
    });
  });

  it("acceptance 11: asks an unverified name's own server and treats no answer as another workspace", async () => {
    {
      const { env, serverA, serverB } = loginEnv();
      writeConfig(env, {
        default: "default",
        profiles: { default: { url: URL_A, apiKey: KEY_A } },
      });
      const r = await env.rumik(["auth", "login", "--url", URL_A, "--key", KEY_A2]);
      expect(r.code).toBe(0);
      const stored = readConfig(env);
      expect(stored.default).toBe("default");
      expect(stored.profiles.default).toEqual({
        url: URL_A,
        apiKey: KEY_A2,
        workspaceId: "ws-a",
        workspace: "server-a",
      });
      expect(serverA.calls.every((call) => call.route === "agent.whoami")).toBe(true);
      expect(serverA.calls[0]?.authorization).toBe(`Bearer ${KEY_A2}`);
      expect(serverA.calls[1]?.authorization).toBe(`Bearer ${KEY_A}`);
      expect(serverB.calls).toHaveLength(0);
    }
    {
      const { env, serverA, serverB } = loginEnv();
      writeConfig(env, {
        default: "default",
        profiles: { default: { url: URL_A, apiKey: KEY_A } },
      });
      serverA.failOnce.set(
        "agent.whoami",
        new Response(JSON.stringify({ error: { code: "INTERNAL", message: "down", data: {} } }), {
          status: 500,
        }),
      );
      const r = await env.rumik(["auth", "login", "--url", URL_B, "--key", KEY_B]);
      expect(r.code).toBe(0);
      const stored = readConfig(env);
      expect(stored.default).toBe("default");
      expect(stored.profiles.default.url).toBe(URL_A);
      expect(stored.profiles["server-b"].workspace).toBe("server-b");
      expect(serverA.calls.every((call) => call.authorization === `Bearer ${KEY_A}`)).toBe(true);
      expect(serverB.calls.every((call) => call.authorization === `Bearer ${KEY_B}`)).toBe(true);
    }
  });

  it("acceptance 11: same id on another server is another workspace", async () => {
    const serverB = new FakeServer({
      baseUrl: URL_B,
      workspace: { id: "ws-a", name: "Server B", slug: "server-b", issuePrefix: "SB" },
      teams: ["CORE"],
    });
    serverB.validKeys = new Set([KEY_B]);
    const serverA = new FakeServer({
      baseUrl: URL_A,
      workspace: { id: "ws-a", name: "Server A", slug: "server-a", issuePrefix: "SA" },
      teams: ["CORE"],
    });
    serverA.validKeys = new Set([KEY_A]);
    const env = makeEnv({ env: {}, servers: [serverA, serverB] });
    writeConfig(env, {
      default: "default",
      profiles: {
        default: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
      },
    });
    const r = await env.rumik(["auth", "login", "--url", URL_B, "--key", KEY_B]);
    expect(r.code).toBe(0);
    const stored = readConfig(env);
    expect(stored.default).toBe("default");
    expect(stored.profiles["server-b"].url).toBe(URL_B);
  });

  it("acceptance 11: refuses a slug that is not a valid profile name", async () => {
    const serverB = new FakeServer({
      baseUrl: URL_B,
      workspace: { id: "ws-b", name: "Server B", slug: "bad slug", issuePrefix: "SB" },
      teams: ["CORE"],
    });
    serverB.validKeys = new Set([KEY_B]);
    const serverA = new FakeServer({
      baseUrl: URL_A,
      workspace: { id: "ws-a", name: "Server A", slug: "server-a", issuePrefix: "SA" },
      teams: ["CORE"],
    });
    serverA.validKeys = new Set([KEY_A]);
    const env = makeEnv({ env: {}, servers: [serverA, serverB] });
    const config = {
      default: "default",
      profiles: {
        default: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
      },
    };
    writeConfig(env, config);
    const before = readFileSync(configFile(env.home), "utf8");
    const r = await env.rumik(["auth", "login", "--url", URL_B, "--key", KEY_B]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--profile");
    expect(readFileSync(configFile(env.home), "utf8")).toBe(before);
  });

  it("acceptance 11: --no-verify stops on an existing name without --profile and leaves the file unchanged", async () => {
    const { env, serverA, serverB } = loginEnv();
    writeConfig(env, {
      default: "default",
      profiles: {
        default: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
      },
    });
    const before = readFileSync(configFile(env.home), "utf8");
    const r = await env.rumik(["auth", "login", "--url", URL_A, "--key", KEY_A2, "--no-verify"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("--profile");
    expect(readFileSync(configFile(env.home), "utf8")).toBe(before);
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);

    env.env.RUMIK_PROFILE = "default";
    const viaEnv = await env.rumik([
      "auth",
      "login",
      "--url",
      URL_A,
      "--key",
      KEY_A2,
      "--profile",
      "work",
      "--no-verify",
    ]);
    expect(viaEnv.code).toBe(0);
    expect(readConfig(env).profiles.work.apiKey).toBe(KEY_A2);
  });

  it("acceptance 11: --no-verify saves a free name without a request", async () => {
    const { env, serverA } = loginEnv();
    const r = await env.rumik([
      "auth",
      "login",
      "--url",
      URL_A,
      "--key",
      KEY_A,
      "--profile",
      "fresh",
      "--no-verify",
    ]);
    expect(r.code).toBe(0);
    expect(readConfig(env).profiles.fresh).toEqual({ url: URL_A, apiKey: KEY_A });
    expect(serverA.calls).toHaveLength(0);
  });
});

describe("workspace lists in report commands (acceptance 13)", () => {
  function reportEnv(defaultProfile: string | null) {
    const { env, serverA, serverB } = twoServers({ defaultProfile, link: false });
    serverA.coveredTeams = ["CORE"];
    serverB.coveredTeams = ["CORE"];
    return { env, serverA, serverB };
  }

  it("with a default and no link, doctor, auth status, whoami and context list both workspaces", async () => {
    const { env, serverA } = reportEnv("a");
    const doctor = await env.rumik(["doctor", "--json"]);
    expect(doctor.code).toBe(0);
    expect(doctor.json.workspaces).toEqual([
      { profile: "a", workspace: "server-a", default: true },
      { profile: "b", workspace: "server-b", default: false },
    ]);
    expect(doctor.json.ok).toBe(true);

    const status = await env.rumik(["auth", "status", "--json"]);
    expect(status.code).toBe(0);
    expect(status.json.workspaces).toEqual([
      { profile: "a", workspace: "server-a", default: true },
      { profile: "b", workspace: "server-b", default: false },
    ]);
    expect(status.json.mismatch.reason).toBe("destination_required");

    serverA.calls.length = 0;
    const who = await env.rumik(["whoami", "--json"]);
    expect(who.code).toBe(0);
    expect(who.json.workspaces).toEqual([
      { profile: "a", workspace: "server-a", default: true },
      { profile: "b", workspace: "server-b", default: false },
    ]);
    expect(who.json.mismatch.reason).toBe("destination_required");
    expect(serverA.callsTo("agent.whoami")).toHaveLength(1);

    const context = await env.rumik(["context", "--json"]);
    expect(context.code).toBe(0);
    expect(context.json.workspaces).toEqual([
      { profile: "a", workspace: "server-a", default: true },
      { profile: "b", workspace: "server-b", default: false },
    ]);
  });

  it("without a default and no link, doctor and auth status answer, whoami and context stop", async () => {
    const { env, serverA, serverB } = reportEnv(null);
    const expected = [
      { profile: "a", workspace: "server-a", default: false },
      { profile: "b", workspace: "server-b", default: false },
    ];
    serverA.calls.length = 0;
    serverB.calls.length = 0;

    const status = await env.rumik(["auth", "status", "--json"]);
    expect(status.code).toBe(0);
    expect(status.json.workspaces).toEqual(expected);
    expect(status.json.reason).toBe("destination_required");
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);

    const doctor = await env.rumik(["doctor", "--json"]);
    expect(doctor.json.workspaces).toEqual(expected);
    const credentials = doctor.json.checks.find((c: { name: string }) => c.name === "credentials");
    expect(credentials.status).toBe("fail");
    expect(doctor.out + doctor.err).toMatch(/no default/i);

    const who = await env.rumik(["whoami", "--json"]);
    expect(who.code).toBe(2);
    expect(who.json.error.reason).toBe("destination_required");
    expect(who.json.error.candidates.map((c: { workspace: string }) => c.workspace)).toEqual([
      "server-a",
      "server-b",
    ]);

    const context = await env.rumik(["context", "--json"]);
    expect(context.code).toBe(2);
    expect(context.json.error.reason).toBe("destination_required");

    const link = await env.rumik(["link", "--json"]);
    expect(link.code).toBe(2);
    expect(link.json.error.reason).toBe("destination_required");
  });

  it("shows a link mismatch in report commands instead of stopping", async () => {
    const serverA = new FakeServer({
      baseUrl: URL_A,
      workspace: { id: "ws-a", name: "Server A", slug: "server-a", issuePrefix: "SA" },
      teams: ["CORE"],
    });
    const serverB = new FakeServer({
      baseUrl: URL_B,
      workspace: { id: "ws-b", name: "Server B", slug: "server-b", issuePrefix: "SB" },
      teams: ["CORE"],
    });
    serverA.validKeys = new Set([KEY_A]);
    serverB.validKeys = new Set([KEY_B]);
    const env = makeEnv({ env: {}, servers: [serverA, serverB] });
    writeConfig(env, {
      default: "a",
      profiles: {
        a: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
      },
    });
    writeLink(env, { workspace: "server-b", workspaceId: "ws-b", team: "CORE" });

    const who = await env.rumik(["whoami", "--json"]);
    expect(who.code).toBe(0);
    expect(who.json.mismatch.reason).toBe("no_profile_for_link");
    expect(who.json.workspaces).toEqual([{ profile: "a", workspace: "server-a", default: true }]);
    expect(serverA.callsTo("agent.whoami")).toHaveLength(1);
    expect(serverB.calls).toHaveLength(0);

    const status = await env.rumik(["auth", "status", "--json"]);
    expect(status.code).toBe(0);
    expect(status.json.mismatch.reason).toBe("no_profile_for_link");
    expect(status.json.workspaces).toHaveLength(1);
  });

  it("auth status makes zero requests with unverified profiles, no default, a link and env vars", async () => {
    const { env, serverA, serverB } = reportEnv(null);
    writeConfig(env, {
      profiles: {
        a: { url: URL_A, apiKey: KEY_A },
        b: { url: URL_B, apiKey: KEY_B },
      },
    });
    writeLink(env, { workspace: "server-b", workspaceId: "ws-b", team: "CORE" });
    env.env.RUMIK_URL = URL_A;
    env.env.RUMIK_API_KEY = KEY_A;
    serverA.calls.length = 0;
    serverB.calls.length = 0;
    const r = await env.rumik(["auth", "status", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.workspaces).toEqual([
      { profile: "a", workspace: "unknown", default: false },
      { profile: "b", workspace: "unknown", default: false },
    ]);
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);
  });
});

describe("team_elsewhere (acceptance 4 and 12)", () => {
  function teamEnv() {
    const serverA = new FakeServer({
      baseUrl: URL_A,
      workspace: { id: "ws-a", name: "Server A", slug: "server-a", issuePrefix: "SA" },
      teams: ["CORE"],
    });
    const serverB = new FakeServer({
      baseUrl: URL_B,
      workspace: { id: "ws-b", name: "Server B", slug: "server-b", issuePrefix: "SB" },
      teams: ["CORE", "TEAM1"],
    });
    const serverC = new FakeServer({
      baseUrl: URL_C,
      workspace: { id: "ws-c", name: "Server C", slug: "server-c", issuePrefix: "SC" },
      teams: ["CORE"],
    });
    const serverD = new FakeServer({
      baseUrl: URL_D,
      workspace: { id: "ws-d", name: "Server D", slug: "server-d", issuePrefix: "SD" },
      teams: ["CORE"],
    });
    serverA.validKeys = new Set([KEY_A]);
    serverB.validKeys = new Set([KEY_B]);
    serverC.validKeys = new Set([KEY_C]);
    serverD.validKeys = new Set([KEY_D]);
    const env = makeEnv({ env: {}, servers: [serverA, serverB, serverC, serverD] });
    writeConfig(env, {
      default: "a",
      profiles: {
        a: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
        b: { url: URL_B, apiKey: KEY_B, workspaceId: "ws-b", workspace: "server-b" },
        c: { url: URL_C, apiKey: KEY_C },
        d: { url: URL_D, apiKey: KEY_D },
      },
    });
    writeLink(env, {
      workspace: "server-a",
      workspaceId: "ws-a",
      team: "CORE",
      queue: "Todo",
    });
    return { env, serverA, serverB, serverC, serverD };
  }

  it("acceptance 4 and 12: answers team_elsewhere with B as the candidate and sends no write", async () => {
    const { env, serverA, serverB } = teamEnv();
    const r = await env.rumik([
      "issues",
      "create",
      "--team",
      "TEAM1",
      "--title",
      "Never",
      "--json",
    ]);
    expect(r.code).toBe(2);
    expect(r.json.error).toMatchObject({
      code: "VALIDATION",
      reason: "team_elsewhere",
      candidates: [{ workspace: "server-b", teams: ["TEAM1"] }],
    });
    expect(r.json.error.hint).toBeDefined();
    expect(serverA.callsTo("issues.create")).toHaveLength(0);
    expect(serverB.callsTo("issues.create")).toHaveLength(0);
    expect(serverA.calls.every((call) => call.authorization === `Bearer ${KEY_A}`)).toBe(true);
    expect(serverB.calls.every((call) => call.authorization === `Bearer ${KEY_B}`)).toBe(true);

    const human = await env.rumik(["issues", "create", "--team", "TEAM1", "--title", "Never"]);
    expect(human.code).toBe(2);
    expect(human.err).toContain("server-b");
    expect(human.err).toContain("TEAM1");
  });

  it("asks every other profile's own server, skipping one that never answers, with no write", async () => {
    const { env, serverA, serverB, serverC, serverD } = teamEnv();
    serverC.coveredTeams = ["CORE", "TEAM1"];
    serverD.coveredTeams = ["CORE", "TEAM1"];
    serverD.failOnce.set(
      "agent.whoami",
      new Response(JSON.stringify({ error: { code: "INTERNAL", message: "down", data: {} } }), {
        status: 500,
      }),
    );
    const r = await env.rumik([
      "issues",
      "create",
      "--team",
      "TEAM1",
      "--title",
      "Never",
      "--json",
    ]);
    expect(r.code).toBe(2);
    expect(r.json.error.reason).toBe("team_elsewhere");
    expect(r.json.error.candidates.map((c: { workspace: string }) => c.workspace).sort()).toEqual([
      "server-b",
      "server-c",
    ]);
    expect(serverA.calls.every((call) => call.authorization === `Bearer ${KEY_A}`)).toBe(true);
    expect(serverB.calls.every((call) => call.authorization === `Bearer ${KEY_B}`)).toBe(true);
    expect(serverC.calls.every((call) => call.authorization === `Bearer ${KEY_C}`)).toBe(true);
    expect(serverD.calls.every((call) => call.authorization === `Bearer ${KEY_D}`)).toBe(true);
    expect(serverD.callsTo("agent.whoami")).toHaveLength(1);
    for (const server of [serverA, serverB, serverC, serverD]) {
      expect(server.callsTo("issues.create")).toHaveLength(0);
    }
  });

  it("issues next --team TEAM1 --start answers team_elsewhere and claims nothing", async () => {
    const { env, serverA, serverB } = teamEnv();
    const r = await env.rumik(["issues", "next", "--team", "TEAM1", "--start", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error.reason).toBe("team_elsewhere");
    expect(r.json.error.candidates.map((c: { workspace: string }) => c.workspace)).toEqual([
      "server-b",
    ]);
    expect(serverA.callsTo("issues.start")).toHaveLength(0);
    expect(serverB.callsTo("issues.start")).toHaveLength(0);
  });

  it("import linear ENG-1 --team TEAM1 answers team_elsewhere before reading Linear", async () => {
    const { env, serverA, serverB } = teamEnv();
    env.env.LINEAR_API_KEY = "lin_api_test_key";
    let linearCalls = 0;
    const r = await env.rumik(["import", "linear", "ENG-1", "--team", "TEAM1", "--json"], {
      linearFetch: async () => {
        linearCalls += 1;
        throw new Error("Linear should not be read");
      },
    });
    expect(r.code).toBe(2);
    expect(r.json.error.reason).toBe("team_elsewhere");
    expect(r.json.error.candidates.map((c: { workspace: string }) => c.workspace)).toEqual([
      "server-b",
    ]);
    expect(linearCalls).toBe(0);
    expect(serverA.callsTo("issues.create")).toHaveLength(0);
    expect(serverB.callsTo("issues.create")).toHaveLength(0);
  });

  it("link --team TEAM1 answers team_elsewhere and leaves the link unchanged", async () => {
    const { env, serverA, serverB } = teamEnv();
    const before = readFileSync(linkFile(env.cwd), "utf8");
    const r = await env.rumik(["link", "--team", "TEAM1", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error.reason).toBe("team_elsewhere");
    expect(r.json.error.candidates.map((c: { workspace: string }) => c.workspace)).toEqual([
      "server-b",
    ]);
    expect(readFileSync(linkFile(env.cwd), "utf8")).toBe(before);
    expect(serverA.callsTo("issues.create")).toHaveLength(0);
    expect(serverB.callsTo("issues.create")).toHaveLength(0);
  });

  it("does not ask other servers when the active key lacks read", async () => {
    const { env, serverA, serverB } = teamEnv();
    serverA.scopes = ["publish"];
    const r = await env.rumik(["issues", "next", "--team", "TEAM1", "--start", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error).toMatchObject({
      code: "VALIDATION",
      reason: "usage",
      field: "status",
    });
    expect(r.json.error.reason).not.toBe("team_elsewhere");
    expect(serverB.callsTo("agent.whoami")).toHaveLength(0);
  });
});
