import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENTIC_WORKFLOW } from "@rumik/domain/workflow";
import { describe, expect, it } from "vitest";
import { FakeServer, makeEnv } from "./harness";

describe("workflow show", () => {
  it("prints the workspace, team and profile before the statuses and rules", async () => {
    const env = makeEnv();
    const r = await env.rumik(["workflow", "show", "--team", "core"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("profile: environment");
    expect(r.out).toContain("workspace: Acme (acme)");
    expect(r.out).toContain("team: CORE (Core)");
    expect(r.out).toContain("Statuses");
    expect(r.out).toContain("In Review (review)");
    expect(env.server.callsTo("workflow.get")[0]!.body.teamKey).toBe("CORE");
  });

  it("--json is a valid apply document and carries the metadata", async () => {
    const env = makeEnv();
    const shown = await env.rumik(["workflow", "show", "--team", "CORE", "--json"]);
    expect(shown.code).toBe(0);
    expect(shown.json.profile).toBeNull();
    expect(shown.json.workspace).toMatchObject({ name: "Acme", slug: "acme" });
    expect(shown.json.team).toMatchObject({ key: "CORE", name: "Core" });
    expect(shown.json.statuses[0]).toEqual({ name: "Backlog", category: "backlog" });
    expect(shown.json.rules).toEqual([]);
    const path = join(env.cwd, "shown.json");
    writeFileSync(path, JSON.stringify(shown.json));
    const applied = await env.rumik([
      "workflow",
      "apply",
      "--team",
      "CORE",
      "--file",
      path,
      "--json",
    ]);
    expect(applied.code).toBe(0);
    expect(applied.json.changes).toEqual([]);
  });

  it("shows the profile from a stored profile", async () => {
    const env = makeEnv({ env: {} });
    const key = `rmk_${"w".repeat(43)}`;
    env.server.validKeys.add(key);
    await env.rumik([
      "auth",
      "login",
      "--url",
      "https://fake.convex.site",
      "--key",
      key,
      "--profile",
      "work",
    ]);
    const shown = await env.rumik([
      "workflow",
      "show",
      "--team",
      "CORE",
      "--profile",
      "work",
      "--json",
    ]);
    expect(shown.code).toBe(0);
    expect(shown.json.profile).toBe("work");
    expect(shown.out).toContain("Acme");
  });

  it("rejects an unknown team with the valid keys", async () => {
    const env = makeEnv();
    const r = await env.rumik(["workflow", "show", "--team", "NOPE"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("CORE");
    expect(r.err).toContain("WEB");
  });
});

describe("workflow apply", () => {
  it("dry run prints changes and writes nothing", async () => {
    const env = makeEnv();
    const statusesBefore = JSON.stringify([...(env.server.teamStatuses.get("CORE") ?? [])]);
    const r = await env.rumik([
      "workflow",
      "apply",
      "--team",
      "CORE",
      "--preset",
      "agentic",
      "--dry-run",
    ]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("workspace: Acme (acme)");
    expect(r.out).toContain("team: CORE (Core)");
    expect(r.out).toContain("create status Ready for Agent work");
    expect(r.out).toContain("rename status In Review -> Code Review");
    expect(r.out).toContain("Dry run: nothing was written.");
    expect(JSON.stringify(env.server.teamStatuses.get("CORE") ?? [])).toBe(statusesBefore);
    expect(env.server.teamRules.get("CORE")).toEqual([]);
  });

  it("applies the preset and a second apply says No changes", async () => {
    const env = makeEnv();
    const first = await env.rumik(["workflow", "apply", "--team", "CORE", "--preset", "agentic"]);
    expect(first.code).toBe(0);
    expect(first.out).toContain("create rule all_closing_merged -> Manual QA");
    const names = (env.server.teamStatuses.get("CORE") ?? []).map((row) => row.name);
    expect(names).toContain("Code Review");
    expect(names).not.toContain("In Review");
    expect(env.server.teamRules.get("CORE")).toHaveLength(3);

    const second = await env.rumik(["workflow", "apply", "--team", "CORE", "--preset", "agentic"]);
    expect(second.code).toBe(0);
    expect(second.out).toContain("No changes.");
    const json = await env.rumik([
      "workflow",
      "apply",
      "--team",
      "CORE",
      "--preset",
      "agentic",
      "--json",
    ]);
    expect(json.code).toBe(0);
    expect(json.json.changes).toEqual([]);
    expect(json.json.dryRun).toBe(false);
    expect(json.json.team.key).toBe("CORE");
  });

  it("reads a document from a file and from stdin", async () => {
    const env = makeEnv();
    const path = join(env.cwd, "workflow.json");
    writeFileSync(path, JSON.stringify({ statuses: [{ name: "Triage", category: "backlog" }] }));
    const file = await env.rumik(["workflow", "apply", "--team", "CORE", "--file", path, "--json"]);
    expect(file.code).toBe(0);
    expect(file.json.changes).toEqual([
      { kind: "status.create", name: "Triage", category: "backlog", position: -1 },
    ]);
    const stdinEnv = makeEnv({
      stdin: JSON.stringify({ statuses: [{ name: "QA", category: "review" }] }),
    });
    const stdin = await stdinEnv.rumik([
      "workflow",
      "apply",
      "--team",
      "CORE",
      "--file",
      "-",
      "--json",
    ]);
    expect(stdin.code).toBe(0);
    expect(stdin.json.changes[0]).toMatchObject({ kind: "status.create", name: "QA" });
  });

  it("rejects invalid JSON and missing or conflicting sources without a request", async () => {
    const env = makeEnv();
    const path = join(env.cwd, "bad.json");
    writeFileSync(path, "{not json");
    const bad = await env.rumik(["workflow", "apply", "--team", "CORE", "--file", path]);
    expect(bad.code).toBe(2);
    expect(bad.err).toContain("not valid JSON");
    const none = await env.rumik(["workflow", "apply", "--team", "CORE"]);
    expect(none.code).toBe(2);
    const both = await env.rumik([
      "workflow",
      "apply",
      "--team",
      "CORE",
      "--preset",
      "agentic",
      "--file",
      path,
    ]);
    expect(both.code).toBe(2);
    expect(env.server.callsTo("workflow.apply")).toHaveLength(0);
  });

  it("refuses a key without workflow:write with exit 3", async () => {
    const server = new FakeServer();
    server.scopes = ["read"];
    const env = makeEnv({ server });
    const r = await env.rumik(["workflow", "apply", "--team", "CORE", "--preset", "agentic"]);
    expect(r.code).toBe(3);
    expect(r.err).toContain("scope");
  });

  it("clears the cached context after a real apply but not after a dry run", async () => {
    const env = makeEnv();
    await env.rumik(["context", "--json"]);
    await env.rumik(["workflow", "apply", "--team", "CORE", "--preset", "agentic", "--dry-run"]);
    const whoamiAfterDry = env.server.callsTo("agent.whoami").length;
    await env.rumik(["context", "--json"]);
    expect(env.server.callsTo("agent.whoami")).toHaveLength(whoamiAfterDry);

    await env.rumik(["workflow", "apply", "--team", "CORE", "--preset", "agentic"]);
    const afterApply = await env.rumik(["context", "--json"]);
    expect(afterApply.code).toBe(0);
    expect(
      afterApply.json.teams[0].statuses.map((status: { name: string }) => status.name),
    ).toContain("Code Review");
  });
});

describe("workflow CLI shape", () => {
  it("exposes both commands and their help", async () => {
    const env = makeEnv({ env: {} });
    const help = await env.rumik(["workflow", "--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("workflow show");
    expect(help.out).toContain("workflow apply");
    const applyHelp = await env.rumik(["workflow", "apply", "--help"]);
    expect(applyHelp.out).toContain("--preset");
    expect(applyHelp.out).toContain("--dry-run");
    expect(AGENTIC_WORKFLOW.rules?.map((rule) => rule.moveTo)).toEqual([
      "Code Review",
      "Changes Requested",
      "Manual QA",
    ]);
  });
});
