#!/usr/bin/env bun
/**
 * A new look value comes from a token, not from a literal typed where it is used.
 *
 * It counts, per file: literal colors, `fontSize` and `borderRadius` set in pixels, numeric
 * `zIndex`, and raw `<input>`, `<select>` and `<textarea>`. `design-tokens-baseline.json` holds the
 * counts that already exist. A higher count fails. A lower one fails too until the baseline is
 * lowered (`bun run tokens:check --update`, which never raises a count), so it only shrinks. See
 * `docs/features/web-ui-and-tokens.md`.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { readSources, stripComments } from "./check-overlay-contracts";

export const RULES = ["color", "fontSize", "borderRadius", "zIndex", "field"] as const;
export type Rule = (typeof RULES)[number];
export type Counts = Partial<Record<Rule, number>>;
export type Baseline = Record<string, Counts>;
/** Without `counts` the whole file is out; with them, only that many literals are. */
export type Exceptions = Record<string, { reason: string; counts?: Counts }>;

/** The primitives, which are where raw values belong, and the folders this check leaves alone. */
const EXCLUDED = [
  "packages/web-ui/src/components/ui/",
  // Rebuilt by other work: counting them would make every change there edit the baseline.
  "apps/desktop-tauri/src/features/recorder-panel/",
  "apps/desktop-tauri/src/features/settings/",
  "apps/fullstack-fn-and-convex/src/components/team-settings/",
  "apps/fullstack-fn-and-convex/src/components/legal/",
  // Hero art of the sign-in page.
  "apps/fullstack-fn-and-convex/src/components/auth/hero-terrain.tsx",
];

/** Tests assert literal values, and generated files are not ours to edit. */
const SKIPPED =
  /\.(?:test|d)\.tsx?$|\/(?:__tests__|test)\/|\/(?:test-setup|vitest\.setup|bindings|env\.generated|routeTree\.gen)\.tsx?$/;

