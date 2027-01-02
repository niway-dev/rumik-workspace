#!/usr/bin/env bun
/**
 * Fails when a package that must exist once in the install resolves to more than one
 * version, or when a workspace stops taking it from the root catalog.
 *
 * Why: with `linker = "isolated"` (bunfig.toml) Bun makes one copy of a package per set
 * of resolved peer versions. Two React versions in bun.lock gave two copies of
 * `convex@1.51.0`; one Bun version linked `convex` and `convex-helpers` to the same copy
 * and another did not, so `tsc` rejected Convex's nominal types (`VObject`) on a clean
 * CI install while passing locally. One version per singleton keeps one copy whatever
 * the Bun version. See docs/features/ci-and-release.md (## Decisions).
 *
 * Run: `bun scripts/check-dependency-singletons.ts`; tested by `bun run test:scripts`.
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * `all`: exactly one version in bun.lock. `major`: at most one version per major (a
 * tool may genuinely need another major, e.g. TanStack Router's generator on zod 3).
 */
export type Scope = "all" | "major";

export interface Singleton {
  name: string;
  scope: Scope;
  /** A peer that `^x` ranges resolve on their own: needs an `overrides` pin as well. */
  override?: boolean;
}

export const SINGLETONS: readonly Singleton[] = [
  { name: "react", scope: "all", override: true },
  { name: "react-dom", scope: "all", override: true },
  { name: "@types/react", scope: "all", override: true },
  { name: "@types/react-dom", scope: "all", override: true },
  { name: "convex", scope: "all" },
  { name: "convex-helpers", scope: "all" },
  { name: "@convex-dev/better-auth", scope: "all" },
  { name: "@convex-dev/presence", scope: "all" },
  { name: "@convex-dev/prosemirror-sync", scope: "all" },
  { name: "@convex-dev/react-query", scope: "all" },
  // The component runs the kit's store: both must be the same release.
  { name: "niway-admin-kit", scope: "all" },
  { name: "niway-admin-kit-convex", scope: "all" },
  { name: "better-auth", scope: "all" },
  { name: "@better-auth/core", scope: "all" },
  { name: "@sqlite.org/sqlite-wasm", scope: "all" },
  { name: "@tiptap/core", scope: "all" },
  { name: "@tiptap/pm", scope: "all" },
  { name: "@tiptap/react", scope: "all" },
  { name: "prosemirror-model", scope: "all" },
  { name: "prosemirror-state", scope: "all" },
  { name: "prosemirror-transform", scope: "all" },
  { name: "prosemirror-view", scope: "all" },
  { name: "effect", scope: "all" },
  { name: "use-intl", scope: "all" },
  // One copy, or the app's `toast` and web-ui's `Toaster` would not see each other.
  { name: "sonner", scope: "all" },
  { name: "zod", scope: "major" },
  { name: "vite", scope: "major" },
];

/**
 * Packages a workspace must take from the catalog (`"catalog:"`) when it lists them.
 * typescript is here but not in SINGLETONS: tools such as api-extractor ship their own
 * compiler, which is harmless.
 */
export const CATALOG_REQUIRED: readonly string[] = [
  ...SINGLETONS.map((s) => s.name),
  "typescript",
  "@tiptap/starter-kit",
  "@tiptap/extension-image",
  "@tiptap/extension-list",
  "@tiptap/extension-table",
];

interface PackageJson {
  name?: string;
  packageManager?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  overrides?: Record<string, string>;
  workspaces?: { packages?: string[]; catalog?: Record<string, string> };
}

interface BunLock {
  packages: Record<string, unknown[]>;
}

/** Parses bun.lock (JSON with trailing commas) without needing `Bun.JSONC`. */
export function parseBunLock(text: string): BunLock {
  let out = "";
  let inString = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (ch === "\\") out += text[++i] ?? "";
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === ",") {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j] as string)) j++;
      if (text[j] === "}" || text[j] === "]") continue;
    }
    out += ch;
  }
  return JSON.parse(out) as BunLock;
}

/** Every resolved version of each package in bun.lock. */
export function lockVersions(lock: BunLock): Map<string, Set<string>> {
  const versions = new Map<string, Set<string>>();
  for (const entry of Object.values(lock.packages)) {
    const id = entry[0];
    if (typeof id !== "string") continue;
    const at = id.lastIndexOf("@");
    if (at <= 0) continue;
    const name = id.slice(0, at);
    const version = id.slice(at + 1);
    // Workspace links (`@rumik/x@workspace:...`) are not installs.
    if (version.startsWith("workspace:")) continue;
    let set = versions.get(name);
    if (!set) versions.set(name, (set = new Set()));
    set.add(version);
  }
  return versions;
}

const EXACT = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const major = (version: string) => version.split(".")[0] ?? version;

