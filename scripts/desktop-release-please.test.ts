import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const CONFIG_PATH = ".github/release-please/desktop-config.json";
const MANIFEST_PATH = ".github/release-please/desktop-manifest.json";
const WORKFLOW_PATH = ".github/workflows/release-desktop-tauri.yml";
const CI_PATH = ".github/workflows/ci-desktop-tauri.yml";

type ExtraFile =
  | string
  | {
      type: string;
      path: string;
      jsonpath?: string;
    };

type DesktopPackageConfig = {
  component: string;
  "release-type": string;
  "initial-version": string;
  "bump-minor-pre-major": boolean;
  draft: boolean;
  "force-tag-creation": boolean;
  prerelease: boolean;
  "make-latest": boolean;
  "changelog-path": string;
  "extra-files": ExtraFile[];
};

type DesktopReleasePleaseConfig = {
  "separate-pull-requests": boolean;
  "include-component-in-tag": boolean;
  "include-v-in-tag": boolean;
  "draft-pull-request": boolean;
  "pull-request-title-pattern": string;
  "pull-request-header": string;
  packages: Record<string, DesktopPackageConfig>;
};

// Matches googleapis/release-please-action@v4.4.1 (release-please 17.x), where
// non-global String.replace escapes only the first "[" / "]" and "(" / ")".
function generateMatchPattern(pullRequestTitlePattern: string): RegExp {
  return new RegExp(
    `^${pullRequestTitlePattern
      .replace("[", "\\[")
      .replace("]", "\\]")
      .replace("(", "\\(")
      .replace(")", "\\)")
      .replace("${scope}", "(\\((?<branch>[\\w-./]+)\\))?")
      .replace("${component}", " ?(?<component>@?[\\w-./]*)?")
      .replace("${version}", "v?(?<version>[0-9].*)")
      .replace("${branch}", "(?<branch>[\\w-./]+)?")}$`,
  );
}

function unescapedRegexMetacharacters(pattern: string): string[] {
  let text = pattern.replace(/\$\{(?:scope|component|version|branch)\}/g, "");
  text = text.replace("(", "").replace(")", "");
  return [...text].filter((char) => /[\\^$.*+?()[\]{}|]/.test(char));
}

function readJson<T>(relativePath: string): T {
  return JSON.parse(readFileSync(join(ROOT, relativePath), "utf8")) as T;
}

function jobOf(workflowPath: string, name: string): string {
  const workflow = readFileSync(join(ROOT, workflowPath), "utf8");
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start).toBeGreaterThan(-1);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/^ {2}[\w-]+:$/m);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