const STRING = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`/g;

const COLOR_NAMES = "white|black|red|green|blue|gray|grey|orange|yellow|purple";
const COLORS = [
  // Not `&#39;`, `/#add` or `abc#123`.
  /(?<![\w&#/])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])/gi,
  /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/g,
  new RegExp(
    `\\b(?:[\\w]*[Cc]olor|background|fill|stroke|border\\w*|outline)\\s*[:=]\\s*\\{?\\s*["'\`](?:${COLOR_NAMES})\\b`,
    "g",
  ),
  new RegExp(
    `color-mix\\((?:\\$\\{[^}]*\\}|[^"'\`$])*?(?<![\\w.-])(?:${COLOR_NAMES})(?![\\w.-])`,
    "g",
  ),
];

/** `#000` in a gradient is a mask's opacity, not a color anyone sees. */
const dropMasks = (source: string) =>
  source.replace(STRING, (text) =>
    text.includes("gradient(") ? text.replace(/#000(?![\da-f])/gi, "") : text,
  );

/** What follows `property:` or `property=`: a whole `{…}`, or up to the end of the entry. */
function valuesOf(source: string, property: string): string[] {
  const starts = source.matchAll(new RegExp(`\\b${property}\\s*(?::|=(?!=))\\s*`, "g"));
  return [...starts].map((match) => {
    const start = match.index + match[0].length;
    const token = new RegExp(`${STRING.source}|[{}()\\[\\],;\\n]`, "g");
    token.lastIndex = start;
    let depth = 0;
    for (let found = token.exec(source); found; found = token.exec(source)) {
      const char = found[0];
      if (char.length > 1) continue;
      if ("{([".includes(char)) depth += 1;
      else if ("})]".includes(char)) {
        if (depth === 0) return source.slice(start, found.index);
        depth -= 1;
      } else if (depth === 0 && ",;\n".includes(char)) return source.slice(start, found.index);
    }
    return source.slice(start);
  });
}

/** The keys of a conditional value are not values: `"@media (max-width: 760px)": "13px"`. */
const dropKeys = (value: string) =>
  value.replace(/(?<=[{,]\s*)(?:"[^"\n]*"|'[^'\n]*'|\[[^\]\n]*\])\s*:/g, " ");

/** Pixel literals: `"13px"` and `13`, which StyleX reads as pixels. Zero is not a size. */
function countPixels(value: string): number {
  const source = dropKeys(value);
  const strings = source.match(STRING) ?? [];
  const inStrings = strings.filter((text) => /(?<![\w.-])(?!0px)(?:\d*\.)?\d+px\b/.test(text));
  const bare = source.replace(STRING, " ").match(/(?<![\w.$%*/]\s?)(?:\d*\.)?\d+(?![\w.%])/g) ?? [];
  return inStrings.length + bare.filter((number) => Number(number) !== 0).length;
}

/** The literals in one file, by rule. Rules with none are left out. */
export function countLiterals(file: string, code: string): Counts {
  const source = stripComments(code);
  const colorSource = dropMasks(source);
  const sum = (values: string[], count: (value: string) => number) =>
    values.reduce((total, value) => total + count(value), 0);
  const all: Record<Rule, number> = {
    color: COLORS.reduce((total, pattern) => total + (colorSource.match(pattern)?.length ?? 0), 0),
    fontSize: sum(valuesOf(source, "fontSize"), countPixels),
    borderRadius: sum(valuesOf(source, "border\\w*Radius"), countPixels),
    zIndex: sum(
      valuesOf(source, "zIndex"),
      (value) => dropKeys(value).match(/(?<![\w.$])\d+(?![\w.%])/g)?.length ?? 0,
    ),
    field: file.endsWith(".tsx")
      ? (source.match(/<(?:input|select|textarea)(?![\w-])/g)?.length ?? 0)
      : 0,
  };
  return Object.fromEntries(Object.entries(all).filter(([, count]) => count > 0));
}

/** The counts that the baseline is compared with: exclusions and exceptions taken out. */
export function measure(files: ReadonlyMap<string, string>, exceptions: Exceptions): Baseline {
  const measured: Baseline = {};
  for (const file of [...files.keys()].sort()) {
    if (SKIPPED.test(file) || EXCLUDED.some((folder) => file.startsWith(folder))) continue;
    const exception = exceptions[file];
    if (exception && !exception.counts) continue;
    const counts = countLiterals(file, files.get(file)!);
    for (const rule of RULES) {
      const left = (counts[rule] ?? 0) - (exception?.counts?.[rule] ?? 0);
      if (left > 0) counts[rule] = left;
      else delete counts[rule];
    }
    if (Object.keys(counts).length > 0) measured[file] = counts;
  }
  return measured;
}

function staleExceptions(files: ReadonlyMap<string, string>, exceptions: Exceptions): string[] {
  return Object.entries(exceptions)
    .filter(([file, { counts }]) => {
      const code = files.get(file);
      if (code === undefined) return true;
      const found = countLiterals(file, code);
      if (!counts) return Object.keys(found).length === 0;
      return RULES.some((rule) => (found[rule] ?? 0) < (counts[rule] ?? 0));
    })
    .map(([file]) => `${file}: its exception is out of date.`);
}

export function findProblems(
  files: ReadonlyMap<string, string>,
  baseline: Baseline,
  exceptions: Exceptions,
): { higher: string[]; lower: string[]; stale: string[] } {
  const measured = measure(files, exceptions);
  const higher: string[] = [];
  const lower: string[] = [];
  for (const file of [...new Set([...Object.keys(measured), ...Object.keys(baseline)])].sort()) {
    for (const rule of RULES) {
      const now = measured[file]?.[rule] ?? 0;
      const before = baseline[file]?.[rule] ?? 0;
      if (now > before) higher.push(`${file}: ${rule} went from ${before} to ${now}.`);
      if (now < before) lower.push(`${file}: ${rule} dropped from ${before} to ${now}.`);
    }
  }
  return { higher, lower, stale: staleExceptions(files, exceptions) };
}

export function totals(baseline: Baseline): Record<Rule, number> {
  const sum = (rule: Rule) =>
    Object.values(baseline).reduce((total, counts) => total + (counts[rule] ?? 0), 0);
  return Object.fromEntries(RULES.map((rule) => [rule, sum(rule)])) as Record<Rule, number>;
}

export const EXCEPTIONS: Exceptions = {
  "packages/web-ui/src/components/rumik/rumik-mark.tsx": {
    reason: "The brand mark: its two stone colors are the same in every theme.",
  },
  "apps/fullstack-fn-and-convex/src/routes/__root.tsx": {
    counts: { color: 2 },
    reason: "Critical styles, painted before the stylesheet that defines the tokens loads.",
  },
  "apps/desktop-tauri/src/features/issues/use-creatable-project-label.ts": {
    counts: { color: 1 },
    reason: "The default color of a label the user creates: data they can change.",
  },
  "apps/fullstack-fn-and-convex/src/components/issues/use-creatable-project-label.ts": {
    counts: { color: 1 },
    reason: "The default color of a label the user creates: data they can change.",
  },
};

export const BASELINE_FILE = "scripts/design-tokens-baseline.json";

export function readBaseline(cwd: string): Baseline {
  return JSON.parse(readFileSync(join(cwd, BASELINE_FILE), "utf8")) as Baseline;
}

if (import.meta.main) {
  const cwd = join(import.meta.dir, "..");
  const path = join(cwd, BASELINE_FILE);
  const files = readSources(cwd);
  const update = process.argv.includes("--update");
  // With no baseline yet, `--update` records today's counts.
  const first = update && !existsSync(path);
  const measured = measure(files, EXCEPTIONS);
  const { higher, lower, stale } = findProblems(
    files,
    first ? measured : readBaseline(cwd),
    EXCEPTIONS,
  );
  const failures = [...higher, ...stale, ...(update ? [] : lower)];
  if (failures.length > 0) {
    console.error(
      `Design token check failed:\n${failures.map((line) => `  - ${line}`).join("\n")}`,
    );
    if (higher.length > 0) {
      console.error(
        "Use a token from @rumik/tokens (v5 colors, typeScale, radii, layers) or a shared " +
          "component from @rumik/web-ui/components/ui.",
      );
    }
    if (lower.length > 0 && !update) {
      console.error("A count dropped: record it with `bun run tokens:check --update`.");
    }
    process.exit(1);
  }
  if (update) writeFileSync(path, `${JSON.stringify(measured, null, 2)}\n`);
  const total = Object.entries(totals(measured)).map(([rule, count]) => `${rule} ${count}`);
  console.log(`No new literals. Baseline: ${total.join(", ")}.`);
}
