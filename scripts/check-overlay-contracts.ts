#!/usr/bin/env bun
/**
 * Every overlay has a keyboard contract test: Escape closes it, focus moves in and comes back.
 *
 * It counts the places in a file that draw an overlay (a shared dialog, popover or menu, or a
 * hand-made one with an overlay role) and the contract tests that name that file in `source`. A
 * file with more overlays than contracts fails, so a new one cannot arrive untested. See
 * `docs/features/web-ui-and-tokens.md` ("Keyboard and screen readers").
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";

export const ROOTS = [
  "packages/web-ui/src",
  "apps/desktop-tauri/src",
  "apps/fullstack-fn-and-convex/src",
];

/** The primitives themselves: what they draw is checked where it is used. */
const PRIMITIVES = "packages/web-ui/src/components/ui/";

const SITES = [
  /<(?:Dialog|AlertDialog|Sheet|Popover|DropdownMenu|ContextMenu|Combobox|Select)Content\b/g,
  /(?<!\[)\brole=(?:\{\s*)?["'](?:dialog|alertdialog|menu|listbox)["']/g,
  /\buseKeyboardLayer(?:<[^>]*>)?\(/g,
];

/** Overlays without a contract row, and what covers each instead. */
export type Exceptions = Record<string, { sites: number; reason: string }>;

/** Strings are matched first and kept, so the `/*` of a glob or the `//` of a URL opens nothing. */
export const stripComments = (code: string) =>
  code.replace(
    /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\\n]|\\.)*`)|\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm,
    (_match, text: string | undefined) => text ?? "",
  );

/** How many overlays a file draws. */
export function countSites(code: string): number {
  const source = stripComments(code);
  const count = (pattern: RegExp) => source.match(pattern)?.length ?? 0;
  const [shared, roles, layers] = SITES.map(count) as [number, number, number];
  // A hand-made layer usually has both a role and the hook: that is one overlay.
  return shared + Math.max(roles, layers);
}

/** The files a test names as `source`, or alone on the line of a table row: once per contract. */
export function contractSources(code: string): string[] {
  const source = stripComments(code);
  if (!source.includes("expectOverlayContract")) return [];
  const named =
    /(?:\bsource:\s*|^[ \t]*(?=\S+,?[ \t]*$))["'`]((?:packages|apps)\/[^"'`]+\.tsx)["'`]/gm;
  return [...source.matchAll(named)].map((match) => match[1]!);
}

export function findProblems(files: ReadonlyMap<string, string>, exceptions: Exceptions): string[] {
  const covered = new Map<string, number>();
  const drawn = new Map<string, number>();
  for (const [file, code] of files) {
    if (/\.test\.tsx?$/.test(file)) {
      for (const source of contractSources(code)) {
        covered.set(source, (covered.get(source) ?? 0) + 1);
      }
    } else if (file.endsWith(".tsx") && !file.startsWith(PRIMITIVES)) {
      const sites = countSites(code);
      if (sites > 0) drawn.set(file, sites);
    }
  }
  const problems: string[] = [];
  for (const [file, sites] of drawn) {
    const tested = covered.get(file) ?? 0;
    const excepted = exceptions[file]?.sites ?? 0;
    if (tested + excepted < sites) {
      problems.push(
        `${file}: draws ${sites} overlay(s), ${tested} with a keyboard contract${excepted === 0 ? "" : ` and ${excepted} excepted`}.`,
      );
    }
  }
  for (const [file, sources] of covered) {
    if (!files.has(file))
      problems.push(`${file}: ${sources} contract(s) name a file that is gone.`);
  }
  for (const [file, { sites }] of Object.entries(exceptions)) {
    if ((drawn.get(file) ?? 0) < sites) problems.push(`${file}: its exception is out of date.`);
  }
  return problems.sort();
}

export const EXCEPTIONS: Exceptions = {
  "packages/web-ui/src/components/rumik/settings/settings-panel.tsx": {
    sites: 1,
    reason:
      "Search results listed in the sidebar in place of the pages, not an overlay: focus never leaves the field, and Escape clears it (settings-panel.test.tsx).",
  },
  "packages/web-ui/src/components/rumik/docs/add-doc-dialog.tsx": {
    sites: 1,
    reason:
      "The result list inside the add dialog's popover, not an overlay of its own: the popover's contract row covers it (add-doc-dialog.test.tsx).",
  },
  "packages/web-ui/src/components/rumik/command-palette.tsx": {
    sites: 2,
    reason: "The body of CommandMenu, whose contract row opens it: the dialog and its result list.",
  },
  "apps/desktop-tauri/src/features/recorder-panel/recorder-panel-view.tsx": {
    sites: 2,
    reason:
      "A native window of its own: it has no trigger in the page to return focus to. Escape hides the window without touching the recording (recorder-panel.test.tsx).",
  },
};

function readTree(root: string, cwd: string, into: Map<string, string>): void {
  for (const entry of readdirSync(join(cwd, root), { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !/\.tsx?$/.test(entry.name)) continue;
    const path = join(entry.parentPath, entry.name);
    into.set(relative(cwd, path).replaceAll("\\", "/"), readFileSync(path, "utf8"));
  }
}

export function readSources(cwd: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const root of ROOTS) readTree(root, cwd, files);
  return files;
}

if (import.meta.main) {
  const problems = findProblems(readSources(join(import.meta.dir, "..")), EXCEPTIONS);
  if (problems.length > 0) {
    console.error(
      `Overlays without a keyboard contract test:\n${problems.map((line) => `  - ${line}`).join("\n")}\n` +
        "Add a row that calls expectOverlayContract (@rumik/web-ui/testing) with the file in `source`.",
    );
    process.exit(1);
  }
  console.log("Every overlay has a keyboard contract test.");
}