describe("desktop release-please configuration", () => {
  const config = readJson<DesktopReleasePleaseConfig>(CONFIG_PATH);
  const manifest = readJson<Record<string, string>>(MANIFEST_PATH);
  const pkg = config.packages["apps/desktop-tauri"];

  test("configures an isolated draft prerelease pipeline for apps/desktop-tauri", () => {
    expect(config["separate-pull-requests"]).toBe(true);
    expect(config["include-component-in-tag"]).toBe(true);
    expect(config["include-v-in-tag"]).toBe(true);
    expect(config["draft-pull-request"]).toBe(true);
    expect(manifest).toHaveProperty("apps/desktop-tauri");

    expect(pkg).toBeDefined();
    expect(pkg?.component).toBe("desktop-tauri");
    expect(pkg?.["release-type"]).toBe("node");
    expect(pkg?.["initial-version"]).toBe("0.1.0");
    expect(pkg?.["bump-minor-pre-major"]).toBe(true);
    expect(pkg?.draft).toBe(true);
    expect(pkg?.["force-tag-creation"]).toBe(true);
    expect(pkg?.prerelease).toBe(true);
    expect(pkg?.["make-latest"]).toBe(false);
  });

  test("pull-request-title-pattern round-trips cleanly under release-please v4.4.1", () => {
    const pattern = config["pull-request-title-pattern"];
    expect(pattern).toContain("${version}");
    expect(unescapedRegexMetacharacters(pattern)).toEqual([]);

    const rendered = pattern.replace("${version}", "0.2.0");
    const match = rendered.match(generateMatchPattern(pattern));
    expect(match?.groups?.["version"]).toBe("0.2.0");
  });

  test("keeps package.json, tauri.conf.json and Cargo.toml versions wired and in sync", () => {
    expect(pkg?.["extra-files"]).toEqual([
      {
        type: "json",
        path: "src-tauri/tauri.conf.json",
        jsonpath: "$.version",
      },
      {
        type: "generic",
        path: "src-tauri/Cargo.toml",
      },
    ]);

    const pkgJson = readJson<{ version: string }>("apps/desktop-tauri/package.json");
    const tauriConf = readJson<{ version: string }>("apps/desktop-tauri/src-tauri/tauri.conf.json");
    const cargoToml = readFileSync(join(ROOT, "apps/desktop-tauri/src-tauri/Cargo.toml"), "utf8");
    const cargoVersionMatch = cargoToml.match(
      /^version\s*=\s*"([^"]+)"\s*#\s*x-release-please-version$/m,
    );

    expect(cargoVersionMatch).not.toBeNull();
    expect(tauriConf.version).toBe(pkgJson.version);
    expect(cargoVersionMatch?.[1]).toBe(pkgJson.version);
  });

  test("ignores tauri.conf.json in .oxfmtrc.json so GenericJson bumps pass oxfmt --check", () => {
    const oxfmt = readJson<{ ignorePatterns: string[] }>(".oxfmtrc.json");
    expect(oxfmt.ignorePatterns).toContain("apps/desktop-tauri/src-tauri/tauri.conf.json");
  });

  test("release-desktop-tauri.yml chains release-please without a duplicate push-tags trigger", () => {
    const workflow = readFileSync(join(ROOT, WORKFLOW_PATH), "utf8");
    expect(workflow).toContain(`config-file: ${CONFIG_PATH}`);
    expect(workflow).toContain(`manifest-file: ${MANIFEST_PATH}`);
    expect(workflow).not.toMatch(/^\s*tags:\s*$/m);
    expect(workflow).toContain("releaseId: ${{ needs.commit.outputs.release_id }}");
    expect(workflow).toContain("tagName: ${{ needs.commit.outputs.release_tag }}");
  });

  describe.each(["release-mac", "release-win-linux"])("%s", (name) => {
    const job = jobOf(WORKFLOW_PATH, name);

    test("runs on a manual dispatch, where release-please is skipped", () => {
      expect(job).toContain(
        "if: ${{ !cancelled() && needs.verify.result == 'success' && needs.check.result == 'success' }}",
      );
    });

    test("builds the commit the gate checked, not a ref that can move", () => {
      expect(job).toContain("ref: ${{ needs.commit.outputs.sha }}");
      expect(jobOf(WORKFLOW_PATH, "check")).toContain("ref: ${{ needs.commit.outputs.sha }}");
    });

    test("builds the workspace packages before the app", () => {
      const packages = job.indexOf("run: bun run build --filter='./packages/*'");
      expect(packages).toBeGreaterThan(-1);
      expect(packages).toBeLessThan(job.indexOf("uses: tauri-apps/tauri-action"));
    });

    test("signs the updates and adds them to the feed of the draft", () => {
      expect(job).toContain("TAURI_SIGNING_PRIVATE_KEY: ${{ secrets.TAURI_SIGNING_PRIVATE_KEY }}");
      expect(job).toContain("uploadUpdaterJson: true");
      expect(job).toContain("releaseDraft: true");
      expect(job).toMatch(/createUpdaterArtifacts":true|tauri\.updater\.conf\.json/);
    });
  });

  test("the installers the desktop CI rehearses are the ones a release builds", () => {
    const matrixOf = (job: string) => job.match(/^ +(?:- name|os|bundles): .+$/gm)?.slice(0, 6);
    const released = matrixOf(
      jobOf(WORKFLOW_PATH, "release-win-linux").split("strategy:")[1] ?? "",
    );
    expect(released).toHaveLength(6);
    expect(matrixOf(jobOf(CI_PATH, "installers").split("strategy:")[1] ?? "")).toEqual(released);
  });
});
