import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../src/main";
import { FakeServer, KEY, makeEnv, type Env } from "./harness";
import { fakeLinear } from "./fixtures/linear";

const URL_A = "https://server-a.example";
const URL_B = "https://server-b.example";
const KEY_A = KEY;
const KEY_B = `rmk_${"b".repeat(43)}`;

const configFile = (home: string) => join(home, ".config", "rumik", "config.json");
const linkFile = (cwd: string) => join(cwd, "rumik.json");

function writeConfig(env: Env, value: unknown): void {
  const path = configFile(env.home);
  mkdirSync(join(env.home, ".config", "rumik"), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function readConfig(env: Env): any {
  return JSON.parse(readFileSync(configFile(env.home), "utf8"));
}

function writeLink(env: Env, value: unknown): void {
  mkdirSync(join(env.cwd, ".git"), { recursive: true });
  writeFileSync(linkFile(env.cwd), `${JSON.stringify(value)}\n`);
}

function servers(options: { link?: boolean; defaultProfile?: string } = {}) {
  const serverA = new FakeServer({
    baseUrl: URL_A,
    workspace: { id: "ws-a", name: "Server A", slug: "server-a", issuePrefix: "SA" },
    teams: ["CORE", "WEB"],
  });
  const serverB = new FakeServer({
    baseUrl: URL_B,
    workspace: { id: "ws-b", name: "Server B", slug: "server-b", issuePrefix: "SB" },
    teams: ["CORE", "WEB"],
  });
  serverA.validKeys = new Set([KEY_A]);
  serverB.validKeys = new Set([KEY_B]);
  const env = makeEnv({ env: {}, servers: [serverA, serverB] });
  writeConfig(env, {
    ...(options.defaultProfile === undefined ? {} : { default: options.defaultProfile }),
    profiles: {
      a: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
      b: { url: URL_B, apiKey: KEY_B, workspaceId: "ws-b", workspace: "server-b" },
    },
  });
  if (options.defaultProfile === undefined) {
    const config = readConfig(env);
    config.default = "a";
    writeConfig(env, config);
  }
  if (options.link !== false) {
    writeLink(env, { workspace: "server-b", workspaceId: "ws-b", team: "CORE" });
  }
  return { env, serverA, serverB };
}

function reset(...servers: FakeServer[]): void {
  for (const server of servers) server.calls.length = 0;
}

const COMMAND_ARGS: Record<string, string[]> = {
  "auth status": ["auth", "status", "--json"],
  link: ["link", "--json"],
  whoami: ["whoami", "--json"],
  capabilities: ["capabilities", "--json"],
  context: ["context", "--json"],
  doctor: ["doctor", "--json"],
  "issues list": ["issues", "list", "--json"],
  "issues get": ["issues", "get", "CORE-11", "--json"],
  "issues create": ["issues", "create", "--title", "T", "--json"],
  "issues update": ["issues", "update", "CORE-11", "--title", "T2", "--json"],
  "issues start": ["issues", "start", "CORE-11", "--json"],
  "issues next": ["issues", "next", "--status", "Todo", "--json"],
  "issues diff": ["issues", "diff", "CORE-11", "--json"],
  "issues history": ["issues", "history", "CORE-11", "--json"],
  "issues finish": ["issues", "finish", "CORE-11", "--json"],
  "comments list": ["comments", "list", "CORE-11", "--json"],
  "comments add": ["comments", "add", "CORE-11", "--body", "hi", "--json"],
  "leases renew": ["leases", "renew", "CORE-11", "--json"],
  "leases release": ["leases", "release", "CORE-11", "--json"],
  "drafts publish": ["drafts", "publish", "0192c7e0-1d2b-7000-8000-0123456789ab", "--json"],
  "docs list": ["docs", "list", "--team", "CORE", "--json"],
  "docs get": ["docs", "get", "DOC-2", "--json"],
  "docs create": ["docs", "create", "--team", "CORE", "--title", "T", "--json"],
  "docs update": ["docs", "update", "DOC-2", "--title", "New", "--json"],
  "docs publish": ["docs", "publish", "DOC-2", "--team", "CORE", "--json"],
  "docs checkout": ["docs", "checkout", "docs", "--team", "CORE", "--json"],
  "docs push": ["docs", "push", "docs", "--team", "CORE", "--json"],
  "import linear": ["import", "linear", "ENG-1", "--team", "CORE", "--json"],
  "projects list": ["projects", "list", "--team", "CORE", "--json"],
  "projects create": ["projects", "create", "--team", "CORE", "--name", "Trip Planner", "--json"],
  "workflow show": ["workflow", "show", "--team", "CORE", "--json"],
  "workflow apply": [
    "workflow",
    "apply",
    "--team",
    "CORE",
    "--preset",
    "agentic",
    "--dry-run",
    "--json",
  ],
};

const COMMANDS_WITHOUT_REQUEST = new Set(["auth status", "link"]);

describe("the resolver covers every command", () => {
  it("gives every non-local command test arguments", () => {
    const missing = COMMANDS.filter((command) => command.destination !== "local")
      .map((command) => command.path.join(" "))
      .filter((name) => COMMAND_ARGS[name] === undefined);
    expect(missing).toEqual([]);
  });

  it("acceptance 1: in a repository linked to B with A as default, every command reaches only B", async () => {
    for (const command of COMMANDS) {
      const name = command.path.join(" ");
      if (command.destination === "local") continue;
      const args = COMMAND_ARGS[name]!;
      expect(args, name).toBeDefined();
      const { env, serverA, serverB } = servers();
      if (
        name === "issues diff" ||
        name === "issues finish" ||
        name === "leases renew" ||
        name === "leases release"
      ) {
        await env.rumik(["issues", "start", "CORE-11", "--json"]);
      }
      if (name === "docs push") {
        await env.rumik(["docs", "checkout", "docs", "--team", "CORE"]);
        writeFileSync(join(env.cwd, "docs", "new.md"), "# New\n");
      }
      reset(serverA, serverB);
      const extra = name === "import linear" ? { linearFetch: fakeLinear().fetch } : {};
      if (name === "import linear") env.env.LINEAR_API_KEY = "lin_api_test_key";
      const result = await env.rumik(args, extra);
      expect(serverA.calls, `${name}: A received ${JSON.stringify(serverA.calls)}`).toHaveLength(0);
      if (!COMMANDS_WITHOUT_REQUEST.has(name)) {
        expect(
          serverB.calls.length,
          `${name}: expected a request to B (${result.code})`,
        ).toBeGreaterThan(0);
      }
      if (name === "import linear") {
        expect(serverB.callsTo("issues.create"), name).toHaveLength(1);
      }
    }
  });

  it("acceptance 1: an explicit --team still reaches only B", async () => {
    for (const args of [
      ["issues", "list", "--team", "CORE", "--json"],
      ["issues", "create", "--team", "CORE", "--title", "T", "--json"],
    ]) {
      const { env, serverA, serverB } = servers();
      const result = await env.rumik(args);
      expect(result.code).toBe(0);
      expect(serverA.calls).toHaveLength(0);
      expect(serverB.calls.length).toBeGreaterThan(0);
      expect(serverB.callsTo(args[1] === "list" ? "issues.list" : "issues.create")).toHaveLength(1);
    }
  });

  it("acceptance 15: --workspace server-a --team with no value lists A's teams", async () => {
    const { env, serverA, serverB } = servers();
    serverA.coveredTeams = ["CORE", "ONLYA"];
    serverB.coveredTeams = ["CORE", "WEB"];
    const result = await env.rumik([
      "issues",
      "list",
      "--workspace",
      "server-a",
      "--team",
      "--json",
    ]);
    expect(result.code).toBe(2);
    expect(result.json.error.options).toContain("ONLYA");
    expect(result.json.error.options).not.toContain("WEB");
    expect(serverA.calls.every((call) => call.authorization === `Bearer ${KEY_A}`)).toBe(true);
    expect(serverB.calls).toHaveLength(0);
  });
});

describe("destination and key", () => {
  it("acceptance 2: --profile a and an environment key of A are refused in a repository linked to B", async () => {
    {
      const { env, serverA, serverB } = servers();
      const r = await env.rumik([
        "issues",
        "create",
        "--profile",
        "a",
        "--team",
        "CORE",
        "--title",
        "X",
        "--json",
      ]);
      expect(r.code).toBe(3);
      expect(r.json.error.reason).toBe("link_workspace");
      expect(r.json.error.hint).not.toContain("--workspace");
      expect(serverA.calls).toHaveLength(0);
      expect(serverB.calls).toHaveLength(0);
    }
    for (const scopes of [
      ["read", "drafts:write", "publish", "lease", "workflow:write"],
      ["drafts:write"],
    ]) {
      const { env, serverA, serverB } = servers();
      serverA.scopes = scopes;
      env.env.RUMIK_URL = URL_A;
      env.env.RUMIK_API_KEY = KEY_A;
      const r = await env.rumik(["issues", "create", "--team", "CORE", "--title", "X", "--json"]);
      expect(r.code).toBe(3);
      expect(r.json.error.reason).toBe("link_workspace");
      expect(r.json.error.hint).not.toContain("--workspace");
      expect(serverA.calls.length).toBeLessThanOrEqual(1);
      expect(serverA.calls.every((call) => call.authorization === `Bearer ${KEY_A}`)).toBe(true);
      expect(serverB.calls).toHaveLength(0);
    }
  });

  it("tells the user to unset the environment variables when an environment key is refused", async () => {
    for (const { args, reason } of [
      {
        args: ["issues", "list", "--team", "CORE", "--json"],
        reason: "link_workspace",
      },
      {
        args: ["issues", "list", "--workspace", "server-b", "--team", "CORE", "--json"],
        reason: "key_workspace",
      },
    ]) {
      const { env, serverB } = servers();
      env.env.RUMIK_URL = URL_A;
      env.env.RUMIK_API_KEY = KEY_A;
      const r = await env.rumik(args);
      expect(r.code).toBe(3);
      expect(r.json.error.reason).toBe(reason);
      expect(r.json.error.message).toMatch(/unset RUMIK_URL and RUMIK_API_KEY/i);
      expect(r.json.error.message).toContain("stored profile");
      expect(JSON.stringify(r.json.error)).not.toContain(KEY_A);
      expect(JSON.stringify(r.json.error)).not.toContain(URL_A);
      expect(r.json.error.hint).not.toContain("--workspace");
      expect(serverB.calls).toHaveLength(0);
    }

    {
      const { env } = servers();
      const r = await env.rumik([
        "issues",
        "list",
        "--workspace",
        "server-b",
        "--profile",
        "a",
        "--team",
        "CORE",
        "--json",
      ]);
      expect(r.code).toBe(3);
      expect(r.json.error.reason).toBe("key_workspace");
      expect(r.json.error.message).not.toMatch(/unset RUMIK_URL/i);
    }
    {
      const { env } = servers();
      const r = await env.rumik(["issues", "list", "--profile", "a", "--team", "CORE", "--json"]);
      expect(r.code).toBe(3);
      expect(r.json.error.reason).toBe("link_workspace");
      expect(r.json.error.message).not.toMatch(/unset RUMIK_URL/i);
    }
  });

  it("acceptance 2: --workspace server-a reaches A", async () => {
    const { env, serverA, serverB } = servers();
    const list = await env.rumik([
      "issues",
      "list",
      "--workspace",
      "server-a",
      "--team",
      "CORE",
      "--json",
    ]);
    expect(list.code).toBe(0);
    expect(serverA.callsTo("issues.list")).toHaveLength(1);
    expect(serverB.calls).toHaveLength(0);
    reset(serverA, serverB);
    const create = await env.rumik([
      "issues",
      "create",
      "--workspace",
      "server-a",
      "--team",
      "CORE",
      "--title",
      "In A",
      "--json",
    ]);
    expect(create.code).toBe(0);
    expect(serverA.callsTo("issues.create")).toHaveLength(1);
    expect(serverB.calls).toHaveLength(0);
  });

  it("acceptance 3: without a link, two workspaces stop reads and writes until one is named", async () => {
    for (const args of [
      ["issues", "list", "--team", "CORE", "--json"],
      ["issues", "create", "--team", "CORE", "--title", "T", "--json"],
    ]) {
      const { env, serverA, serverB } = servers({ link: false });
      const r = await env.rumik(args);
      expect(r.code).toBe(2);
      expect(r.json.error.reason).toBe("destination_required");
      expect(r.json.error.candidates).toEqual([
        { workspace: "server-a", teams: ["CORE", "WEB"] },
        { workspace: "server-b", teams: ["CORE", "WEB"] },
      ]);
      expect(r.json.error.hint).toContain("--workspace");
      expect(serverA.calls.map((call) => call.route)).toEqual(["agent.whoami"]);
      expect(serverB.calls.map((call) => call.route)).toEqual(["agent.whoami"]);
      expect(serverA.calls[0]!.authorization).toBe(`Bearer ${KEY_A}`);
      expect(serverB.calls[0]!.authorization).toBe(`Bearer ${KEY_B}`);
    }

    for (const choice of [
      { argv: ["--workspace", "server-b"], env: {} },
      { argv: ["--profile", "b"], env: {} },
      { argv: [], env: { RUMIK_PROFILE: "b" } },
      { argv: [], env: { RUMIK_URL: URL_B, RUMIK_API_KEY: KEY_B } },
    ]) {
      const { env, serverA, serverB } = servers({ link: false });
      Object.assign(env.env, choice.env);
      const r = await env.rumik(["issues", "list", ...choice.argv, "--team", "CORE", "--json"]);
      expect(r.code, JSON.stringify(choice)).toBe(0);
      expect(serverB.callsTo("issues.list")).toHaveLength(1);
      expect(serverA.calls).toHaveLength(0);
    }
  });

  it("acceptance 3: one stored workspace needs no flag and sends no identity request", async () => {
    const { env, serverA, serverB } = servers({ link: false });
    writeConfig(env, {
      default: "a",
      profiles: {
        a: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
      },
    });
    const r = await env.rumik(["docs", "list", "--json"]);
    expect(r.code).toBe(0);
    expect(serverA.calledRoutes()).toEqual(["docs.list"]);
    expect(serverB.calls).toHaveLength(0);
  });

  it("acceptance 5: an unverified profile is asked only at its own URL and with its own key", async () => {
    const { env, serverA, serverB } = servers();
    writeConfig(env, {
      default: "a",
      profiles: {
        a: { url: URL_A, apiKey: KEY_A },
        b: { url: URL_B, apiKey: KEY_B },
      },
    });
    const r = await env.rumik(["docs", "list", "--json"]);
    expect(r.code).toBe(0);
    expect(serverA.calls.map((call) => call.route)).toEqual(["agent.whoami"]);
    expect(serverA.calls[0]!.authorization).toBe(`Bearer ${KEY_A}`);
    expect(serverB.calls.map((call) => call.route)).toEqual(["agent.whoami", "docs.list"]);
    expect(serverB.calls.every((call) => call.authorization === `Bearer ${KEY_B}`)).toBe(true);
  });

  it("acceptance 6: an old config gains workspaces on first need, without retry, and saves them", async () => {
    const { env, serverA, serverB } = servers();
    writeConfig(env, {
      default: "a",
      profiles: {
        a: { url: URL_A, apiKey: KEY_A },
        b: { url: URL_B, apiKey: KEY_B },
      },
    });
    serverA.failOnce.set(
      "agent.whoami",
      new Response(JSON.stringify({ error: { code: "INTERNAL", message: "down", data: {} } }), {
        status: 503,
      }),
    );
    const r = await env.rumik(["docs", "list", "--json"]);
    expect(r.code).toBe(0);
    expect(serverA.calls).toHaveLength(1);
    expect(serverB.calls.filter((call) => call.route === "agent.whoami")).toHaveLength(1);
    const stored = readConfig(env);
    expect(stored.profiles.a).toMatchObject({ url: URL_A, apiKey: KEY_A });
    expect(stored.profiles.b).toEqual({
      url: URL_B,
      apiKey: KEY_B,
      workspaceId: "ws-b",
      workspace: "server-b",
    });
  });

  it("refuses a key of another workspace than --workspace", async () => {
    const { env, serverA, serverB } = servers();
    const r = await env.rumik([
      "issues",
      "list",
      "--workspace",
      "server-b",
      "--profile",
      "a",
      "--team",
      "CORE",
      "--json",
    ]);
    expect(r.code).toBe(3);
    expect(r.json.error.reason).toBe("key_workspace");
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);
  });

  it("keeps a safe link error when the profile cannot be asked", async () => {
    const { env, serverA, serverB } = servers();
    writeConfig(env, {
      default: "a",
      profiles: { a: { url: URL_A, apiKey: KEY_A } },
    });
    serverA.failOnce.set(
      "agent.whoami",
      new Response(JSON.stringify({ error: { code: "INTERNAL", message: "down", data: {} } }), {
        status: 500,
      }),
    );
    const r = await env.rumik([
      "issues",
      "list",
      "--workspace",
      "server-b",
      "--profile",
      "a",
      "--team",
      "CORE",
    ]);
    expect(r.code).toBe(3);
    expect(serverA.calls).toHaveLength(1);
    expect(serverB.calls).toHaveLength(0);
  });
});

describe("tie-breaking and ambiguity", () => {
  it("same workspace on the same server: default wins, RUMIK_PROFILE breaks the tie, neither is ambiguous", async () => {
    const KEY_A2 = `rmk_${"c".repeat(43)}`;
    {
      const { env, serverA } = servers();
      serverA.validKeys.add(KEY_A2);
      writeConfig(env, {
        default: "a1",
        profiles: {
          a1: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
          a2: { url: URL_A, apiKey: KEY_A2, workspaceId: "ws-a", workspace: "server-a" },
        },
      });
      writeLink(env, { workspace: "server-a", workspaceId: "ws-a", team: "CORE" });
      const byDefault = await env.rumik(["issues", "list", "--team", "CORE", "--json"]);
      expect(byDefault.code).toBe(0);
      expect(serverA.callsTo("issues.list")[0]!.authorization).toBe(`Bearer ${KEY_A}`);
      reset(serverA);
      env.env.RUMIK_PROFILE = "a2";
      const byEnv = await env.rumik(["issues", "list", "--team", "CORE", "--json"]);
      expect(byEnv.code).toBe(0);
      expect(serverA.callsTo("issues.list")[0]!.authorization).toBe(`Bearer ${KEY_A2}`);
    }
    {
      const { env, serverA } = servers();
      writeConfig(env, {
        profiles: {
          a1: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
          a2: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
        },
      });
      writeLink(env, { workspace: "server-a", workspaceId: "ws-a", team: "CORE" });
      const r = await env.rumik(["issues", "list", "--team", "CORE", "--json"]);
      expect(r.code).toBe(2);
      expect(r.json.error.reason).toBe("ambiguous_workspace");
      expect(serverA.calls).toHaveLength(0);
    }
  });

  it("linked to an id both servers claim: ambiguous_workspace and no command request", async () => {
    const { env, serverA, serverB } = servers();
    writeConfig(env, {
      default: "a",
      profiles: {
        a: { url: URL_A, apiKey: KEY_A, workspaceId: "shared", workspace: "server-a" },
        b: { url: URL_B, apiKey: KEY_B, workspaceId: "shared", workspace: "server-b" },
      },
    });
    writeLink(env, { workspace: "server-b", workspaceId: "shared", team: "CORE" });
    const r = await env.rumik(["issues", "list", "--team", "CORE", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error.reason).toBe("ambiguous_workspace");
    expect(r.json.error.candidates.map((c: { workspace: string }) => c.workspace)).toEqual([
      "server-a",
      "server-b",
    ]);
    expect(r.json.error.hint).toBeDefined();
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);
  });

  it("unknown workspace names the stored candidates", async () => {
    const { env, serverA, serverB } = servers();
    const r = await env.rumik([
      "issues",
      "list",
      "--workspace",
      "nope",
      "--team",
      "CORE",
      "--json",
    ]);
    expect(r.code).toBe(2);
    expect(r.json.error.reason).toBe("unknown_workspace");
    expect(r.json.error.candidates).toEqual([{ workspace: "server-a" }, { workspace: "server-b" }]);
    expect(r.json.error.hint).toBeDefined();
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);
  });

  it("a link without a stored profile is no_profile_for_link and asks for a person to mint a key", async () => {
    const { env, serverA, serverB } = servers();
    writeLink(env, { workspace: "server-c", workspaceId: "ws-c", team: "CORE" });
    const r = await env.rumik(["issues", "list", "--team", "CORE", "--json"]);
    expect(r.code).toBe(3);
    expect(r.json.error.reason).toBe("no_profile_for_link");
    expect(r.json.error.message).toContain("rumik auth login");
    expect(r.json.error.message).toContain("person must mint");
    expect(r.json.error.hint).toContain("rumik auth login");
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);
  });

  it("acceptance 14: one unreachable unverified profile stops a write with no destination", async () => {
    const { env, serverA, serverB } = servers({ link: false });
    writeConfig(env, {
      default: "a",
      profiles: {
        a: { url: URL_A, apiKey: KEY_A },
        b: { url: URL_B, apiKey: KEY_B },
      },
    });
    serverB.failOnce.set(
      "agent.whoami",
      new Response(JSON.stringify({ error: { code: "INTERNAL", message: "down", data: {} } }), {
        status: 500,
      }),
    );
    const r = await env.rumik(["issues", "create", "--team", "CORE", "--title", "Never", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error.reason).toBe("destination_required");
    expect(r.json.error.message).toContain('"b"');
    expect(serverA.callsTo("issues.create")).toHaveLength(0);
    expect(serverB.callsTo("issues.create")).toHaveLength(0);
    expect(serverA.calls.length).toBeGreaterThan(0);
  });
});

