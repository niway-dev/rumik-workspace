#!/usr/bin/env bun
/**
 * Packs `rumik-cli` and/or `rumik-mcp` with `npm pack` (what `npm publish` uploads), installs each
 * tarball by hand into an isolated temp `node_modules` with nothing else in it, and verifies that:
 * 1. Each selected package carries a valid semver version (and matches `--expect-version <v>` when given).
 * 2. Neither tarball ships any `workspace:` or `catalog:` runtime dependency.
 * 3. `rumik-cli` includes `README.md` and `skills/rumik/SKILL.md` and executes `--help` and `skill print` on Node.
 * 4. `rumik-mcp` includes `README.md` and starts cleanly on Node (exiting 1 with its env hint when unset, never a module error).
 * 5. No `exports` target points to `./src/` or to a file the tarball lacks, and Node can `import()`
 *    the package by name.
 *
 * Run: `bun run pack:check [--package rumik-cli|rumik-mcp] [--expect-version 0.1.1]`
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = resolve(import.meta.dir, "..");

type PackedManifest = {
  name?: string;
  version?: string;
  bin?: Record<string, string>;
  dependencies?: Record<string, string>;
  exports?: unknown;
  publishConfig?: { access?: string };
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

/** Every path an `exports` field can resolve to: strings, condition objects and fallback arrays. */
function exportTargets(exports: unknown): string[] {
  if (typeof exports === "string") return [exports];
  if (exports === null || typeof exports !== "object") return [];
  return Object.values(exports).flatMap(exportTargets);
}

export function validateExportTargets(
  pkg: Pick<PackedManifest, "name" | "exports">,
  fileExists: (target: string) => boolean,
): string[] {
  const targets = exportTargets(pkg.exports);
  if (targets.length === 0) return [`${pkg.name}: missing "exports"`];
  return targets.flatMap((target) => {
    if (target.startsWith("./src/")) {
      return [`${pkg.name}: exports target "${target}" points to source, not the built package`];
    }
    if (!fileExists(target)) {
      return [`${pkg.name}: exports target "${target}" is missing from the packed tarball`];
    }
    return [];
  });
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
  if (!value) throw new Error("--expect-version requires a version value (e.g. 0.1.1)");
  return value.replace(/^(rumik-cli|rumik-mcp|cli)-v/, "").replace(/^v/, "");
}

type TargetPackage = "rumik-cli" | "rumik-mcp";

function parseTargetPackages(argv: string[]): TargetPackage[] {
  const idx = argv.indexOf("--package");
  if (idx === -1) return ["rumik-cli", "rumik-mcp"];
  const value = argv[idx + 1];
  if (value === "rumik-cli" || value === "rumik-mcp") return [value];
  throw new Error(`--package must be "rumik-cli" or "rumik-mcp", received "${value ?? "missing"}"`);
}

