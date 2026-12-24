/**
 * `bun run boundary:check`: the MIT core never imports commercial code.
 *
 * `packages/*` and `apps/*` are MIT; `ee/*` holds the commercial control plane (the metering Worker
 * today). The dependency may only point one way, ee -> core (`docs/architecture.md`, "An MIT core,
 * with commercial services outside it"). This scans every source file under `packages/` and `apps/`
 * for an import, export-from, dynamic import or require whose specifier reaches `ee/` (by relative
 * path, by a bare `ee/...` specifier, or by an ee workspace's package name), and every
 * `package.json` there for a dependency on an ee workspace (by name, or by a `file:` / `link:` /
 * `portal:` / `npm:` value), every `tsconfig*.json` path that reaches `ee/`, and every symlink
 * that resolves into it. Static analysis only: it needs no build.
 */
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const MIT_ROOTS = ["packages", "apps"] as const;
const EE_ROOT = "ee";
/** Never source, at any depth. */
const ALWAYS_SKIP = new Set(["node_modules", ".git"]);
/** Tool output, skipped only as a direct child of a package root (the folder with `package.json`). */
const BUILD_OUTPUT = new Set([
  "dist",
  "build",
  "out",
  "target",
  ".astro",
  ".wrangler",
  ".turbo",
  ".source",
]);
const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|astro|mdx|vue|svelte)$/;
const TSCONFIG_FILE = /(?:^|[\\/])tsconfig[^\\/]*\.json$/;
/**
 * `import "x"`, `from "x"`, `import("x")`, `require("x")`, `require.resolve("x")` and
 * `import.meta.resolve("x")`, allowing block comments before the specifier
 * (`import(/* @vite-ignore *\/ "x")`).
 */
