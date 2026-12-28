import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type PullRequest, untaggedReleases } from "./check-release-tagged";

const ROOT = join(import.meta.dir, "..");
const PREFIX = "release-please--branches--main";
const CLI = `${PREFIX}--components--rumik-cli`;
const MCP = `${PREFIX}--components--rumik-mcp`;

function pullRequest(ref: string, merged_at: string | null): PullRequest {
  return {
    number: 1,
    title: "release",
    html_url: "https://example.com/1",
    merged_at,
    head: { ref },
  };
}

describe("untaggedReleases", () => {
  test("reports a merged release pull request that is still pending", () => {
    const pr = pullRequest(CLI, "2026-12-27T20:08:25Z");
    expect(untaggedReleases([pr], [CLI, MCP])).toEqual([pr]);
  });

  test("ignores a pull request closed without merging", () => {
    expect(untaggedReleases([pullRequest(CLI, null)], [CLI])).toEqual([]);
  });

  test("ignores another product, even when its branch shares the prefix", () => {
    expect(untaggedReleases([pullRequest(CLI, "2026-12-27T20:08:25Z")], [PREFIX])).toEqual([]);
  });
});

describe("release workflows", () => {
  test.each([
    ["release.yml", [PREFIX]],
    ["publish-npm.yml", [CLI, MCP]],
    ["release-desktop-tauri.yml", [`${PREFIX}--components--desktop-tauri`]],
  ])("%s checks its own release branches", (file, branches) => {
    const workflow = readFileSync(join(ROOT, ".github/workflows", file), "utf8");
    const command = workflow.match(
      /run: >-\n\s+bun scripts\/check-release-tagged\.ts\n((?:\s+release-please--\S+\n)+)/,
    );
    expect(command?.[1]?.trim().split(/\s+/)).toEqual(branches);
  });
});
