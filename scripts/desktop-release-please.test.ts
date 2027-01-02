import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const CONFIG_PATH = ".github/release-please/desktop-config.json";
const MANIFEST_PATH = ".github/release-please/desktop-manifest.json";
const WORKFLOW_PATH = ".github/workflows/release-desktop-tauri.yml";
const FEED_PATH = ".github/workflows/publish-desktop-update-feed.yml";
const CI_PATH = ".github/workflows/ci-desktop-tauri.yml";
const APP_PATH = "apps/desktop-tauri";
// Server code; see docs/features/ci-and-release.md, Decisions.
const SERVER_PACKAGE = "packages/convex-api";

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
  "exclude-paths": string[];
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

type PackageJson = {
  name: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

function trackedFolders(): string[] {
  const files = execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" }).split("\n");
  const folders = new Set<string>();
  for (const file of files) {
    const [top, second, ...rest] = file.split("/");
    if (top === undefined || second === undefined) continue;
    const isWorkspaceGroup = (top === "apps" || top === "packages") && rest.length > 0;
    folders.add(isWorkspaceGroup ? `${top}/${second}` : top);
  }
  return [...folders].sort();
}

function desktopWorkspaceFolders(): string[] {
  const folderOf = new Map<string, string>();
  for (const folder of trackedFolders()) {
    if (!existsSync(join(ROOT, folder, "package.json"))) continue;
    folderOf.set(readJson<PackageJson>(`${folder}/package.json`).name, folder);
  }
  const found = new Set<string>();
  const visit = (folder: string, withDev: boolean) => {
    if (found.has(folder)) return;
    found.add(folder);
    const pkg = readJson<PackageJson>(`${folder}/package.json`);
    const names = Object.keys({ ...pkg.dependencies, ...(withDev ? pkg.devDependencies : {}) });
    for (const name of names) {
      const next = folderOf.get(name);
      if (next !== undefined && next !== SERVER_PACKAGE) visit(next, false);
    }
  };
  visit(APP_PATH, true);
  return [...found].sort();
}

describe("desktop release-please configuration", () => {
  const config = readJson<DesktopReleasePleaseConfig>(CONFIG_PATH);
  const manifest = readJson<Record<string, string>>(MANIFEST_PATH);
  const pkg = config.packages["."];

  test("the release sees every folder the app is built from, and no other", () => {
    const shipped = desktopWorkspaceFolders();
    expect(shipped).toContain("packages/web-ui");
    expect(shipped).toContain("packages/i18n");
    expect(pkg?.["exclude-paths"]).toEqual(
      trackedFolders().filter((folder) => !shipped.includes(folder)),
    );
  });

  test("the workflow runs on a push to every folder the app is built from", () => {
    const workflow = readFileSync(join(ROOT, WORKFLOW_PATH), "utf8");
    const paths = workflow.match(/^ {4}paths:\n((?: {6}- .+\n)+)/m)?.[1] ?? "";
    const watched = [...paths.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
    expect(watched).toEqual([
      ...desktopWorkspaceFolders().map((folder) => `${folder}/**`),
      CONFIG_PATH,
      MANIFEST_PATH,
      WORKFLOW_PATH,
    ]);
  });

  test("the workflow reads the outputs of a package at the repository root", () => {
    const job = jobOf(WORKFLOW_PATH, "release-please");
    expect(job).toContain("release_created: ${{ steps.release.outputs.release_created }}");
    expect(job).toContain("tag_name: ${{ steps.release.outputs.tag_name }}");
    expect(job).toContain("release_id: ${{ steps.release.outputs.id }}");
  });

  test("configures an isolated draft release pipeline for apps/desktop-tauri", () => {
    expect(config["separate-pull-requests"]).toBe(true);
    expect(config["include-component-in-tag"]).toBe(true);
    expect(config["include-v-in-tag"]).toBe(true);
    expect(config["draft-pull-request"]).toBe(true);
    expect(Object.keys(config.packages)).toEqual(["."]);
    expect(Object.keys(manifest)).toEqual(["."]);

    expect(pkg).toBeDefined();
    expect(pkg?.component).toBe("desktop-tauri");
    expect(pkg?.["release-type"]).toBe("simple");
    expect(pkg?.["changelog-path"]).toBe(`${APP_PATH}/CHANGELOG.md`);
    expect(pkg?.["initial-version"]).toBe("0.1.0");
    expect(pkg?.["bump-minor-pre-major"]).toBe(true);
    expect(pkg?.draft).toBe(true);
    expect(pkg?.["force-tag-creation"]).toBe(true);
    expect(pkg?.prerelease).toBe(false);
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
      { type: "json", path: `${APP_PATH}/package.json`, jsonpath: "$.version" },
      { type: "json", path: `${APP_PATH}/src-tauri/tauri.conf.json`, jsonpath: "$.version" },
      { type: "generic", path: `${APP_PATH}/src-tauri/Cargo.toml` },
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
    expect(manifest["."]).toBe(pkgJson.version);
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

  describe("merging the release pull request publishes the app", () => {
    const publish = jobOf(WORKFLOW_PATH, "publish");
    const feed = jobOf(WORKFLOW_PATH, "feed");

    test("publishes only when every build and check passed, and never on a manual dispatch", () => {
      expect(publish).toContain(
        "needs: [commit, verify, check, release-mac, release-win-linux, check-feed]",
      );
      // A status function here would drop the implicit success() and publish after a failed build.
      expect(publish.match(/^ {4}if: .+$/m)?.[0]).toBe(
        "    if: ${{ github.event_name == 'push' && needs.commit.outputs.release_tag != '' }}",
      );
      expect(publish).toContain('gh release edit "$TAG" -R "$GITHUB_REPOSITORY" --draft=false');
    });

    test("moves the update feed once, by calling its workflow", () => {
      expect(publish).toContain("GH_TOKEN: ${{ github.token }}");
      expect(feed).toContain("needs: [commit, publish]");
      expect(feed).toContain(`uses: ./${FEED_PATH}`);
      expect(feed).toContain("tag: ${{ needs.commit.outputs.release_tag }}");
      const called = readFileSync(join(ROOT, FEED_PATH), "utf8");
      expect(called).toContain("  workflow_call:\n");
      expect(called).toContain("if: github.event_name != 'release' || startsWith(");
    });

    test("neither publishes nor moves the feed back behind a newer version", () => {
      const check = 'run: apps/desktop-tauri/scripts/check-newest-release.sh "$TAG"';
      expect(publish.indexOf(check)).toBeGreaterThan(-1);
      expect(publish.indexOf(check)).toBeLessThan(publish.indexOf("--draft=false"));
      const moves = jobOf(FEED_PATH, "publish-feed");
      // A rollback is a manual dispatch, the one event that may serve an older version.
      const guard = moves.indexOf(`if: github.event_name != 'workflow_dispatch'\n        ${check}`);
      expect(guard).toBeGreaterThan(-1);
      expect(guard).toBeLessThan(moves.indexOf("gh release upload"));
    });

    test.each([
      ["0.3.0", ["desktop-tauri-v0.2.1", "desktop-tauri-v0.3.0"], 0],
      ["0.10.0", ["desktop-tauri-v0.9.0", "desktop-tauri-v0.2.1"], 0],
      ["0.3.0", ["desktop-tauri-v0.2.1", "desktop-tauri-v0.4.0"], 1],
      ["0.3.0", ["desktop-tauri-latest", "v9.0.0", "rumik-cli-v9.0.0"], 0],
      ["0.1.0", [], 0],
    ])("check-newest-release.sh: %s with %p published exits %i", (version, published, status) => {
      const releases = [
        ...published.map((tag_name) => ({ tag_name, draft: false })),
        { tag_name: "desktop-tauri-v99.0.0", draft: true },
      ];
      const fakeGh = `gh() { while [ "$1" != "--jq" ]; do shift; done; jq -r "$2" <<< "$RELEASES"; }`;
      const run = spawnSync(
        "bash",
        ["-c", `${fakeGh}\nexport -f gh\nbash "$SCRIPT" "desktop-tauri-v${version}"`],
        {
          env: {
            PATH: process.env["PATH"],
            RELEASES: JSON.stringify(releases),
            SCRIPT: join(ROOT, "apps/desktop-tauri/scripts/check-newest-release.sh"),
            GITHUB_REPOSITORY: "owner/repo",
          },
          encoding: "utf8",
        },
      );
      expect(run.status).toBe(status);
      expect(run.stdout.includes("::error::")).toBe(status === 1);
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