const SPECIFIER =
  /\b(?:from|import(?:\.meta\.resolve)?|require(?:\.resolve)?)\s*\(?\s*(?:\/\*[\s\S]*?\*\/\s*)*(["'`])([^"'`\n]+)\1/g;
/** `/// <reference path="x" />`. */
const REFERENCE = /^\s*\/\/\/\s*<reference\s+path=(["'])([^"'\n]+)\1/gm;
/** A quoted string in a tsconfig that is a path or specifier (`paths`, `extends`, `references`). */
const QUOTED = /"((?:\.{1,2}\/|ee\/|@rumik\/ee-)[^"\n]*)"/g;
const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

/** Package names of the ee workspaces, plus the `@rumik/ee-` convention for ones not yet created. */
function eePackageNames(repoRoot: string): string[] {
  const names: string[] = [];
  const eeDir = join(repoRoot, EE_ROOT);
  if (existsSync(eeDir)) {
    for (const entry of readdirSync(eeDir, { withFileTypes: true })) {
      const pkg = join(eeDir, entry.name, "package.json");
      if (!entry.isDirectory() || !existsSync(pkg)) continue;
      const name = (JSON.parse(readFileSync(pkg, "utf8")) as { name?: string }).name;
      if (typeof name === "string") names.push(name);
    }
  }
  return names;
}

/** Yields files; a symlink is yielded as-is (never followed) so the caller can check its target. */
function* walk(dir: string): Generator<string> {
  const entries = readdirSync(dir, { withFileTypes: true });
  // `src/build/` or `src/out/` is source; `build/` next to `package.json` is output.
  const isPackageRoot = entries.some((entry) => entry.isFile() && entry.name === "package.json");
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      yield join(dir, entry.name);
    } else if (entry.isDirectory()) {
      const skip = ALWAYS_SKIP.has(entry.name) || (isPackageRoot && BUILD_OUTPUT.has(entry.name));
      if (!skip) yield* walk(join(dir, entry.name));
    } else if (entry.isFile()) {
      yield join(dir, entry.name);
    }
  }
}

const isEePackage = (specifier: string, names: readonly string[]): boolean =>
  specifier.startsWith("@rumik/ee-") ||
  names.some((name) => specifier === name || specifier.startsWith(`${name}/`));

function reachesEe(
  repoRoot: string,
  file: string,
  specifier: string,
  names: readonly string[],
): boolean {
  if (specifier.startsWith(".")) {
    const target = relative(repoRoot, resolve(dirname(file), specifier));
    return target === EE_ROOT || target.startsWith(`${EE_ROOT}${sep}`);
  }
  return (
    specifier === EE_ROOT || specifier.startsWith(`${EE_ROOT}/`) || isEePackage(specifier, names)
  );
}

/** `file:../ee/x`, `link:`, `portal:`, `workspace:` paths and `npm:@rumik/ee-x@1` aliases. */
function depValueReachesEe(
  repoRoot: string,
  packageJson: string,
  value: string,
  names: readonly string[],
): boolean {
  const alias = /^npm:(@?[^@]+(?:\/[^@]+)?)/.exec(value);
  if (alias !== null) return isEePackage(alias[1] as string, names);
  const path = /^(?:file|link|portal|workspace):(.*)$/.exec(value)?.[1] ?? value;
  if (!path.startsWith(".") && !path.startsWith("ee/")) return false;
  return reachesEe(repoRoot, packageJson, path, names);
}

const safeRealpath = (path: string): string => {
  try {
    return realpathSync(path);
  } catch {
    return path; // a dangling link reaches nothing
  }
};

/** Returns one message per violation; empty when the boundary holds. */
export function findBoundaryViolations(repoRoot: string): string[] {
  const names = eePackageNames(repoRoot);
  // A symlink's target is a real path, so compare it with the real root: on macOS the temp folder
  // (and any checkout reached through a link) has a different real path.
  const realRoot = safeRealpath(repoRoot);
  const violations: string[] = [];
  for (const mitRoot of MIT_ROOTS) {
    const dir = join(repoRoot, mitRoot);
    if (!existsSync(dir) || !statSync(dir).isDirectory()) continue;
    for (const file of walk(dir)) {
      const shown = relative(repoRoot, file);
      if (lstatSync(file).isSymbolicLink()) {
        const target = relative(realRoot, safeRealpath(file));
        if (target === EE_ROOT || target.startsWith(`${EE_ROOT}${sep}`))
          violations.push(`${shown}: is a symlink into ee/ (${target})`);
      } else if (file.endsWith(`${sep}package.json`)) {
        const pkg = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
        for (const field of DEP_FIELDS) {
          const deps = pkg[field];
          if (typeof deps !== "object" || deps === null) continue;
          for (const [dep, value] of Object.entries(deps)) {
            if (isEePackage(dep, names))
              violations.push(`${shown}: ${field} lists the ee package ${dep}`);
            else if (typeof value === "string" && depValueReachesEe(repoRoot, file, value, names))
              violations.push(`${shown}: ${field}.${dep} points at ee code (${value})`);
          }
        }
      } else if (TSCONFIG_FILE.test(file)) {
        for (const match of readFileSync(file, "utf8").matchAll(QUOTED)) {
          const specifier = match[1] as string;
          if (reachesEe(repoRoot, file, specifier, names))
            violations.push(
              `${shown}: references "${specifier}", which is commercial code under ee/`,
            );
        }
      } else if (SOURCE_FILE.test(file)) {
        const text = readFileSync(file, "utf8");
        for (const match of [...text.matchAll(SPECIFIER), ...text.matchAll(REFERENCE)]) {
          const specifier = match[2] as string;
          if (reachesEe(repoRoot, file, specifier, names)) {
            violations.push(`${shown}: imports "${specifier}", which is commercial code under ee/`);
          }
        }
      }
    }
  }
  return violations;
}

if (import.meta.main) {
  const violations = findBoundaryViolations(join(import.meta.dir, ".."));
  if (violations.length > 0) {
    console.error("MIT boundary violated: packages/* and apps/* must never import ee/*:");
    for (const violation of violations) console.error(`  - ${violation}`);
    process.exit(1);
  }
  console.log("MIT boundary OK: no file under packages/ or apps/ imports ee/.");
}