describe("link rules and files", () => {
  it("ignores team, project and queue of a link in another workspace", async () => {
    const { env, serverA, serverB } = servers();
    writeLink(env, {
      workspace: "server-b",
      workspaceId: "ws-b",
      team: "CORE",
      project: "Importer",
      queue: "Todo",
    });
    const missingTeam = await env.rumik([
      "issues",
      "create",
      "--workspace",
      "server-a",
      "--title",
      "X",
    ]);
    expect(missingTeam.code).toBe(2);
    expect(missingTeam.err).toContain("--team");
    expect(serverA.callsTo("issues.create")).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);
    reset(serverA, serverB);

    const created = await env.rumik([
      "issues",
      "create",
      "--workspace",
      "server-a",
      "--team",
      "CORE",
      "--title",
      "In A",
      "--json",
    ]);
    expect(created.code).toBe(0);
    const sent = serverA.callsTo("issues.create")[0]!.body;
    expect(sent.teamKey).toBe("CORE");
    expect(sent.projectId).toBeUndefined();
    expect(serverB.calls).toHaveLength(0);
    reset(serverA, serverB);

    const missingStatus = await env.rumik([
      "issues",
      "next",
      "--workspace",
      "server-a",
      "--team",
      "CORE",
    ]);
    expect(missingStatus.code).toBe(2);
    expect(missingStatus.err).toContain("--status");
    expect(serverB.calls).toHaveLength(0);
  });

  it("resolves flags of the same line before missing --team or --status", async () => {
    {
      const { env, serverA, serverB } = servers();
      const r = await env.rumik(["issues", "list", "--profile", "a", "--team", "--json"]);
      expect(r.code).toBe(3);
      expect(r.json.error.reason).toBe("link_workspace");
      expect(serverA.calls).toHaveLength(0);
      expect(serverB.calls).toHaveLength(0);
    }
    {
      const { env, serverA, serverB } = servers({ link: false });
      const r = await env.rumik(["issues", "list", "--team", "--json"]);
      expect(r.code).toBe(2);
      expect(r.json.error.reason).toBe("destination_required");
      expect(serverA.calls).toHaveLength(0);
      expect(serverB.calls).toHaveLength(0);
    }
  });

  it("does not print the old link when --workspace names another workspace", async () => {
    const { env, serverA, serverB } = servers();
    serverA.coveredTeams = ["CORE"];
    const r = await env.rumik(["link", "--workspace", "server-a", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.link).toMatchObject({ workspace: "server-a", workspaceId: "ws-a", team: "CORE" });
    expect(r.json.link.workspace).not.toBe("server-b");
    expect(JSON.parse(readFileSync(linkFile(env.cwd), "utf8")).workspaceId).toBe("ws-a");
    expect(serverB.calls).toHaveLength(0);
    expect(serverA.calls.length).toBeGreaterThan(0);
  });

  it("matches a renamed slug by id and saves the refreshed slug from whoami", async () => {
    const { env, serverA } = servers();
    writeConfig(env, {
      default: "a",
      profiles: {
        a: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "old-slug" },
      },
    });
    writeLink(env, { workspace: "old-slug", workspaceId: "ws-a", team: "CORE" });
    const r = await env.rumik(["whoami", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.workspace.slug).toBe("server-a");
    expect(readConfig(env).profiles.a).toMatchObject({
      workspaceId: "ws-a",
      workspace: "server-a",
    });
    expect(serverA.calls.every((call) => call.authorization === `Bearer ${KEY_A}`)).toBe(true);
  });

  it.skipIf(process.getuid?.() === 0)("still works when the config cannot be written", async () => {
    const { env, serverA, serverB } = servers();
    writeConfig(env, {
      default: "a",
      profiles: { a: { url: URL_A, apiKey: KEY_A } },
    });
    const configDir = join(env.home, ".config", "rumik");
    chmodSync(configFile(env.home), 0o400);
    chmodSync(configDir, 0o500);
    try {
      const r = await env.rumik(["issues", "list", "--workspace", "server-a", "--team", "CORE"]);
      expect(r.code).toBe(0);
      expect(serverA.callsTo("issues.list")).toHaveLength(1);
      expect(serverB.calls).toHaveLength(0);
    } finally {
      chmodSync(configDir, 0o700);
      chmodSync(configFile(env.home), 0o600);
    }
  });

  it("auth status reports an unverified profile as unknown with zero requests", async () => {
    const { env, serverA, serverB } = servers();
    writeConfig(env, {
      default: "a",
      profiles: {
        a: { url: URL_A, apiKey: KEY_A },
        b: { url: URL_B, apiKey: KEY_B },
      },
    });
    const r = await env.rumik(["auth", "status", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.active.workspace).toBe("unknown");
    expect(r.json.profiles.map((p: { workspace: string }) => p.workspace)).toEqual([
      "unknown",
      "unknown",
    ]);
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);
  });

  it("one server down: --workspace server-a and a link to A still work", async () => {
    for (const linked of [false, true]) {
      const { env, serverA, serverB } = servers({ link: false });
      writeLink(env, { workspace: "server-a", workspaceId: "ws-a", team: "CORE" });
      if (!linked) writeLink(env, { workspace: "server-b", workspaceId: "ws-b", team: "CORE" });
      serverB.failOnce.set(
        "agent.whoami",
        new Response(JSON.stringify({ error: { code: "INTERNAL", message: "down", data: {} } }), {
          status: 500,
        }),
      );
      const r = linked
        ? await env.rumik(["docs", "list", "--json"])
        : await env.rumik(["docs", "list", "--workspace", "server-a", "--json"]);
      expect(r.code).toBe(0);
      expect(serverA.callsTo("docs.list")).toHaveLength(1);
      expect(serverB.calls).toHaveLength(0);
    }
  });

  it("auth status sends no request and does not check an environment key", async () => {
    const { env, serverA, serverB } = servers();
    writeConfig(env, {
      default: "a",
      profiles: { a: { url: URL_A, apiKey: KEY_A } },
    });
    env.env.RUMIK_URL = URL_A;
    env.env.RUMIK_API_KEY = KEY_A;
    const r = await env.rumik(["auth", "status", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.active.workspace).toBe("unknown");
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);
  });

  it("recovers --profile for a missing --team on an unlinked machine", async () => {
    const { env, serverA, serverB } = servers({ link: false });
    serverB.coveredTeams = ["CORE", "ONLYB"];
    const r = await env.rumik(["issues", "list", "--profile", "b", "--team", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error.options).toContain("ONLYB");
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls.length).toBeGreaterThan(0);
  });

  it("--workspace cannot be empty", async () => {
    const { env, serverA, serverB } = servers();
    const r = await env.rumik(["issues", "list", "--workspace", "", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error.field).toBe("workspace");
    expect(r.json.error.message).toContain("must not be empty");
    expect(serverA.calls).toHaveLength(0);
    expect(serverB.calls).toHaveLength(0);
  });

  it("filters destination_required candidates by --team with each profile's own key", async () => {
    const { env, serverA, serverB } = servers({ link: false });
    serverA.coveredTeams = ["CORE"];
    serverB.coveredTeams = ["CORE", "TEAM1"];
    const r = await env.rumik(["issues", "list", "--team", "TEAM1", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error.reason).toBe("destination_required");
    expect(r.json.error.candidates).toEqual([{ workspace: "server-b", teams: ["CORE", "TEAM1"] }]);
    expect(serverA.calls.map((call) => call.route)).toEqual(["agent.whoami"]);
    expect(serverB.calls.map((call) => call.route)).toEqual(["agent.whoami"]);
    expect(serverA.calls[0]!.authorization).toBe(`Bearer ${KEY_A}`);
    expect(serverB.calls[0]!.authorization).toBe(`Bearer ${KEY_B}`);
    expect(serverA.callsTo("issues.list")).toHaveLength(0);
    expect(serverB.callsTo("issues.list")).toHaveLength(0);
  });
});
