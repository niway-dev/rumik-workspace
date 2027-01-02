import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SCRIPT = join(ROOT, "apps/desktop-tauri/scripts/prune-releases.sh");

type Release = { tag_name: string; id: number; draft: boolean };

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Runs the script against a fake `gh` that lists `releases` and records every delete. */
function prune(releases: Release[], ...args: string[]) {
  const dir = mkdtempSync(join(tmpdir(), "prune-releases-"));
  dirs.push(dir);
  writeFileSync(join(dir, "releases.json"), JSON.stringify(releases));
  const gh = join(dir, "gh");
  writeFileSync(
    gh,
    `#!/usr/bin/env bash
set -euo pipefail
if [ "$2" = "-X" ]; then echo "$3 $4" >> "${dir}/deleted"; exit 0; fi
while [ "$1" != "--jq" ]; do shift; done
jq -r "$2" "${dir}/releases.json"
`,
  );
  chmodSync(gh, 0o755);
  const run = Bun.spawnSync(["bash", SCRIPT, ...args], {
    env: { ...process.env, PATH: `${dir}:${process.env["PATH"]}`, GITHUB_REPOSITORY: "o/r" },
  });
  const log = join(dir, "deleted");
  const deletedIds = existsSync(log)
    ? readFileSync(log, "utf8")
        .trim()
        .split("\n")
        .map((line) => Number(line.replace("DELETE repos/o/r/releases/", "")))
    : [];
  const tagOf = new Map(releases.map((release) => [release.id, release.tag_name]));
  return { exitCode: run.exitCode, deleted: deletedIds.map((id) => tagOf.get(id)).sort() };
}

function releasesOf(tags: string[], draft = false): Release[] {
  return tags.map((tag_name, index) => ({ tag_name, id: index + (draft ? 1001 : 1), draft }));
}

describe("prune-releases.sh", () => {
  test("keeps the newest three of a hundred versions, by version and not by text", () => {
    const tags = Array.from({ length: 100 }, (_, n) => `desktop-tauri-v0.${n + 1}.0`);
    const { exitCode, deleted } = prune(releasesOf(tags), "desktop-tauri-v0.100.0");
    expect(exitCode).toBe(0);
    expect(deleted).toEqual(tags.slice(0, 97).sort());
  });

  test("deletes nothing with three or fewer", () => {
    const tags = ["desktop-tauri-v0.1.1", "desktop-tauri-v0.2.1", "desktop-tauri-v0.10.0"];
    expect(prune(releasesOf(tags), "desktop-tauri-v0.10.0")).toEqual({ exitCode: 0, deleted: [] });
  });

  test("never touches the feed release or the web and CLI releases", () => {
    const others = ["desktop-tauri-latest", "v0.1.0", "rumik-cli-v0.1.1", "rumik-mcp-v0.1.1"];
    const tags = [1, 2, 3, 4].map((n) => `desktop-tauri-v0.${n}.0`);
    const { deleted } = prune(releasesOf([...others, ...tags]), "desktop-tauri-v0.4.0");
    expect(deleted).toEqual(["desktop-tauri-v0.1.0"]);
  });

  test("does not count drafts, keeps a newer one and deletes an abandoned one", () => {
    const published = [1, 3, 4, 5].map((n) => `desktop-tauri-v0.${n}.0`);
    const drafts = ["desktop-tauri-v0.2.0", "desktop-tauri-v0.4.1", "desktop-tauri-v0.6.0"];
    const { deleted } = prune(
      [...releasesOf(published), ...releasesOf(drafts, true)],
      "desktop-tauri-v0.5.0",
    );
    expect(deleted).toEqual(["desktop-tauri-v0.1.0", "desktop-tauri-v0.2.0"]);
  });

  test("keeps the version the feed serves, however old", () => {
    const tags = [1, 2, 3, 4, 5].map((n) => `desktop-tauri-v0.${n}.0`);
    const { deleted } = prune(releasesOf(tags), "desktop-tauri-v0.1.0");
    expect(deleted).toEqual(["desktop-tauri-v0.2.0"]);
  });

  test("refuses to keep zero", () => {
    const { exitCode, deleted } = prune(
      releasesOf(["desktop-tauri-v0.1.0"]),
      "desktop-tauri-v0.1.0",
      "0",
    );
    expect(exitCode).toBe(1);
    expect(deleted).toEqual([]);
  });
});

describe("the repository's latest release is always a desktop one", () => {
  const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

  test.each(["release-please-config.json", "release-please-cli-config.json"])(
    "%s never takes the label",
    (path) => {
      const config = JSON.parse(read(path)) as {
        packages: Record<string, { "make-latest"?: boolean }>;
      };
      for (const pkg of Object.values(config.packages)) expect(pkg["make-latest"]).toBe(false);
    },
  );

  test("publishing moves the feed, then the label, and only then deletes old releases", () => {
    const workflow = read(".github/workflows/publish-desktop-update-feed.yml");
    const feed = workflow.indexOf('gh release upload "$FEED" feed/latest.json');
    const label = workflow.indexOf("--prerelease=false --latest\n");
    const prune = workflow.indexOf('scripts/prune-releases.sh "$TAG"');
    expect(feed).toBeGreaterThan(-1);
    expect(label).toBeGreaterThan(feed);
    expect(prune).toBeGreaterThan(label);
    expect(workflow.slice(label, prune)).toContain("if: github.event_name != 'workflow_dispatch'");
  });
});
