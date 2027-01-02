import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FakeServer, makeEnv } from "./harness";

describe("projects list", () => {
  it("lists the team's projects", async () => {
    const env = makeEnv();
    const r = await env.rumik(["projects", "list", "--team", "core"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("Importer");
    const json = await env.rumik(["projects", "list", "--team", "CORE", "--json"]);
    expect(json.json.projects).toEqual([
      { id: "pr-importer", name: "Importer", scopeKey: "team:team-core" },
    ]);
  });

  it("says how to create the first one when there are none", async () => {
    const env = makeEnv();
    const r = await env.rumik(["projects", "list", "--team", "WEB"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("rumik projects create --team WEB --name");
  });
});

describe("projects create", () => {
  it("creates a project that the next issue can name, even with a cached context", async () => {
    const env = makeEnv();
    await env.rumik(["context", "--json"]);
    const made = await env.rumik([
      "projects",
      "create",
      "--team",
      "CORE",
      "--name",
      "Trip Planner",
    ]);
    expect(made.code).toBe(0);
    expect(made.out).toContain('Created project "Trip Planner" in acme, team CORE.');
    expect(env.server.callsTo("projects.create")[0]!.body).toMatchObject({
      teamKey: "CORE",
      name: "Trip Planner",
      operationId: expect.any(String),
    });

    const issue = await env.rumik([
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "Places first",
      "--project",
      "trip planner",
    ]);
    expect(issue.code).toBe(0);
    const project = env.server.teamProjects.get("CORE")!.at(-1)!;
    expect(env.server.callsTo("issues.create")[0]!.body.projectId).toBe(project.id);
  });

  it("returns the existing project of that name and says it was not created", async () => {
    const env = makeEnv();
    const text = await env.rumik(["projects", "create", "--team", "CORE", "--name", "importer"]);
    expect(text.code).toBe(0);
    expect(text.out).toContain('Project "Importer" already exists in acme');
    const r = await env.rumik([
      "projects",
      "create",
      "--team",
      "CORE",
      "--name",
      "importer",
      "--json",
    ]);
    expect(r.json).toMatchObject({
      created: false,
      operationId: expect.any(String),
      projectId: "pr-importer",
      name: "Importer",
      workspace: { slug: "acme" },
    });
  });

  it("sends nothing after the write, so no later failure can hide a created project", async () => {
    const env = makeEnv();
    const made = await env.rumik(["projects", "create", "--team", "CORE", "--name", "Site"]);
    expect(made.code).toBe(0);
    expect(env.server.calls.at(-1)!.route).toBe("projects.create");
  });

  it("prints the team's key when --team is its id", async () => {
    const env = makeEnv();
    const made = await env.rumik(["projects", "create", "--team", "team-core", "--name", "Site"]);
    expect(made.out).toContain("team CORE.");
    const none = await env.rumik(["projects", "list", "--team", "team-web"]);
    expect(none.out).toContain("--team WEB --name");
  });

  it("uses the linked team, and needs a name", async () => {
    const env = makeEnv();
    writeFileSync(
      join(env.cwd, "rumik.json"),
      JSON.stringify({ workspace: "acme", workspaceId: "ws-1", team: "WEB" }),
    );
    expect((await env.rumik(["projects", "create", "--name", "Site"])).code).toBe(0);
    expect(env.server.callsTo("projects.create")[0]!.body.teamKey).toBe("WEB");
    const blank = await env.rumik(["projects", "create", "--name", " "]);
    expect(blank.code).toBe(2);
    expect(blank.err).toContain("--name");
    expect(env.server.callsTo("projects.create")).toHaveLength(1);
  });

  it("refuses a key without publish with exit 3", async () => {
    const server = new FakeServer();
    server.scopes = ["read", "drafts:write"];
    const env = makeEnv({ server });
    const r = await env.rumik(["projects", "create", "--team", "CORE", "--name", "Trip Planner"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("scope");
  });
});

describe("an unknown --project", () => {
  it("writes nothing, and tells the caller to ask before creating or dropping it", async () => {
    const env = makeEnv();
    const argv = [
      "issues",
      "create",
      "--team",
      "CORE",
      "--title",
      "T",
      "--project",
      "Trip Planner",
    ];
    const r = await env.rumik(argv);
    expect(r.code).toBe(2);
    expect(r.err).toContain('Unknown project "Trip Planner"');
    expect(r.err).toContain("rumik projects create");
    expect(r.err).toContain("ask");
    expect(env.server.callsTo("issues.create")).toHaveLength(0);
    const json = await env.rumik([...argv, "--json"]);
    expect(json.json.error.hint).toContain("rumik projects create");
  });
});