function packAndVerify(
  dir: string,
  expected: {
    name: string;
    binName: string;
    version?: string;
    requiredFiles: string[];
    mainExport: string;
  },
  tempRoot: string,
): { version: string; dir: string; consumerDir: string } {
  const consumerDir = join(tempRoot, expected.binName);
  const pkgRoot = join(consumerDir, "node_modules", expected.name);
  mkdirSync(pkgRoot, { recursive: true });
  const packed = run("npm", ["pack", "--pack-destination", consumerDir], dir);
  if (packed.status !== 0) {
    throw new Error(`npm pack failed in ${dir}:\n${packed.stderr}\n${packed.stdout}`);
  }
  const tarball = readdirSync(consumerDir).find((file) => file.endsWith(".tgz"));
  if (!tarball) {
    throw new Error(`npm pack wrote no tarball for ${dir}:\n${packed.stdout}`);
  }
  const untar = run(
    "tar",
    ["-xzf", join(consumerDir, tarball), "-C", pkgRoot, "--strip-components=1"],
    tempRoot,
  );
  if (untar.status !== 0) {
    throw new Error(`tar extract failed for ${tarball}: ${untar.stderr}`);
  }

  const manifest = JSON.parse(
    readFileSync(join(pkgRoot, "package.json"), "utf8"),
  ) as PackedManifest;
  const problems = [
    ...validatePackedManifest(manifest, expected),
    ...validateExportTargets(manifest, (target) => existsSync(join(pkgRoot, target))),
  ];
  for (const rel of expected.requiredFiles) {
    if (!existsSync(join(pkgRoot, rel))) {
      problems.push(`${expected.name}: missing required packed file "${rel}"`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Packed package validation failed:\n  - ${problems.join("\n  - ")}`);
  }
  // Import by name from the consumer directory, so Node resolves through `exports`.
  const name = JSON.stringify(expected.name);
  const script = `const mod = await import(${name});
if (typeof mod.${expected.mainExport} !== "function") throw new Error("missing export ${expected.mainExport}");
import.meta.resolve(${name} + "/bin");`;
  const imported = run("node", ["--input-type=module", "-e", script], consumerDir);
  if (imported.status !== 0) {
    throw new Error(
      `Isolated Node import() failed for ${expected.name} (exit ${imported.status}):\n${imported.stderr}`,
    );
  }
  return { version: manifest.version!, dir: pkgRoot, consumerDir };
}

if (import.meta.main) {
  const argv = process.argv.slice(2);
  const expectVersion = parseExpectVersion(argv);
  const targets = parseTargetPackages(argv);
  const tempRoot = mkdtempSync(join(tmpdir(), "rumik-npm-pack-"));
  const verified: string[] = [];
  try {
    if (targets.includes("rumik-cli")) {
      const cli = packAndVerify(
        join(ROOT, "packages/cli"),
        {
          name: "rumik-cli",
          binName: "rumik",
          ...(expectVersion === undefined ? {} : { version: expectVersion }),
          requiredFiles: ["README.md", "dist/bin.mjs", "dist/index.mjs", "skills/rumik/SKILL.md"],
          mainExport: "run",
        },
        tempRoot,
      );
      const cliHelp = run("node", [join(cli.dir, "dist/bin.mjs"), "--help"], tempRoot);
      if (cliHelp.status !== 0 || !cliHelp.stdout.includes(`rumik ${cli.version}`)) {
        throw new Error(
          `Isolated Node smoke test failed for rumik-cli --help (exit ${cliHelp.status}):\n${cliHelp.stderr}\n${cliHelp.stdout}`,
        );
      }
      const cliSkill = run("node", [join(cli.dir, "dist/bin.mjs"), "skill", "print"], tempRoot);
      if (cliSkill.status !== 0 || !cliSkill.stdout.includes("name: rumik")) {
        throw new Error(
          `Isolated Node smoke test failed for rumik-cli skill print (exit ${cliSkill.status}):\n${cliSkill.stderr}`,
        );
      }
      verified.push(`rumik-cli@${cli.version}`);
    }

    if (targets.includes("rumik-mcp")) {
      const mcp = packAndVerify(
        join(ROOT, "packages/mcp"),
        {
          name: "rumik-mcp",
          binName: "rumik-mcp",
          ...(expectVersion === undefined ? {} : { version: expectVersion }),
          requiredFiles: ["README.md", "dist/bin.mjs", "dist/index.mjs"],
          mainExport: "createServer",
        },
        tempRoot,
      );
      const mcpCheck = run("node", [join(mcp.dir, "dist/bin.mjs")], tempRoot);
      if (mcpCheck.status !== 1 || !mcpCheck.stderr.includes("RUMIK_URL")) {
        throw new Error(
          `Isolated Node smoke test failed for rumik-mcp (exit ${mcpCheck.status}):\n${mcpCheck.stderr}\n${mcpCheck.stdout}`,
        );
      }
      verified.push(`rumik-mcp@${mcp.version}`);
    }

    console.log(`npm pack check OK: ${verified.join(" and ")} verified in isolated Node runtime.`);
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}