export interface Workspace {
  dir: string;
  pkg: PackageJson;
}

export interface Inputs {
  root: PackageJson;
  workspaces: Workspace[];
  lock: BunLock;
  /** Workflow file name to its text. */
  workflows: Record<string, string>;
}

/** Returns one message per violation; empty means healthy. */
export function check(inputs: Inputs): string[] {
  const problems: string[] = [];
  const catalog = inputs.root.workspaces?.catalog ?? {};
  const overrides = inputs.root.overrides ?? {};

  for (const s of SINGLETONS) {
    const pinned = catalog[s.name];
    if (pinned !== undefined && !EXACT.test(pinned)) {
      problems.push(`catalog: ${s.name} must be an exact version, found "${pinned}"`);
    }
    if (s.override) {
      if (pinned === undefined) problems.push(`catalog: ${s.name} is missing`);
      else if (overrides[s.name] !== pinned) {
        problems.push(
          `overrides: ${s.name} must equal the catalog (${pinned}), found ${overrides[s.name] ?? "nothing"}`,
        );
      }
    }
  }

  for (const { dir, pkg } of inputs.workspaces) {
    for (const kind of ["dependencies", "devDependencies", "optionalDependencies"] as const) {
      for (const [name, spec] of Object.entries(pkg[kind] ?? {})) {
        if (!CATALOG_REQUIRED.includes(name) || spec === "catalog:") continue;
        problems.push(`${dir}/package.json: ${kind}.${name} is "${spec}", use "catalog:"`);
      }
    }
  }

  const versions = lockVersions(inputs.lock);
  for (const s of SINGLETONS) {
    const found = [...(versions.get(s.name) ?? [])].sort();
    if (s.scope === "all") {
      if (found.length > 1) problems.push(`bun.lock: ${s.name} resolves to ${found.join(", ")}`);
      continue;
    }
    const byMajor = new Map<string, string[]>();
    for (const v of found) byMajor.set(major(v), [...(byMajor.get(major(v)) ?? []), v]);
    for (const [m, vs] of byMajor) {
      if (vs.length > 1) problems.push(`bun.lock: ${s.name}@${m} resolves to ${vs.join(", ")}`);
    }
  }

  if (!/^bun@\d+\.\d+\.\d+$/.test(inputs.root.packageManager ?? "")) {
    problems.push(
      `package.json: packageManager must be bun@x.y.z, found "${inputs.root.packageManager}"`,
    );
  }
  for (const { dir, pkg } of inputs.workspaces) {
    if (dir === "." || pkg.packageManager === undefined) continue;
    problems.push(
      `${dir}/package.json: remove packageManager ("${pkg.packageManager}"); the Bun version lives only in the root package.json`,
    );
  }
  for (const [file, text] of Object.entries(inputs.workflows)) {
    if (/^\s*bun-version:/m.test(text)) {
      problems.push(
        `.github/workflows/${file}: set up Bun with "bun-version-file: package.json", not a fixed bun-version`,
      );
    }
  }

  return problems;
}

/** Reads the inputs from a repository checkout. */
export function readInputs(rootDir: string): Inputs {
  const read = (path: string) => readFileSync(join(rootDir, path), "utf8");
  const root = JSON.parse(read("package.json")) as PackageJson;
  const workspaces: Workspace[] = [{ dir: ".", pkg: root }];
  const patterns = root.workspaces?.packages ?? [];
  const excluded = new Set(patterns.filter((p) => p.startsWith("!")).map((p) => p.slice(1)));
  for (const pattern of patterns) {
    if (pattern.startsWith("!")) continue;
    const base = pattern.replace(/\/\*$/, "");
    if (!existsSync(join(rootDir, base))) continue;
    for (const entry of readdirSync(join(rootDir, base), { withFileTypes: true })) {
      const dir = `${base}/${entry.name}`;
      if (excluded.has(dir)) continue;
      if (!entry.isDirectory() || !existsSync(join(rootDir, dir, "package.json"))) continue;
      workspaces.push({ dir, pkg: JSON.parse(read(`${dir}/package.json`)) as PackageJson });
    }
  }
  const workflows: Record<string, string> = {};
  const wfDir = join(rootDir, ".github", "workflows");
  if (existsSync(wfDir)) {
    for (const file of readdirSync(wfDir)) {
      if (/\.ya?ml$/.test(file)) workflows[file] = read(`.github/workflows/${file}`);
    }
  }
  return { root, workspaces, lock: parseBunLock(read("bun.lock")), workflows };
}

if (import.meta.main) {
  const problems = check(readInputs(process.cwd()));
  if (problems.length > 0) {
    console.error("Dependency singleton check failed:");
    for (const p of problems) console.error(`  - ${p}`);
    process.exit(1);
  }
  console.log(`Dependency singletons OK (${SINGLETONS.length} packages checked).`);
}
