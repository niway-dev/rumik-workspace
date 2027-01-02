import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeServer, makeEnv, type Env } from "./harness";

const linkPath = (env: Env) => join(env.cwd, "rumik.json");
const readLink = (env: Env) => JSON.parse(readFileSync(linkPath(env), "utf8"));
const writeLink = (env: Env, value: unknown) =>
  writeFileSync(linkPath(env), typeof value === "string" ? value : JSON.stringify(value));
const LINKED = { workspace: "acme", workspaceId: "ws-1", team: "CORE" };

function repo(options: Parameters<typeof makeEnv>[0] = {}): Env {
  const env = makeEnv(options);
  mkdirSync(join(env.cwd, ".git"));
  return env;
}

describe("rumik link", () => {
  it("writes rumik.json at the git root, from a subfolder, with no secret in it", async () => {
    const env = repo();
    const sub = join(env.cwd, "packages", "api");
    mkdirSync(sub, { recursive: true });
    const r = await env.rumik(
      ["link", "--team", "core", "--project", "importer", "--queue", "todo", "--json"],
      { cwd: sub },
    );
    expect(r.code).toBe(0);
    expect(readLink(env)).toEqual({ ...LINKED, project: "Importer", queue: "Todo" });
    expect(r.json).toMatchObject({ path: linkPath(env), link: readLink(env) });
    expect(readFileSync(linkPath(env), "utf8")).not.toMatch(/rmk_|https?:/);
    expect(existsSync(join(sub, "rumik.json"))).toBe(false);
  });

  it("needs no --team when the key covers one team, and lists the teams when it covers more", async () => {
    const many = repo();
    const refused = await many.rumik(["link"]);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("CORE, WEB");
    expect(existsSync(linkPath(many))).toBe(false);

    const server = new FakeServer();
    server.coveredTeams = ["WEB"];
    const one = repo({ server });
    expect((await one.rumik(["link"])).code).toBe(0);
    expect(readLink(one).team).toBe("WEB");
  });

  it("links with a key that cannot read, as long as the key covers the team", async () => {
    const server = new FakeServer();
    server.scopes = ["drafts:write"];
    server.coveredTeams = ["CORE"];
    const env = repo({ server });
    expect((await env.rumik(["link", "--team", "WEB"])).code).toBe(2);
    expect((await env.rumik(["link", "--team", "CORE"])).code).toBe(0);
    expect(readLink(env)).toEqual(LINKED);
  });

  it("updates the nearest link, the one commands read, instead of writing another at the root", async () => {
    const env = repo();
    const sub = join(env.cwd, "packages", "api");
    mkdirSync(sub, { recursive: true });
    const nested = join(sub, "rumik.json");
    writeFileSync(nested, JSON.stringify({ ...LINKED, queue: "Todo" }));
    const r = await env.rumik(["link", "--team", "WEB", "--json"], { cwd: sub });
    expect(r.code).toBe(0);
    expect(r.json.path).toBe(nested);
    expect(JSON.parse(readFileSync(nested, "utf8"))).toEqual({ ...LINKED, team: "WEB" });
    expect(existsSync(linkPath(env))).toBe(false);
  });

  it("shows the current link without writing when it takes no flag", async () => {
    const env = repo();
    writeLink(env, { ...LINKED, queue: "Todo" });
    const before = readFileSync(linkPath(env), "utf8");
    const r = await env.rumik(["link"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("CORE");
    expect(r.out).toContain("Todo");
    expect(readFileSync(linkPath(env), "utf8")).toBe(before);
  });

  it("keeps the other fields of the same team, clears one with an empty value, and drops them for another team", async () => {
    const env = repo();
    await env.rumik(["link", "--team", "CORE", "--project", "Importer", "--queue", "Todo"]);
    await env.rumik(["link", "--queue", "Backlog"]);
    expect(readLink(env)).toEqual({ ...LINKED, project: "Importer", queue: "Backlog" });
    await env.rumik(["link", "--project", ""]);
    expect(readLink(env)).toEqual({ ...LINKED, queue: "Backlog" });
    await env.rumik(["link", "--team", "WEB"]);
    expect(readLink(env)).toEqual({ ...LINKED, team: "WEB" });
  });

  it("refuses unknown names and a queue that --start could never take, writing nothing", async () => {
    const env = repo();
    for (const flags of [
      ["--team", "NOPE"],
      ["--team", "CORE", "--project", "Nope"],
      ["--team", "CORE", "--queue", "Nope"],
      ["--team", "CORE", "--queue", "In Progress"],
    ]) {
      expect((await env.rumik(["link", ...flags])).code).toBe(2);
    }
    expect(existsSync(linkPath(env))).toBe(false);
  });

  it("refuses to write through a symbolic link", async () => {
    const env = repo();
    const target = join(env.root, "outside.txt");
    writeFileSync(target, "keep");
    symlinkSync(target, linkPath(env));
    const r = await env.rumik(["link", "--team", "CORE"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("symbolic link");
    expect(readFileSync(target, "utf8")).toBe("keep");
  });
});

describe("commands in a linked repository", () => {
  it("take the team, the project and the queue from rumik.json", async () => {
    const env = repo();
    writeLink(env, { ...LINKED, project: "Importer", queue: "Todo" });
    const sub = join(env.cwd, "src");
    mkdirSync(sub);
    expect((await env.rumik(["issues", "list"], { cwd: sub })).code).toBe(0);
    expect(env.server.callsTo("issues.list")[0]!.body.teamKey).toBe("CORE");

    expect((await env.rumik(["issues", "create", "--title", "Linked"])).code).toBe(0);
    const linked = env.server.callsTo("issues.create")[0]!.body;
    expect(linked.teamKey).toBe("CORE");
    expect(linked.projectId).toBeDefined();

    expect((await env.rumik(["issues", "create", "--title", "None", "--project", ""])).code).toBe(
      0,
    );
    expect(env.server.callsTo("issues.create")[1]!.body.projectId).toBeUndefined();

    const next = await env.rumik(["issues", "next", "--start", "--json"]);
    expect(next.code).toBe(0);
    expect(next.json.key).toBe("CORE-11");
  });

  it("an explicit --team wins and takes neither the project nor the queue of the link", async () => {
    const env = repo();
    writeLink(env, { ...LINKED, team: "WEB", project: "Importer", queue: "Todo" });
    await env.rumik(["issues", "create", "--team", "CORE", "--title", "Flag"]);
    const sent = env.server.callsTo("issues.create")[0]!.body;
    expect(sent.teamKey).toBe("CORE");
    expect(sent.projectId).toBeUndefined();
    const next = await env.rumik(["issues", "next", "--team", "CORE"]);
    expect(next.code).toBe(2);
    expect(next.err).toContain("--status");
  });

  it("sends nothing to another workspace: a key of another one is refused before any write", async () => {
    const env = repo();
    writeLink(env, { ...LINKED, workspace: "other", workspaceId: "ws-other" });
    const r = await env.rumik(["issues", "create", "--title", "Wrong place"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("other");
    expect(r.err).toContain("acme");
    expect(env.server.calledRoutes()).toEqual(["agent.whoami"]);
  });

  it("checks the workspace of a key that cannot read the context too", async () => {
    const server = new FakeServer();
    server.scopes = ["drafts:write"];
    const env = repo({ server });
    writeLink(env, { ...LINKED, workspaceId: "ws-other" });
    const r = await env.rumik(["issues", "create", "--title", "Wrong place"]);
    expect(r.code).toBe(3);
    expect(server.callsTo("issues.create")).toHaveLength(0);
    writeLink(env, LINKED);
    expect((await env.rumik(["issues", "create", "--title", "Right place"])).code).toBe(0);
  });

  it.each([
    ["not json", "{"],
    ["an array", []],
    ["no team", { workspace: "acme", workspaceId: "ws-1" }],
    ["no workspace id", { workspace: "acme", team: "CORE" }],
    ["a project that is not text", { ...LINKED, project: 3 }],
  ])("names the file when it is broken: %s", async (_, content) => {
    const env = repo();
    writeLink(env, content);
    const r = await env.rumik(["issues", "list"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("rumik.json");
    expect(env.server.calls).toHaveLength(0);
  });

  it("stops looking at the git root", async () => {
    const env = repo();
    writeFileSync(join(env.root, "rumik.json"), JSON.stringify(LINKED));
    const r = await env.rumik(["issues", "list"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("rumik link");
  });

  it("does not choose the team of the commands that expose or restructure", async () => {
    const env = repo();
    writeLink(env, LINKED);
    for (const argv of [
      ["docs", "publish", "DOC-1"],
      ["workflow", "apply", "--preset", "agentic"],
      ["import", "linear", "ENG-1"],
    ]) {
      const r = await env.rumik(argv);
      expect(r.code).toBe(2);
      expect(r.err).toContain("--team");
    }
  });

  it("doctor reports the link and fails on another workspace", async () => {
    const env = repo();
    writeLink(env, LINKED);
    const good = await env.rumik(["doctor", "--json"]);
    expect(good.code).toBe(0);
    expect(good.json.checks.find((c: { name: string }) => c.name === "link")).toMatchObject({
      status: "ok",
    });
    writeLink(env, { ...LINKED, workspaceId: "ws-other" });
    const bad = await env.rumik(["doctor", "--json"]);
    expect(bad.code).toBe(3);
    expect(bad.json.checks.find((c: { name: string }) => c.name === "link").status).toBe("fail");
    writeLink(env, { ...LINKED, team: "GONE" });
    const gone = await env.rumik(["doctor", "--json"]);
    expect(gone.json.checks.find((c: { name: string }) => c.name === "link").status).toBe("fail");
  });
});

describe("the session folder", () => {
  it("ignores itself in Git, so a lease token is never committed", async () => {
    const env = repo();
    await env.rumik(["issues", "start", "CORE-11"]);
    const ignore = join(env.cwd, ".rumik", ".gitignore");
    expect(readFileSync(ignore, "utf8")).toBe("*\n");
    writeFileSync(ignore, "sessions/\n");
    await env.rumik(["leases", "renew", "CORE-11"]);
    expect(readFileSync(ignore, "utf8")).toBe("sessions/\n");
  });
});

describe("rumik link --agents-md", () => {
  const agents = (env: Env) => join(env.cwd, "AGENTS.md");
  const read = (env: Env) => readFileSync(agents(env), "utf8");
  const link = ["link", "--team", "CORE"];

  it("writes nothing without the flag, and says in one line that it exists", async () => {
    const env = repo();
    const r = await env.rumik(link);
    expect(existsSync(agents(env))).toBe(false);
    expect(r.out.split("\n").filter((line) => line.includes("--agents-md"))).toHaveLength(1);
  });

  it("creates the block, and a second run changes nothing", async () => {
    const env = repo();
    const first = await env.rumik([...link, "--agents-md", "--json"]);
    expect(first.code).toBe(0);
    expect(first.json.agentsMd).toEqual({ path: agents(env), status: "created" });
    const text = read(env);
    expect(text).toContain("<!-- rumik:start");
    expect(text).toContain("rumik guide");
    const second = await env.rumik(["link", "--agents-md", "--json"]);
    expect(second.json.agentsMd.status).toBe("unchanged");
    expect(read(env)).toBe(text);
    expect((await env.rumik(["link"])).out).not.toContain("--agents-md");
  });

  it("keeps the person's text and replaces only the block", async () => {
    const env = repo();
    writeFileSync(agents(env), "# Mine\n\nKeep this.");
    await env.rumik([...link, "--agents-md"]);
    expect(read(env).startsWith("# Mine\n\nKeep this.\n\n<!-- rumik:start")).toBe(true);

    writeFileSync(
      agents(env),
      "before\n<!-- rumik:start -->\nold words\n<!-- rumik:end -->\nafter\n",
    );
    const r = await env.rumik(["link", "--agents-md", "--json"]);
    expect(r.json.agentsMd.status).toBe("updated");
    expect(read(env)).not.toContain("old words");
    expect(read(env).startsWith("before\n<!-- rumik:start")).toBe(true);
    expect(read(env).endsWith("<!-- rumik:end -->\nafter\n")).toBe(true);
  });

  it("keeps Windows line endings", async () => {
    const env = repo();
    writeFileSync(agents(env), "# Mine\r\n");
    await env.rumik([...link, "--agents-md"]);
    expect(read(env).replaceAll("\r\n", "")).not.toContain("\n");
  });

  it("writes beside rumik.json from a subfolder", async () => {
    const env = repo();
    const sub = join(env.cwd, "src");
    mkdirSync(sub);
    await env.rumik([...link, "--agents-md"], { cwd: sub });
    expect(existsSync(agents(env))).toBe(true);
    expect(existsSync(join(sub, "AGENTS.md"))).toBe(false);
  });

  it.each([
    ["unpaired", "<!-- rumik:start -->\nhalf"],
    ["reversed", "<!-- rumik:end -->\n<!-- rumik:start -->"],
  ])("refuses %s markers and writes nothing", async (_name, text) => {
    const env = repo();
    writeFileSync(agents(env), text);
    const r = await env.rumik([...link, "--agents-md"]);
    expect(r.code).toBe(2);
    expect(read(env)).toBe(text);
    expect(existsSync(linkPath(env))).toBe(false);
  });

  it("never writes through a symbolic link", async () => {
    const env = repo();
    const outside = join(env.root, "outside.md");
    writeFileSync(outside, "keep\n");
    symlinkSync(outside, agents(env));
    const r = await env.rumik([...link, "--agents-md"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("symbolic link");
    expect(readFileSync(outside, "utf8")).toBe("keep\n");
    expect(existsSync(linkPath(env))).toBe(false);
  });

  it("writes nothing when AGENTS.md is read-only", async () => {
    const env = repo();
    writeFileSync(agents(env), "# Mine\n");
    chmodSync(agents(env), 0o400);
    const r = await env.rumik([...link, "--agents-md", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error).toMatchObject({ field: "agents-md" });
    expect(r.json.error.message).toContain("nothing was written");
    expect(existsSync(join(env.cwd, "rumik.json"))).toBe(false);
    expect(read(env)).toBe("# Mine\n");
  });

  it("keeps rumik.json when the folder cannot take a new AGENTS.md", async () => {
    const env = repo();
    await env.rumik(link);
    const before = readFileSync(join(env.cwd, "rumik.json"), "utf8");
    chmodSync(env.cwd, 0o500);
    try {
      const r = await env.rumik(["link", "--team", "WEB", "--agents-md", "--json"]);
      expect(r.code).toBe(2);
      expect(r.json.error.field).toBe("agents-md");
      expect(readFileSync(join(env.cwd, "rumik.json"), "utf8")).toBe(before);
      expect(existsSync(agents(env))).toBe(false);
    } finally {
      chmodSync(env.cwd, 0o700);
    }
  });

  it("refuses cleanly on a repository that is already linked", async () => {
    const env = repo();
    await env.rumik(link);
    writeFileSync(agents(env), "# Mine\n");
    chmodSync(agents(env), 0o400);
    const r = await env.rumik(["link", "--agents-md", "--json"]);
    expect(r.code).toBe(2);
    expect(r.json.error.field).toBe("agents-md");
    expect(read(env)).toBe("# Mine\n");
  });

  it("accepts a read-only AGENTS.md that already holds the block", async () => {
    const env = repo();
    await env.rumik([...link, "--agents-md"]);
    chmodSync(agents(env), 0o400);
    const r = await env.rumik(["link", "--agents-md", "--json"]);
    expect(r.json.agentsMd.status).toBe("unchanged");
  });
});
