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

const NEWER_ROUTES = ["teams.create", "labels.create"];

function setup(change: (server: FakeServer) => void) {
  const server = new FakeServer();
  for (const route of NEWER_ROUTES) server.missingRoutes.add(route);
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
    expect(r.json.personOnly).toContain("Create a team");
    expect(r.json.personOnly).toContain("Create a label");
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

  it("follows a newer server: a route it gains leaves the people-only list", async () => {
    const env = setup((server) => {
      server.missingRoutes.clear();
      server.extraRoutes = [
        { name: "labels.create", scope: "structure:write", summary: "Creates a label." },
        { name: "teams.create", scope: "structure:write", summary: "Creates a team." },
      ];
    });
    const r = await env.rumik(["capabilities", "--json"]);
    expect(r.json.personOnly).not.toContain("Create a label");
    expect(r.json.personOnly).not.toContain("Create a team");
    expect(r.json.needsScope).toContainEqual({
      route: "labels.create",
      command: null,
      summary: "Creates a label.",
      scopes: ["structure:write"],
    });
    const text = (await env.rumik(["capabilities"])).out;
    expect(text).toContain("labels.create (no rumik command)  needs structure:write");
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
