import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { COMMANDS } from "../src/main";
import type { Runtime } from "../src/runtime";
import { FakeServer, KEY, makeEnv, type Env } from "./harness";
import { CLEAN, fakeLinear } from "./fixtures/linear";

const URL_A = "https://server-a.example";
const URL_B = "https://server-b.example";
const KEY_A = KEY;
const KEY_B = `rmk_${"b".repeat(43)}`;

const configFile = (home: string) => join(home, ".config", "rumik", "config.json");
const linkFile = (cwd: string) => join(cwd, "rumik.json");
const sessions = (env: Env) => join(env.cwd, ".rumik", "sessions");
const legacySnap = (env: Env, key = "CORE-11") => join(sessions(env), `${key}.json`);
const snap = (env: Env, workspaceId: string, key = "CORE-11") =>
  join(sessions(env), workspaceId, `${key}.json`);

function writeConfig(env: Env, value: unknown): void {
  mkdirSync(join(env.home, ".config", "rumik"), { recursive: true, mode: 0o700 });
  writeFileSync(configFile(env.home), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
}

function writeLink(env: Env, value: unknown): void {
  mkdirSync(join(env.cwd, ".git"), { recursive: true });
  writeFileSync(linkFile(env.cwd), `${JSON.stringify(value)}\n`);
}

function twoServers(options: { sameId?: boolean; link?: "a" | "b" } = {}) {
  const sameId = options.sameId === true;
  const serverA = new FakeServer({
    baseUrl: URL_A,
    workspace: {
      id: sameId ? "ws-shared" : "ws-a",
      name: "Server A",
      slug: "server-a",
      issuePrefix: "SA",
    },
    teams: ["CORE", "WEB"],
  });
  const serverB = new FakeServer({
    baseUrl: URL_B,
    workspace: {
      id: sameId ? "ws-shared" : "ws-b",
      name: "Server B",
      slug: "server-b",
      issuePrefix: "SB",
    },
    teams: ["CORE", "WEB"],
  });
  serverA.validKeys = new Set([KEY_A]);
  serverB.validKeys = new Set([KEY_B]);
  const env = makeEnv({ env: {}, servers: [serverA, serverB] });
  writeConfig(env, {
    default: "a",
    profiles: {
      a: {
        url: URL_A,
        apiKey: KEY_A,
        workspaceId: sameId ? "ws-shared" : "ws-a",
        workspace: "server-a",
      },
      b: {
        url: URL_B,
        apiKey: KEY_B,
        workspaceId: sameId ? "ws-shared" : "ws-b",
        workspace: "server-b",
      },
    },
  });
  if (options.link === "a") {
    writeLink(env, {
      workspace: "server-a",
      workspaceId: sameId ? "ws-shared" : "ws-a",
      team: "CORE",
    });
  } else if (options.link === "b") {
    writeLink(env, {
      workspace: "server-b",
      workspaceId: sameId ? "ws-shared" : "ws-b",
      team: "CORE",
    });
  }
  return { env, serverA, serverB };
}

const reset = (...servers: FakeServer[]) => {
  for (const server of servers) server.calls.length = 0;
};

const leaked = (server: FakeServer, token: string): boolean =>
  JSON.stringify(server.calls).includes(token);

describe("sessions per workspace and server", () => {
  it("writes the snapshot under the workspace id with its server URL", async () => {
    const env = makeEnv();
    expect((await env.rumik(["issues", "start", "CORE-11"])).code).toBe(0);
    const stored = JSON.parse(readFileSync(snap(env, "ws-1"), "utf8"));
    expect(stored.workspaceId).toBe("ws-1");
    expect(stored.url).toBe("https://fake.convex.site");
    expect(typeof stored.leaseToken).toBe("string");
    expect(existsSync(legacySnap(env))).toBe(false);
  });

  it.each([
    ["different workspace ids", false],
    ["the same workspace id on both servers", true],
  ])(
    "acceptance 8: a session of A is never used by releases, renews or finish on B (%s)",
    async (_, sameId) => {
      const { env, serverA, serverB } = twoServers({ sameId, link: "b" });
      const started = await env.rumik([
        "issues",
        "start",
        "CORE-11",
        "--workspace",
        "server-a",
        "--json",
      ]);
      expect(started.code).toBe(0);
      const workspaceId = sameId ? "ws-shared" : "ws-a";
      const stored = JSON.parse(readFileSync(snap(env, workspaceId), "utf8"));
      const token = stored.leaseToken as string;
      expect(typeof token).toBe("string");
      expect(stored.url).toBe(URL_A);

      for (const argv of [
        ["leases", "release", "CORE-11", "--json"],
        ["leases", "renew", "CORE-11", "--json"],
        ["issues", "finish", "CORE-11", "--json"],
      ]) {
        reset(serverA, serverB);
        const r = await env.rumik(argv);
        expect(r.code, argv.join(" ")).toBe(2);
        expect(serverB.callsTo("leases.release"), argv.join(" ")).toHaveLength(0);
        expect(serverB.callsTo("leases.renew"), argv.join(" ")).toHaveLength(0);
        expect(serverB.callsTo("issues.update"), argv.join(" ")).toHaveLength(0);
        expect(serverB.callsTo("comments.create"), argv.join(" ")).toHaveLength(0);
        expect(leaked(serverB, token), argv.join(" ")).toBe(false);
      }
    },
  );

  it("treats a snapshot with the same workspace id but another server URL as absent with a note", async () => {
    const { env, serverA, serverB } = twoServers({ sameId: true });
    const started = await env.rumik(["issues", "start", "CORE-11", "--profile", "a"]);
    expect(started.code).toBe(0);
    const path = snap(env, "ws-shared");
    const token = JSON.parse(readFileSync(path, "utf8")).leaseToken as string;
    reset(serverA, serverB);

    const read = await env.rumik(["issues", "diff", "CORE-11", "--profile", "b"]);
    expect(read.code).toBe(2);
    expect(read.err).toContain("Ignoring session snapshot");
    expect(read.err).toContain(path);
    expect(serverB.callsTo("issues.get")).toHaveLength(0);
    expect(leaked(serverB, token)).toBe(false);

    reset(serverA, serverB);
    const start = await env.rumik(["issues", "start", "CORE-11", "--profile", "b"]);
    expect(start.code).toBe(2);
    expect(start.err).toContain(path);
    expect(start.err).toContain("in the way");
    expect(serverB.callsTo("issues.start")).toHaveLength(0);
    expect(JSON.parse(readFileSync(path, "utf8")).url).toBe(URL_A);
  });

  it("ignores an old snapshot when two stored workspaces exist, with a note and no token sent", async () => {
    const { env, serverA, serverB } = twoServers({ link: "a" });
    const token = "legacy-token-not-sent";
    mkdirSync(sessions(env), { recursive: true });
    writeFileSync(
      legacySnap(env),
      JSON.stringify({ version: 1, key: "CORE-11", leaseToken: token }),
    );
    reset(serverA, serverB);
    const r = await env.rumik(["leases", "renew", "CORE-11"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("Ignoring old session snapshot");
    expect(r.err).toContain("more than one workspace");
    expect(serverA.callsTo("leases.renew")).toHaveLength(0);
    expect(serverB.callsTo("leases.renew")).toHaveLength(0);
    expect(leaked(serverA, token)).toBe(false);
    expect(leaked(serverB, token)).toBe(false);
    expect(existsSync(legacySnap(env))).toBe(true);
  });

  it("ignores an old snapshot with one stored profile and an environment key of another workspace", async () => {
    const serverA = new FakeServer({
      baseUrl: URL_A,
      workspace: { id: "ws-a", slug: "server-a" },
      teams: ["CORE"],
    });
    const serverB = new FakeServer({
      baseUrl: URL_B,
      workspace: { id: "ws-b", slug: "server-b" },
      teams: ["CORE"],
    });
    serverA.validKeys = new Set([KEY_A]);
    serverB.validKeys = new Set([KEY_B]);
    const env = makeEnv({
      servers: [serverA, serverB],
      env: { RUMIK_URL: URL_B, RUMIK_API_KEY: KEY_B },
    });
    writeConfig(env, {
      default: "a",
      profiles: {
        a: { url: URL_A, apiKey: KEY_A, workspaceId: "ws-a", workspace: "server-a" },
      },
    });
    const token = "legacy-token-env-not-sent";
    mkdirSync(sessions(env), { recursive: true });
    writeFileSync(
      legacySnap(env),
      JSON.stringify({ version: 1, key: "CORE-11", leaseToken: token }),
    );
    const r = await env.rumik(["leases", "renew", "CORE-11"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("Ignoring old session snapshot");
    expect(serverB.callsTo("leases.renew")).toHaveLength(0);
    expect(serverA.callsTo("leases.renew")).toHaveLength(0);
    expect(leaked(serverA, token)).toBe(false);
    expect(leaked(serverB, token)).toBe(false);
  });

  it("ignores an old snapshot when the issue id on the active server differs, keeping the file", async () => {
    const { env, serverA, serverB } = twoServers({ link: "b" });
    serverB.issues.get("CORE-11")!.issue.id = "iss-b-11";
    const started = await env.rumik([
      "issues",
      "start",
      "CORE-11",
      "--workspace",
      "server-a",
      "--json",
    ]);
    expect(started.code).toBe(0);
    const stored = JSON.parse(readFileSync(snap(env, "ws-a"), "utf8"));
    const token = stored.leaseToken as string;
    delete stored.workspaceId;
    delete stored.url;
    writeConfig(env, {
      default: "b",
      profiles: {
        b: { url: URL_B, apiKey: KEY_B, workspaceId: "ws-b", workspace: "server-b" },
      },
    });
    mkdirSync(sessions(env), { recursive: true });
    writeFileSync(legacySnap(env), JSON.stringify(stored));
    rmSync(join(sessions(env), "ws-a"), { recursive: true, force: true });
    reset(serverA, serverB);

    const r = await env.rumik(["leases", "renew", "CORE-11"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("Ignoring old session snapshot");
    expect(serverB.callsTo("issues.get")).toHaveLength(1);
    expect(serverB.callsTo("leases.renew")).toHaveLength(0);
    expect(leaked(serverB, token)).toBe(false);
    expect(existsSync(legacySnap(env))).toBe(true);
  });

  it("ignores an old snapshot when the active server cannot confirm its issue, keeping the file", async () => {
    const { env, serverA, serverB } = twoServers({ link: "b" });
    const started = await env.rumik([
      "issues",
      "start",
      "CORE-11",
      "--workspace",
      "server-a",
      "--json",
    ]);
    expect(started.code).toBe(0);
    const stored = JSON.parse(readFileSync(snap(env, "ws-a"), "utf8"));
    const token = stored.leaseToken as string;
    delete stored.workspaceId;
    delete stored.url;
    writeConfig(env, {
      default: "b",
      profiles: {
        b: { url: URL_B, apiKey: KEY_B, workspaceId: "ws-b", workspace: "server-b" },
      },
    });
    mkdirSync(sessions(env), { recursive: true });
    writeFileSync(legacySnap(env), JSON.stringify(stored));
    rmSync(join(sessions(env), "ws-a"), { recursive: true, force: true });
    reset(serverA, serverB);
    serverB.failOnce.set(
      "issues.get",
      new Response(JSON.stringify({ error: { code: "INTERNAL", message: "down", data: {} } }), {
        status: 500,
      }),
    );

    const r = await env.rumik(["leases", "renew", "CORE-11"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("Ignoring old session snapshot");
    expect(serverB.callsTo("issues.get")).toHaveLength(1);
    expect(serverB.callsTo("leases.renew")).toHaveLength(0);
    expect(leaked(serverB, token)).toBe(false);
    expect(existsSync(legacySnap(env))).toBe(true);
  });

  it("sends no extra issue read for a current snapshot and no old file", async () => {
    const env = makeEnv();
    expect((await env.rumik(["issues", "start", "CORE-11"])).code).toBe(0);
    env.server.calls.length = 0;
    const r = await env.rumik(["leases", "renew", "CORE-11"]);
    expect(r.code).toBe(0);
    expect(env.server.callsTo("issues.get")).toHaveLength(0);
  });

  it("uses an old snapshot with one workspace and moves it on the next write", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    const newPath = snap(env, "ws-1");
    const stored = JSON.parse(readFileSync(newPath, "utf8"));
    const token = stored.leaseToken as string;
    delete stored.workspaceId;
    delete stored.url;
    mkdirSync(sessions(env), { recursive: true });
    writeFileSync(legacySnap(env), JSON.stringify(stored));
    rmSync(join(sessions(env), "ws-1"), { recursive: true, force: true });

    const renew = await env.rumik(["leases", "renew", "CORE-11"]);
    expect(renew.code).toBe(0);
    expect(env.server.callsTo("leases.renew")[0]!.body.leaseToken).toBe(token);
    expect(existsSync(legacySnap(env))).toBe(false);
    expect(existsSync(newPath)).toBe(true);
    const moved = JSON.parse(readFileSync(newPath, "utf8"));
    expect(moved.workspaceId).toBe("ws-1");
    expect(moved.url).toBe("https://fake.convex.site");
    expect(moved.leaseToken).toBe(token);
  });

  it("leases release removes an old snapshot of the only workspace", async () => {
    const env = makeEnv();
    await env.rumik(["issues", "start", "CORE-11"]);
    const newPath = snap(env, "ws-1");
    const stored = JSON.parse(readFileSync(newPath, "utf8"));
    const token = stored.leaseToken as string;
    delete stored.workspaceId;
    delete stored.url;
    mkdirSync(sessions(env), { recursive: true });
    writeFileSync(legacySnap(env), JSON.stringify(stored));
    rmSync(join(sessions(env), "ws-1"), { recursive: true, force: true });

    const r = await env.rumik(["leases", "release", "CORE-11", "--json"]);
    expect(r.code).toBe(0);
    expect(r.json.snapshotDeleted).toBe(true);
    expect(env.server.callsTo("leases.release")[0]!.body.leaseToken).toBe(token);
    expect(existsSync(legacySnap(env))).toBe(false);
    expect(existsSync(newPath)).toBe(false);
  });

  it("refuses a workspace id that could escape the session folder before claiming the lease", async () => {
    const server = new FakeServer({ workspace: { id: "../../escape" } });
    const env = makeEnv({ server });
    const r = await env.rumik(["issues", "start", "CORE-11"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("workspace id");
    expect(server.callsTo("issues.start")).toHaveLength(0);
    expect(existsSync(join(env.cwd, ".rumik"))).toBe(false);
    expect(existsSync(join(env.root, "escape"))).toBe(false);
    expect(existsSync(join(env.cwd, "escape"))).toBe(false);
  });

  it("refuses a symbolic link at .rumik/sessions before claiming the lease", async () => {
    const env = makeEnv();
    const elsewhere = join(env.root, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(join(env.cwd, ".rumik"));
    symlinkSync(elsewhere, join(env.cwd, ".rumik", "sessions"));
    const r = await env.rumik(["issues", "start", "CORE-11"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("symbolic link");
    expect(env.server.callsTo("issues.start")).toHaveLength(0);
    expect(existsSync(join(elsewhere, "ws-1"))).toBe(false);
  });

  it("refuses a symbolic link at the workspace session folder before claiming the lease", async () => {
    const env = makeEnv();
    const elsewhere = join(env.root, "elsewhere");
    mkdirSync(elsewhere);
    mkdirSync(sessions(env), { recursive: true });
    symlinkSync(elsewhere, join(sessions(env), "ws-1"));
    const r = await env.rumik(["issues", "start", "CORE-11"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("symbolic link");
    expect(env.server.callsTo("issues.start")).toHaveLength(0);
    expect(existsSync(join(elsewhere, "CORE-11.json"))).toBe(false);
  });

  it("sends no write when the identity request fails", async () => {
    const server = new FakeServer();
    const env = makeEnv({ server });
    const down = () =>
      new Response(
        JSON.stringify({ error: { code: "INTERNAL", message: "identity down", data: {} } }),
        { status: 500 },
      );
    server.failOnce.set("agent.whoami", down());
    const created = await env.rumik(["issues", "create", "--team", "CORE", "--title", "Never"]);
    expect(created.code).toBe(1);
    expect(server.callsTo("issues.create")).toHaveLength(0);

    server.failOnce.set("agent.whoami", down());
    const commented = await env.rumik(["comments", "add", "CORE-11", "--body", "Never"]);
    expect(commented.code).toBe(1);
    expect(server.callsTo("comments.create")).toHaveLength(0);
  });
});

type WriteCase = {
  name: string;
  args: string[];
  setup?: (env: Env) => Promise<void>;
  runtime?: (env: Env) => Partial<Runtime>;
};

const WRITE_CASES: WriteCase[] = [
  { name: "issues create", args: ["issues", "create", "--team", "CORE", "--title", "T"] },
  { name: "issues update", args: ["issues", "update", "CORE-11", "--title", "T2"] },
  { name: "issues start", args: ["issues", "start", "CORE-11"] },
  {
    name: "issues next",
    args: ["issues", "next", "--team", "CORE", "--status", "Todo", "--start"],
  },
  {
    name: "issues finish",
    args: ["issues", "finish", "CORE-11", "--status", "In Review", "--comment", "Done."],
    setup: async (env) => {
      expect((await env.rumik(["issues", "start", "CORE-11"])).code).toBe(0);
    },
  },
  { name: "comments add", args: ["comments", "add", "CORE-11", "--body", "hi"] },
  {
    name: "leases renew",
    args: ["leases", "renew", "CORE-11"],
    setup: async (env) => {
      expect((await env.rumik(["issues", "start", "CORE-11"])).code).toBe(0);
    },
  },
  {
    name: "leases release",
    args: ["leases", "release", "CORE-11"],
    setup: async (env) => {
      expect((await env.rumik(["issues", "start", "CORE-11"])).code).toBe(0);
    },
  },
  {
    name: "drafts publish",
    args: ["drafts", "publish", "cs-1"],
    setup: async (env) => {
      env.server.changesets.add("cs-1");
    },
  },
  { name: "docs create", args: ["docs", "create", "--team", "CORE", "--title", "T"] },
  { name: "docs update", args: ["docs", "update", "DOC-3", "--title", "New"] },
  { name: "docs publish", args: ["docs", "publish", "DOC-3", "--team", "CORE"] },
  {
    name: "docs push",
    args: ["docs", "push", "docs", "--team", "CORE"],
    setup: async (env) => {
      expect((await env.rumik(["docs", "checkout", "docs", "--team", "CORE"])).code).toBe(0);
      writeFileSync(join(env.cwd, "docs", "new.md"), "# New\n");
    },
  },
  {
    name: "import linear",
    args: ["import", "linear", "ENG-5", "--team", "CORE"],
    setup: async (env) => {
      env.env.LINEAR_API_KEY = "lin_api_test_key";
    },
    runtime: () => ({ linearFetch: fakeLinear({ issues: [CLEAN] }).fetch }),
  },
  {
    name: "workflow apply",
    args: ["workflow", "apply", "--team", "CORE", "--preset", "agentic"],
  },
  {
    name: "projects create",
    args: ["projects", "create", "--team", "CORE", "--name", "Trip Planner"],
  },
  {
    name: "link",
    args: ["link", "--team", "CORE"],
    setup: async (env) => {
      mkdirSync(join(env.cwd, ".git"), { recursive: true });
    },
  },
];

const NON_WRITE_COMMANDS = new Set([
  "auth login",
  "auth logout",
  "auth status",
  "whoami",
  "capabilities",
  "context",
  "guide",
  "doctor",
  "issues list",
  "issues get",
  "issues diff",
  "issues history",
  "comments list",
  "docs list",
  "docs get",
  "docs checkout",
  "docs status",
  "projects list",
  "workflow show",
  "skill install",
  "skill print",
]);

async function prepareWrite(testCase: WriteCase): Promise<{ env: Env; extra: Partial<Runtime> }> {
  const env = makeEnv();
  await testCase.setup?.(env);
  return { env, extra: testCase.runtime?.(env) ?? {} };
}

describe("every write names its workspace (acceptance 9)", () => {
  it("classifies every command in the table as a write or not, and covers every write", () => {
    const names = new Set(COMMANDS.map((command) => command.path.join(" ")));
    const writeNames = new Set(WRITE_CASES.map((testCase) => testCase.name));
    for (const name of writeNames) expect(names.has(name), name).toBe(true);
    const missing = [...names].filter(
      (name) => !writeNames.has(name) && !NON_WRITE_COMMANDS.has(name),
    );
    expect(missing).toEqual([]);
  });

  it("names the workspace in text and in --json for every write", async () => {
    for (const testCase of WRITE_CASES) {
      const human = await prepareWrite(testCase);
      const h = await human.env.rumik(testCase.args, human.extra);
      expect(h.code, `${testCase.name} text`).toBe(0);
      expect(h.out, `${testCase.name} text`).toContain("acme");

      const json = await prepareWrite(testCase);
      const j = await json.env.rumik([...testCase.args, "--json"], json.extra);
      expect(j.code, `${testCase.name} json`).toBe(0);
      expect(j.json.workspace, `${testCase.name} json`).toMatchObject({
        id: "ws-1",
        slug: "acme",
      });
    }
  });
});
