// Why these hold: docs/features/ci-and-release.md, Decisions.
import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WORKFLOWS_PATH = join(import.meta.dir, "..", ".github", "workflows");
const DESKTOP_WORKFLOW = "release-desktop-tauri.yml";

type Job = {
  uses?: string;
  environment?: string | { name: string };
  steps?: { id?: string; run?: string }[];
};
type Workflow = {
  on: { workflow_dispatch?: { inputs?: Record<string, unknown> } | null };
  jobs: Record<string, Job>;
};

function usesProduction(workflow: Workflow): boolean {
  return Object.values(workflow.jobs).some(({ environment }) => {
    const name = typeof environment === "string" ? environment : environment?.name;
    return name === "production";
  });
}

const workflows = readdirSync(WORKFLOWS_PATH)
  .filter((file) => /\.ya?ml$/.test(file))
  .map((file) => {
    const text = readFileSync(join(WORKFLOWS_PATH, file), "utf8");
    return [file, Bun.YAML.parse(text) as Workflow] as const;
  });

const productionWorkflows = new Map(workflows.filter(([, workflow]) => usesProduction(workflow)));

function dispatchInputs(workflow: Workflow): string[] {
  return Object.keys(workflow.on.workflow_dispatch?.inputs ?? {});
}

describe("manual runs of the workflows that read production secrets", () => {
  test("are the deploy and the desktop release", () => {
    expect([...productionWorkflows.keys()].sort()).toEqual([
      "deploy-production.yml",
      DESKTOP_WORKFLOW,
    ]);
  });

  for (const [file, workflow] of productionWorkflows) {
    test(`${file} takes no input`, () => {
      expect(dispatchInputs(workflow)).toEqual([]);
    });
  }

  test("no workflow that calls one of them takes an input", () => {
    const callers = workflows.filter(([, { jobs }]) =>
      Object.values(jobs).some(({ uses }) => productionWorkflows.has(uses?.split("/").pop() ?? "")),
    );
    expect(callers.map(([file, workflow]) => [file, dispatchInputs(workflow)])).toEqual([
      ["release.yml", []],
    ]);
  });
});

describe("a manual run of the desktop release", () => {
  const script = productionWorkflows
    .get(DESKTOP_WORKFLOW)
    ?.jobs.commit?.steps?.find((step) => step.id === "resolve")?.run;

  function resolve(runRef: string): string[] {
    const dir = mkdtempSync(join(tmpdir(), "resolve-"));
    const output = join(dir, "output");
    const result = spawnSync("bash", ["-c", script!], {
      env: {
        PATH: process.env.PATH,
        EVENT_NAME: "workflow_dispatch",
        DEFAULT_REF: runRef,
        GITHUB_OUTPUT: output,
      },
      encoding: "utf8",
    });
    expect(result.stderr).toBe("");
    const lines = readFileSync(output, "utf8").trim().split("\n");
    rmSync(dir, { recursive: true });
    return lines;
  }

  test("from a release tag attaches to that tag's release", () => {
    expect(resolve("refs/tags/desktop-tauri-v1.2.3")).toEqual([
      "ref=refs/tags/desktop-tauri-v1.2.3",
      "release_tag=desktop-tauri-v1.2.3",
      "release_id=",
    ]);
  });

  test("from a branch named like a release tag releases nothing", () => {
    expect(resolve("refs/heads/desktop-tauri-v1.2.3")).toContain("release_tag=");
  });
});
