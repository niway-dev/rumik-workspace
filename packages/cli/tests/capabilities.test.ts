import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ROUTES } from "@rumik/agent-sdk";
import { describe, expect, it } from "vitest";
import { PERSON_ACTIONS, ROUTE_COMMANDS } from "../src/capabilities";
import { COMMANDS } from "../src/main";
import { FakeServer, KEY, makeEnv } from "./harness";

const ALL_SCOPES = [
  ...new Set(
    Object.values(ROUTES).flatMap((route) => (route.scope === "any" ? [] : [route.scope].flat())),
  ),
] as string[];

const NO_COMMAND_YET = [
  "attachments.get",
  "import.assign",
  "import.forget",
  "import.people",
  "import.record",
  "labels.create",
  "teams.create",
];

function setup(change: (server: FakeServer) => void) {
  const server = new FakeServer();
  change(server);
  return makeEnv({ server });
}

const routes = (rows: { route: string }[]) => rows.map((row) => row.route);

describe("rumik capabilities", () => {
  it("for a read-only key: what it reads, and the scope every other action needs", async () => {
    const env = setup((server) => (server.scopes = ["read"]));
    const r = await env.rumik(["capabilities", "--json"]);
    expect(r.code).toBe(0);
    expect(env.server.calledRoutes()).toEqual(["agent.whoami", "agent.catalog"]);
    expect(r.json.scopes).toEqual(["read"]);
    expect(routes(r.json.can)).toEqual(
      expect.arrayContaining(["issues.list", "issues.get", "docs.get", "workflow.get"]),
    );
    expect(routes(r.json.can)).not.toContain("issues.create");
    const needs = new Map(
      r.json.needsScope.map((row: { route: string; scopes: string[] }) => [row.route, row.scopes]),
    );
    expect(needs.get("issues.create")).toEqual(["drafts:write"]);
    expect(needs.get("comments.create")).toEqual(["publish"]);
    expect(needs.get("docs.update")).toEqual(["drafts:write", "publish"]);
    expect(needs.get("workflow.apply")).toEqual(["workflow:write"]);
    const inApp = r.json.needsScope.map((row: { inApp?: string }) => row.inApp);
    expect(inApp).toEqual(expect.arrayContaining(["Create a team", "Create a label"]));
    expect(r.json.personOnly).not.toContain("Create a project");
    expect(r.json.notes.join(" ")).toContain("needs the drafts:write scope(s)");
  });

  it("for a full key: nothing needs a scope, and people-only actions stay listed", async () => {
    const env = setup((server) => (server.scopes = [...ALL_SCOPES]));
    const r = await env.rumik(["capabilities", "--json"]);
    expect(r.json.needsScope).toEqual([]);
    expect(r.json.notOnServer).toEqual([]);
    expect(r.json.can).toContainEqual({
      route: "projects.create",
      command: "rumik projects create",
      summary: "Summary of projects.create.",
    });
    expect(r.json.personOnly).toContain(
      "Invite or remove members, and change roles or team membership",
    );
  });

  it("stores the workspace of a profile that had none, as whoami does", async () => {
    const env = makeEnv({ env: {} });
    const config = join(env.home, ".config", "rumik", "config.json");
    mkdirSync(join(env.home, ".config", "rumik"), { recursive: true, mode: 0o700 });
    const profile = { url: env.server.baseUrl, apiKey: KEY };
    writeFileSync(config, JSON.stringify({ default: "a", profiles: { a: profile } }), {
      mode: 0o600,
    });
    expect((await env.rumik(["capabilities"])).code).toBe(0);
    expect(JSON.parse(readFileSync(config, "utf8")).profiles.a.workspace).toBe(
      env.server.workspace.slug,
    );
  });

  it("lists a route this CLI cannot call apart, and says where a person does it", async () => {
    const env = setup((server) => (server.scopes = ["read", "publish", "people:import"]));
    const r = await env.rumik(["capabilities", "--json"]);
    expect(r.json.needsScope).toContainEqual({
      route: "labels.create",
      command: null,
      summary: "Summary of labels.create.",
      scopes: ["structure:write"],
      inApp: "Create a label",
    });
    expect(r.json.notes.join(" ")).toContain("Never call the HTTP API");
    const text = (await env.rumik(["capabilities"])).out;
    const section = (title: string) => text.split("\n\n").find((part) => part.startsWith(title))!;
    expect(section("NO RUMIK COMMAND YET")).toMatch(
      /labels\.create +needs structure:write; a person does it in the app for now/,
    );
    expect(section("NO RUMIK COMMAND YET")).toMatch(/import\.people +the key has its scope\n/);
    expect(section("THIS KEY CAN")).not.toMatch(/import\.|labels\.create|teams\.create/);
    expect(section("NEEDS ANOTHER SCOPE")).not.toMatch(/labels\.create|teams\.create/);
  });

  it.each([
    ["with the scope", [...ALL_SCOPES]],
    ["without it", ["read"]],
  ])("lists creating a label and a team once each, %s", async (_, scopes) => {
    const env = setup((server) => (server.scopes = scopes));
    const r = await env.rumik(["capabilities", "--json"]);
    expect(r.json.personOnly).not.toContain("Create a label");
    expect(r.json.personOnly).not.toContain("Create a team");
    const text = (await env.rumik(["capabilities"])).out;
    for (const route of ["labels.create", "teams.create"]) {
      expect(text.split(route)).toHaveLength(2);
    }
    expect(text).not.toMatch(/Create a (label|team)/);
  });

  it("lists a route only a newer server has, with no CLI release", async () => {
    const env = setup((server) => {
      server.scopes = ["read"];
      server.extraRoutes = [
        { name: "sprints.create", scope: "structure:write", summary: "Creates a sprint." },
      ];
    });
    expect((await env.rumik(["capabilities"])).out).toMatch(
      /sprints\.create +needs structure:write/,
    );
  });

  it("names every route of the SDK that has no command", () => {
    const missing = Object.keys(ROUTES).filter((route) => ROUTE_COMMANDS[route] === undefined);
    expect(missing.sort()).toEqual(NO_COMMAND_YET);
  });

  it("does not make doctor warn about the scopes no command needs", async () => {
    for (const extra of [[], ["workflow:write", "structure:write", "people:import"]]) {
      const env = setup((server) => {
        server.scopes = ["read", "drafts:write", "publish", "lease", ...extra];
      });
      const r = await env.rumik(["doctor", "--json"]);
      const scopes = r.json.checks.find((check: { name: string }) => check.name === "scopes");
      expect(scopes.status).toBe("ok");
    }
  });

  it("on a server without newer routes, offers no command the server cannot answer", async () => {
    const env = setup((server) => {
      server.missingRoutes.add("projects.create").add("workflow.apply");
    });
    const r = await env.rumik(["capabilities", "--json"]);
    expect(routes([...r.json.can, ...r.json.needsScope])).not.toContain("projects.create");
    expect(r.json.notOnServer).toEqual([
      { route: "projects.create", command: "rumik projects create" },
      { route: "workflow.apply", command: "rumik workflow apply" },
    ]);
    expect(r.json.personOnly).toContain("Create a project");
    expect(r.json.personOnly).toContain("Change a team's statuses and GitHub rules");
    expect(r.json.scopes).toContain("workflow:write");
    expect(r.json.notes.join(" ")).not.toContain("workflow apply");
    expect((await env.rumik(["capabilities"])).out).toContain("NOT ON THIS SERVER");
  });

  it("works with a key that cannot read, and says what publish changes", async () => {
    const env = setup((server) => (server.scopes = ["drafts:write"]));
    const r = await env.rumik(["capabilities"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("THIS KEY CAN");
    expect(r.out).toContain("NEEDS ANOTHER SCOPE");
    expect(r.out).toContain("ONLY A PERSON, IN THE APP");
    expect(r.out).toContain("private drafts that a person publishes");
    expect(r.out).toContain("Without read");
  });

  it("shows one row for a command that answers two routes, with both summaries", async () => {
    const text = (await setup(() => {}).rumik(["capabilities"])).out;
    const rows = text.split("\n").filter((line) => line.startsWith("  rumik context "));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toContain("Summary of statuses.list. Summary of labels.list.");
  });

  it("names only commands that exist, for routes that exist", () => {
    const commands = new Set(COMMANDS.map((c) => `rumik ${c.path.join(" ")}`));
    for (const [route, command] of Object.entries(ROUTE_COMMANDS)) {
      expect(commands.has(command), command).toBe(true);
      expect(Object.keys(ROUTES), route).toContain(route);
    }
    const gated = PERSON_ACTIONS.flatMap((entry) => entry.route ?? []);
    expect(gated).toEqual(["teams.create", "labels.create", "projects.create", "workflow.apply"]);
  });
});
