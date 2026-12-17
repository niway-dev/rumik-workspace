#!/usr/bin/env bun
/**
 * Packs `@rumik/cli` and `@rumik/mcp`, extracts each tarball into an isolated temp directory with
 * no `node_modules`, and verifies that:
 * 1. Both packages carry the same semver version (and match `--expect-version <v>` when given).
 * 2. Neither tarball ships any `workspace:` or `catalog:` runtime dependency.
 * 3. `@rumik/cli` includes `skills/rumik/SKILL.md` and executes `--help` and `skill print` on Node.
 * 4. `@rumik/mcp` starts cleanly on Node (exiting 1 with its env hint when unset, never a module error).
 *
 * Run: `bun run pack:check [--expect-version 0.1.0]`
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dir, "..");

type PackedManifest = {
  name?: string;
  version?: string;
  bin?: Record<string, string>;
  dependencies?: Record<string, string>;
  publishConfig?: { access?: string; exports?: Record<string, string> };
};

export function validatePackedManifest(
  pkg: PackedManifest,
  expected: { name: string; binName: string; version?: string },
): string[] {
  const problems: string[] = [];
  if (pkg.name !== expected.name) {
    problems.push(`expected name "${expected.name}", found "${pkg.name ?? "missing"}"`);
  }
  if (!/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/.test(pkg.version ?? "")) {
    problems.push(`${expected.name}: invalid semver version "${pkg.version ?? "missing"}"`);
  }
  if (expected.version !== undefined && pkg.version !== expected.version) {
    problems.push(
      `${expected.name}: version "${pkg.version}" does not match expected "${expected.version}"`,
    );
  }
  if (pkg.publishConfig?.access !== "public") {
    problems.push(`${expected.name}: publishConfig.access must be "public"`);
  }
  if (!pkg.bin?.[expected.binName]) {
    problems.push(`${expected.name}: missing bin entry "${expected.binName}"`);
  }
  for (const [dep, spec] of Object.entries(pkg.dependencies ?? {})) {
    if (spec.startsWith("workspace:") || spec.startsWith("catalog:")) {
      problems.push(
        `${expected.name}: runtime dependency "${dep}" uses "${spec}", which cannot install from npm`,
      );
    }
  }
  return problems;
}

function run(cmd: string, args: string[], cwd: string) {
  const result = spawnSync(cmd, args, { cwd, encoding: "utf8" });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? "",
    error: result.error,
  };
}

function parseExpectVersion(argv: string[]): string | undefined {
  const idx = argv.indexOf("--expect-version");
  if (idx === -1) return undefined;
  const value = argv[idx + 1];
  if (!value) throw new Error("--expect-version requires a version value (e.g. 0.1.0)");
  return value.replace(/^cli-v/, "").replace(/^v/, "");
}

function packAndVerify(
  dir: string,
  expected: { name: string; binName: string; version?: string; requiredFiles: string[] },
  tempRoot: string,
): { version: string; tarball: string; dir: string } {
  const packed = run("bun", ["pm", "pack", "--destination", tempRoot], dir);
  if (packed.status !== 0) {
    throw new Error(`bun pm pack failed in ${dir}:\n${packed.stderr}\n${packed.stdout}`);
  }
  const tgzMatch = packed.stdout.match(/(\S+\.tgz)/);
  if (!tgzMatch) {
    throw new Error(`Could not find tarball path in bun pm pack output:\n${packed.stdout}`);
  }
  const tarball = tgzMatch[1]!;
  const extractDir = join(tempRoot, expected.binName);
  mkdirSync(extractDir, { recursive: true });
  const untar = run("tar", ["-xzf", tarball, "-C", extractDir], tempRoot);
  if (untar.status !== 0) {
    throw new Error(`tar extract failed for ${tarball}: ${untar.stderr}`);
  }

  const pkgRoot = join(extractDir, "package");
  const manifest = JSON.parse(
    readFileSync(join(pkgRoot, "package.json"), "utf8"),
  ) as PackedManifest;
  const problems = validatePackedManifest(manifest, expected);
  for (const rel of expected.requiredFiles) {
    if (!existsSync(join(pkgRoot, rel))) {
      problems.push(`${expected.name}: missing required packed file "${rel}"`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Packed package validation failed:\n  - ${problems.join("\n  - ")}`);
  }
  return { version: manifest.version!, tarball, dir: pkgRoot };
}

if (import.meta.main) {
  const expectVersion = parseExpectVersion(process.argv.slice(2));
  const tempRoot = mkdtempSync(join(tmpdir(), "rumik-npm-pack-"));
  try {
    const cli = packAndVerify(
      join(ROOT, "packages/cli"),
      {
        name: "@rumik/cli",
        binName: "rumik",
        ...(expectVersion === undefined ? {} : { version: expectVersion }),
        requiredFiles: ["dist/bin.mjs", "dist/index.mjs", "skills/rumik/SKILL.md"],
      },
      tempRoot,
    );
    const mcp = packAndVerify(
      join(ROOT, "packages/mcp"),
      {
        name: "@rumik/mcp",
        binName: "rumik-mcp",
        ...(expectVersion === undefined ? {} : { version: expectVersion }),
        requiredFiles: ["dist/bin.mjs", "dist/index.mjs"],
      },
      tempRoot,
    );
    if (cli.version !== mcp.version) {
      throw new Error(
        `Version mismatch: @rumik/cli is ${cli.version}, @rumik/mcp is ${mcp.version}`,
      );
    }

    const cliHelp = run("node", [join(cli.dir, "dist/bin.mjs"), "--help"], tempRoot);
    if (cliHelp.status !== 0 || !cliHelp.stdout.includes(`rumik ${cli.version}`)) {
      throw new Error(
        `Isolated Node smoke test failed for @rumik/cli --help (exit ${cliHelp.status}):\n${cliHelp.stderr}\n${cliHelp.stdout}`,
      );
    }
    const cliSkill = run("node", [join(cli.dir, "dist/bin.mjs"), "skill", "print"], tempRoot);
    if (cliSkill.status !== 0 || !cliSkill.stdout.includes("name: rumik")) {
      throw new Error(
        `Isolated Node smoke test failed for @rumik/cli skill print (exit ${cliSkill.status}):\n${cliSkill.stderr}`,
      );
    }
    const mcpCheck = run("node", [join(mcp.dir, "dist/bin.mjs")], tempRoot);
    if (mcpCheck.status !== 1 || !mcpCheck.stderr.includes("RUMIK_URL")) {
      throw new Error(
        `Isolated Node smoke test failed for @rumik/mcp (exit ${mcpCheck.status}):\n${mcpCheck.stderr}\n${mcpCheck.stdout}`,
      );
    }
    console.log(
      `npm pack check OK: @rumik/cli@${cli.version} and @rumik/mcp@${mcp.version} verified in isolated Node runtime.`,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}
