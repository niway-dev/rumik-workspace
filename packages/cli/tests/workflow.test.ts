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

  it("renders rules with their options and unlinked-repository rules", async () => {
    const env = makeEnv();
    env.server.workflowDocument = {
      statuses: [{ name: "In Review", category: "review" }],
      rules: [
        {
          on: "open_without_changes_requested",
          moveTo: "Code Review",
          repo: "acme/web",
          branch: "main",
          allowBackward: true,
          enabled: false,
        },
        { on: "all_draft", moveTo: null },
      ],
      unlinkedRepoRules: [
        { on: "any_open", moveTo: "In Progress", repo: "acme/old", repoLinkId: "link-old" },
      ],
    };
    const r = await env.rumik(["workflow", "show", "--team", "CORE"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(
      "1. open_without_changes_requested -> Code Review (repo acme/web, branch main, allow backward, disabled)",
    );
    expect(r.out).toContain("2. all_draft no action");
    expect(r.out).toContain("Rules with an unlinked repository (not in the document)");
    expect(r.out).toContain("- any_open -> In Progress (repo acme/old) [link-old]");
    expect(r.out).toContain("In Review (review)");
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
    expect(shown.json.unlinkedRepoRules).toEqual([]);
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
    const sent = env.server.callsTo("workflow.apply")[0]!.body.document;
    expect(sent.statuses).toEqual(shown.json.statuses);
    expect(sent.rules).toEqual(shown.json.rules);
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
  it("dry run prints the changes, sends dryRun and writes nothing", async () => {
    const env = makeEnv();
    env.server.workflowChanges = [
      { kind: "status.create", name: "Ready for Agent work", category: "unstarted", position: 2.5 },
      { kind: "status.rename", from: "In Review", to: "Code Review" },
    ];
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
    expect(r.out).toContain("create status Ready for Agent work (unstarted) at position 2.5");
    expect(r.out).toContain("rename status In Review -> Code Review");
    expect(r.out).toContain("Dry run: nothing was written.");
    const [call] = env.server.callsTo("workflow.apply");
    expect(call!.body.teamKey).toBe("CORE");
    expect(call!.body.dryRun).toBe(true);
    expect(call!.body.document).toEqual(AGENTIC_WORKFLOW);

    const json = await env.rumik([
      "workflow",
      "apply",
      "--team",
      "CORE",
      "--preset",
      "agentic",
      "--dry-run",
      "--json",
    ]);
    expect(json.code).toBe(0);
    expect(json.json.dryRun).toBe(true);
    expect(json.json.changes).toEqual(env.server.workflowChanges);
  });

  it("renders every change kind", async () => {
    const env = makeEnv();
    env.server.workflowChanges = [
      { kind: "status.create", name: "Triage", category: "backlog", position: -1 },
      { kind: "status.rename", from: "In Review", to: "Code Review" },
      {
        kind: "rule.create",
        rule: {
          on: "any_open",
          moveTo: "In Progress",
          repo: "acme/web",
          branch: "main",
          allowBackward: true,
          enabled: false,
        },
        position: 10,
      },
      {
        kind: "rule.reorder",
        rule: { on: "any_open", moveTo: "In Progress" },
        from: 20,
        to: 10,
      },
      { kind: "rule.archive", rule: { on: "all_draft", moveTo: null }, position: 30 },
    ];
    const r = await env.rumik(["workflow", "apply", "--team", "CORE", "--preset", "agentic"]);
    expect(r.code).toBe(0);
    expect(r.out).toContain("create status Triage (backlog) at position -1");
    expect(r.out).toContain("rename status In Review -> Code Review");
    expect(r.out).toContain(
      "create rule any_open -> In Progress (repo acme/web, branch main, allow backward, disabled) at position 10",
    );
    expect(r.out).toContain("move rule any_open -> In Progress from position 20 to 10");
    expect(r.out).toContain("archive rule all_draft no action at position 30");
    expect(r.out).not.toContain("Dry run");
  });

  it("sends the preset and says No changes when the server returns none", async () => {
    const env = makeEnv();
    env.server.workflowChanges = [
      {
        kind: "rule.create",
        rule: { on: "all_closing_merged", moveTo: "Manual QA" },
        position: 30,
      },
    ];
    const first = await env.rumik(["workflow", "apply", "--team", "CORE", "--preset", "agentic"]);
    expect(first.code).toBe(0);
    expect(first.out).toContain("create rule all_closing_merged -> Manual QA");
    const [call] = env.server.callsTo("workflow.apply");
    expect(call!.body.teamKey).toBe("CORE");
    expect(call!.body.document).toEqual(AGENTIC_WORKFLOW);
    expect(call!.body.dryRun).toBeUndefined();

    env.server.workflowChanges = [];
    const second = await env.rumik(["workflow", "apply", "--team", "CORE", "--preset", "agentic"]);
    expect(second.code).toBe(0);
    expect(second.out).toContain("No changes.");
    expect(second.out).not.toContain("Dry run");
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

  it("sends a document from a file and from stdin unchanged", async () => {
    const env = makeEnv();
    const document = { statuses: [{ name: "Triage", category: "backlog" }] };
    env.server.workflowChanges = [
      { kind: "status.create", name: "Triage", category: "backlog", position: -1 },
    ];
    const path = join(env.cwd, "workflow.json");
    writeFileSync(path, JSON.stringify(document));
    const file = await env.rumik(["workflow", "apply", "--team", "CORE", "--file", path, "--json"]);
    expect(file.code).toBe(0);
    expect(file.json.changes).toEqual(env.server.workflowChanges);
    expect(env.server.callsTo("workflow.apply")[0]!.body.document).toEqual(document);

    const stdinDocument = { statuses: [{ name: "QA", category: "review" }] };
    const stdinEnv = makeEnv({ stdin: JSON.stringify(stdinDocument) });
    stdinEnv.server.workflowChanges = [
      { kind: "status.create", name: "QA", category: "review", position: 4.5 },
    ];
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
    expect(stdin.json.changes).toEqual(stdinEnv.server.workflowChanges);
    expect(stdinEnv.server.callsTo("workflow.apply")[0]!.body.document).toEqual(stdinDocument);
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
    env.server.workflowChanges = [{ kind: "status.rename", from: "In Review", to: "Code Review" }];
    await env.rumik(["context", "--json"]);
    await env.rumik(["workflow", "apply", "--team", "CORE", "--preset", "agentic", "--dry-run"]);
    const whoamiAfterDry = env.server.callsTo("agent.whoami").length;
    await env.rumik(["context", "--json"]);
    expect(env.server.callsTo("agent.whoami")).toHaveLength(whoamiAfterDry);

    env.server.teamStatuses.set(
      "CORE",
      (env.server.teamStatuses.get("CORE") ?? []).map((status) => ({
        ...status,
        ...(status.name === "In Review" ? { name: "Code Review" } : {}),
      })),
    );
    const applied = await env.rumik(["workflow", "apply", "--team", "CORE", "--preset", "agentic"]);
    expect(applied.code).toBe(0);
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
