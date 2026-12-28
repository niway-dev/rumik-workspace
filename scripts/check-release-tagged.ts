/**
 * `bun scripts/check-release-tagged.ts <head-branch>...` fails when a merged release pull request
 * from one of those branches was never tagged. release-please exits 0 when it cannot read a merged
 * release pull request's title, so without this the release is skipped and the run stays green
 * (docs/features/ci-and-release.md). Needs `gh` with `GH_TOKEN`, and `GITHUB_REPOSITORY`.
 */
import { spawnSync } from "node:child_process";

export const PENDING_LABEL = "autorelease: pending";

export type PullRequest = {
  number: number;
  title: string;
  html_url: string;
  merged_at: string | null;
  head: { ref: string };
};

export function untaggedReleases(
  pullRequests: readonly PullRequest[],
  branches: readonly string[],
): PullRequest[] {
  return pullRequests.filter((pr) => pr.merged_at !== null && branches.includes(pr.head.ref));
}

function ghApi(...args: string[]): string {
  const result = spawnSync("gh", ["api", ...args], { encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(`gh api ${args.join(" ")} failed: ${result.error?.message ?? result.stderr}`);
  }
  return result.stdout;
}

function main(): void {
  const branches = process.argv.slice(2);
  const repository = process.env["GITHUB_REPOSITORY"];
  if (branches.length === 0 || !repository) {
    throw new Error("Usage: GITHUB_REPOSITORY=<owner/repo> check-release-tagged.ts <branch>...");
  }

  const label = encodeURIComponent(PENDING_LABEL);
  const numbers = ghApi(
    "--paginate",
    `repos/${repository}/issues?state=closed&labels=${label}&per_page=100`,
    "--jq",
    ".[] | select(.pull_request.merged_at != null) | .number",
  )
    .split("\n")
    .filter(Boolean);
  const pullRequests = numbers.map(
    (number) => JSON.parse(ghApi(`repos/${repository}/pulls/${number}`)) as PullRequest,
  );

  const untagged = untaggedReleases(pullRequests, branches);
  for (const pr of untagged) {
    console.error(
      `::error::Release pull request #${pr.number} was merged but not tagged, so nothing was released. ` +
        `Make its title "${pr.title}" match pull-request-title-pattern, then choose "Re-run all jobs" (not only the failed one): ${pr.html_url}`,
    );
  }
  if (untagged.length > 0) process.exit(1);
  console.log("Every merged release pull request has its tag.");
}

if (import.meta.main) main();
