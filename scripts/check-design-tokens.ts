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

/** The CSS named colors. */
const COLOR_NAMES = (
  "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet " +
  "brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan " +
  "darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta " +
  "darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue " +
  "darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey " +
  "dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray " +
  "green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush " +
  "lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray " +
  "lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray " +
  "lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon " +
  "mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue " +
  "mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin " +
  "navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen " +
  "paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple " +
  "rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna " +
  "silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle " +
  "tomato turquoise violet wheat white whitesmoke yellow yellowgreen"
).split(" ");

const NAMED = new Set(COLOR_NAMES);

/** The other words a CSS value is written with. A string with any other word is copy, not CSS. */
const CSS_WORDS = new Set(
  (
    "solid dashed dotted double groove ridge inset outset none hidden transparent currentcolor " +
    "inherit initial unset revert important !important thin medium thick auto center top bottom " +
    "left right repeat no-repeat cover contain fixed scroll local padding-box border-box " +
    "content-box to at circle ellipse closest-side farthest-corner underline line-through " +
    "overline wavy linear-gradient radial-gradient conic-gradient repeating-linear-gradient " +
    "repeating-radial-gradient drop-shadow var calc url + - *"
  ).split(" "),
);

/** The properties whose value can hold a color. */
const COLOR_PROPERTY =
  "(?:\\w*[Cc]olor|\\w*[Ss]hadow|(?:background|border|outline|textDecoration|columnRule)\\w*|fill|stroke)";

const COLORS = [
  // Not `&#39;`, `/#add` or `abc#123`.
  /(?<![\w&#/])#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])/gi,
  /\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/gi,
  new RegExp(
    `color-mix\\((?:\\$\\{[^}]*\\}|[^"'\`$])*?(?<![\\w.-])(?:${COLOR_NAMES.join("|")})(?![\\w.-])`,
    "gi",
  ),
];

/** `href="#cafe"`, `url(#a1b)` and `querySelector("#fab")` point at an element: not colors. */
const REFERENCE =
  /(\burl\(\s*\\?["']?|\b(?:href|xlinkHref)\s*[=:]\s*\{?\s*["'`]|\b(?:querySelector(?:All)?|closest|matches)\(\s*["'`])#[\w-]+/g;

type Span = { start: number; end: number };

/**
 * Where the value of each `property:` or `property=` is. A JSX attribute ends with its own brace
 * or quote; anything else at the `,`, `;` or closing bracket of its entry, across lines.
 */
function valuesOf(source: string, property: string): Span[] {
  const starts = source.matchAll(new RegExp(`\\b${property}(\\s*(?::|=(?!=))\\s*)`, "g"));
  return [...starts].map((match) => {
    const start = match.index + match[0].length;
    // The formatter spaces every assignment, so a bare `=` is a JSX attribute.
    const attribute = match[1] === "=";
    const token = new RegExp(`${STRING.source}|[{}()\\[\\],;]`, "g");
    token.lastIndex = start;
    let depth = 0;
    for (let found = token.exec(source); found; found = token.exec(source)) {
      const char = found[0];
      if (char.length > 1) {
        if (attribute && found.index === start) return { start, end: token.lastIndex };
      } else if ("{([".includes(char)) depth += 1;
      else if ("})]".includes(char)) {
        if (depth === 0) return { start, end: found.index };
        depth -= 1;
        if (attribute && depth === 0 && source[start] === "{") {
          return { start, end: token.lastIndex };
        }
      } else if (depth === 0 && (char === "," || char === ";")) return { start, end: found.index };
    }
    return { start, end: source.length };
  });
}

const textsOf = (source: string, property: string) =>
  valuesOf(source, property).map(({ start, end }) => source.slice(start, end));

/** `#000` in a mask is its opacity, not a color anyone sees. */
function dropMasks(source: string): string {
  let result = source;
  for (const { start, end } of valuesOf(source, "(?:[Ww]ebkit)?[Mm]ask(?:Image)?")) {
    const value = result.slice(start, end).replace(/#000(?![\da-f])/gi, "    ");
    result = result.slice(0, start) + value + result.slice(end);
  }
  return result;
}

const INTERPOLATION = /\$\{([^}]*)\}/g;

/**
 * How many color names a string holds, if the whole of it reads as a CSS value. The strings inside
 * its `${…}` are read the same way.
 */
function namedIn(text: string): number {
  const inside = [...text.matchAll(INTERPOLATION)]
    .flatMap(([, expression]) => expression!.match(STRING) ?? [])
    .reduce((total, string) => total + namedIn(string), 0);
  const words = text
    .slice(1, -1)
    .replace(INTERPOLATION, " ")
    // Counted by its own pattern in `COLORS`.
    .replace(/color-mix\((?:[^()]|\([^()]*\))*\)/gi, " ")
    .replace(/#[\da-f]+/gi, " ")
    .toLowerCase()
    .split(/[\s,()/]+/)
    .filter(Boolean);
  const isCss = (word: string) =>
    NAMED.has(word) ||
    CSS_WORDS.has(word) ||
    word.startsWith("--") ||
    /^-?(?:\d*\.)?\d+(?:px|em|rem|%|deg|turn|rad|vh|vw|ch|fr|m?s)?$/.test(word);
  return inside + (words.every(isCss) ? words.filter((word) => NAMED.has(word)).length : 0);
}

/**
 * Color names in the strings of a color property's value: a ternary, a conditional object or a
 * shorthand. A string that is compared with, like `tone === "green"`, is data and is skipped.
 */
function countNamedColors(source: string): number {
  const blank = (text: string) => " ".repeat(text.length);
  const compared = new RegExp(`[!=]==?\\s*(?:${STRING.source})`, "g");
  // By position, so a value inside another value is counted once.
  const found = new Map<number, number>();
  for (const { start, end } of valuesOf(source, COLOR_PROPERTY)) {
    const value = dropKeys(source.slice(start, end), blank).replace(compared, blank);
    for (const string of value.matchAll(STRING)) {
      found.set(start + string.index, namedIn(string[0]));
    }
  }
  return [...found.values()].reduce((total, count) => total + count, 0);
}

/** The keys of a conditional value are not values: `"@media (max-width: 760px)": "13px"`. */
const dropKeys = (value: string, by: (key: string) => string = () => " ") =>
  value.replace(/(?<=[{,]\s*)(?:"[^"\n]*"|'[^'\n]*'|\[[^\]\n]*\])\s*:/g, by);

/** Pixel literals: `"13px"` and `13`, which StyleX reads as pixels. Zero is not a size. */
function countPixels(value: string): number {
  const source = dropKeys(value);
  const strings = source.match(STRING) ?? [];
  const inStrings = strings.filter((text) => /(?<![\w.-])(?!0px)(?:\d*\.)?\d+px\b/.test(text));
  // A template can set the number inside `${…}` and the unit after it.
  const interpolated = strings.flatMap((text) =>
    [...text.matchAll(/\$\{([^}]*)\}px\b/g)].map((match) => match[1]),
  );
  const bare = [source.replace(STRING, " "), ...interpolated].flatMap(
    (part) => part.match(/(?<![\w.$%*/]\s?)(?:\d*\.)?\d+(?![\w.%])/g) ?? [],
  );
  return inStrings.length + bare.filter((number) => Number(number) !== 0).length;
}

/** The literals in one file, by rule. Rules with none are left out. */
export function countLiterals(file: string, code: string): Counts {
  const source = stripComments(code);
  const colorSource = dropMasks(source.replace(REFERENCE, "$1"));
  const sum = (values: string[], count: (value: string) => number) =>
    values.reduce((total, value) => total + count(value), 0);
  const all: Record<Rule, number> = {
    color: COLORS.reduce(
      (total, pattern) => total + (colorSource.match(pattern)?.length ?? 0),
      countNamedColors(colorSource),
    ),
    fontSize: sum(textsOf(source, "fontSize"), countPixels),
    borderRadius: sum(textsOf(source, "border\\w*Radius"), countPixels),
    zIndex: sum(
      textsOf(source, "zIndex"),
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
  "packages/web-ui/src/components/rumik/workspace-auth/two-step-settings.tsx": {
    reason: "The QR code a phone camera reads: black on white in every theme.",
    counts: { color: 2 },
  },
  "packages/web-ui/src/components/rumik/rumik-mark.tsx": {
    reason: "The brand mark: its two stone colors are the same in every theme.",
  },
  "apps/fullstack-fn-and-convex/src/components/theme/theme-document.tsx": {
    counts: { color: 4 },
    reason:
      "Critical styles of both themes, painted before the stylesheet that defines the tokens loads.",
  },
  "packages/web-ui/src/components/rumik/issues-toolbar/view-tabs.tsx": {
    counts: { color: 4 },
    reason: "Mask stops of the scrolling tab track, built by a helper: only their alpha is used.",
  },
  "apps/desktop-tauri/src/features/issues/use-creatable-project-label.ts": {
    counts: { color: 1 },
    reason: "The default color of a label the user creates: data they can change.",
  },
  "apps/fullstack-fn-and-convex/src/components/issues/use-creatable-project-label.ts": {
    counts: { color: 1 },
    reason: "The default color of a label the user creates: data they can change.",
  },
  "packages/web-ui/src/components/rumik/avatar.tsx": {
    counts: { fontSize: 1 },
    reason: "Tiny mono text inside a fixed glyph, under the smallest type size.",
  },
  "packages/web-ui/src/components/rumik/chip-picker.tsx": {
    counts: { fontSize: 1, borderRadius: 1 },
    reason: "Initials in a 14px glyph (9px) and a 3px corner.",
  },
  "packages/web-ui/src/components/rumik/agent-handoff-dialog.tsx": {
    counts: { field: 1 },
    reason: "The audio option is the browser's own checkbox: the desktop tests read its checked.",
  },
  "packages/web-ui/src/components/rumik/command-palette.tsx": {
    counts: { fontSize: 1, field: 1 },
    reason:
      "The search combobox has no field box, and keeps 16px on touch screens so iOS does not zoom.",
  },
  "packages/web-ui/src/components/rumik/comment-composer.tsx": {
    counts: { field: 1 },
    reason: "The textarea has no field box: the composer frame draws it.",
  },
  "packages/web-ui/src/components/rumik/description-editor-view.tsx": {
    counts: { borderRadius: 1 },
    reason: "Tiny geometry: a 1 to 3px corner.",
  },
  "packages/web-ui/src/components/rumik/description-images.tsx": {
    counts: { field: 1 },
    reason: "The hidden file input behind the attach button.",
  },
  "packages/web-ui/src/components/rumik/directory/members-settings.tsx": {
    counts: { field: 2 },
    reason: "Native selects, drawn with the shared field styles.",
  },
  "packages/web-ui/src/components/rumik/docs/block-controls.tsx": {
    counts: { borderRadius: 1 },
    reason: "Tiny geometry: a 1 to 3px corner.",
  },
  "packages/web-ui/src/components/rumik/docs/doc-blocks-view.tsx": {
    counts: { borderRadius: 1, field: 1 },
    reason: "A 3px corner, and the read-only checkbox of a rendered task item.",
  },
  "packages/web-ui/src/components/rumik/docs/doc-prop-styles.ts": {
    counts: { fontSize: 1 },
    reason: "Tiny mono text inside a fixed glyph, under the smallest type size.",
  },
  "packages/web-ui/src/components/rumik/docs/doc-tag-chips.tsx": {
    counts: { field: 1 },
    reason: "An inline tag input the size and shape of a chip.",
  },
  "packages/web-ui/src/components/rumik/docs/doc-title-field.tsx": {
    counts: { fontSize: 1, field: 1 },
    reason: "A title typed in place, larger than the type scale and drawn without a field box.",
  },
  "packages/web-ui/src/components/rumik/docs/docs-landing.tsx": {
    counts: { fontSize: 1 },
    reason: "The landing heading, 18px, between two type sizes.",
  },
  "packages/web-ui/src/components/rumik/docs/docs-tour.tsx": {
    counts: { fontSize: 1, borderRadius: 2 },
    reason: "The tour hero heading (17px) and 2px corners.",
  },
  "packages/web-ui/src/components/rumik/docs/document-choice-dialog.tsx": {
    counts: { field: 1 },
    reason: "Native radios: there is no shared radio.",
  },
  "packages/web-ui/src/components/rumik/docs/editor-paste-markdown-command.tsx": {
    counts: { field: 1 },
    reason: "A paste target: it never shows typed text.",
  },
  "packages/web-ui/src/components/rumik/docs/markdown-import-dialog.tsx": {
    counts: { field: 3 },
    reason: "The hidden file input and native radios.",
  },
  "packages/web-ui/src/components/rumik/docs/table-controls.tsx": {
    counts: { zIndex: 1 },
    reason: "Local order inside one table, not an app layer.",
  },
  "packages/web-ui/src/components/rumik/getting-started.tsx": {
    counts: { borderRadius: 1 },
    reason: "Tiny geometry: a 1 to 3px corner.",
  },
  "packages/web-ui/src/components/rumik/issue-board/board-column.tsx": {
    counts: { borderRadius: 1 },
    reason: "Tiny geometry: a 1 to 3px corner.",
  },
  "packages/web-ui/src/components/rumik/issue-calendar/issue-calendar.tsx": {
    counts: { borderRadius: 1, zIndex: 1 },
    reason: "A 3px corner, and local order inside one calendar row.",
  },
  "packages/web-ui/src/components/rumik/issue-peek/issue-peek.tsx": {
    counts: { fontSize: 1, field: 1 },
    reason: "A title typed in place, larger than the type scale and drawn without a field box.",
  },
  "packages/web-ui/src/components/rumik/issues-toolbar/active-filter-chips.tsx": {
    counts: { field: 1 },
    reason: "The search box of a filter menu, drawn without a field box.",
  },
  "packages/web-ui/src/components/rumik/issues-toolbar/filter-option-list.tsx": {
    counts: { borderRadius: 1 },
    reason: "A 4px corner of a drawn checkbox mark inside a menu option.",
  },
  "packages/web-ui/src/components/rumik/native-select.tsx": {
    counts: { field: 1 },
    reason: "The shared native select itself.",
  },
  "packages/web-ui/src/components/rumik/new-issue-dialog.tsx": {
    counts: { fontSize: 1, field: 1 },
    reason: "A title typed in place, larger than the type scale and drawn without a field box.",
  },
  "packages/web-ui/src/components/rumik/notes/recording-card-body.tsx": {
    counts: { borderRadius: 1 },
    reason: "Tiny geometry: a 1 to 3px corner.",
  },
  "packages/web-ui/src/components/rumik/notes/recording-card-header.tsx": {
    counts: { field: 1 },
    reason: "A title typed in place, drawn without a field box.",
  },
  "packages/web-ui/src/components/rumik/notes/recording-glyphs.tsx": {
    counts: { borderRadius: 1 },
    reason: "Tiny geometry: a 1 to 3px corner.",
  },
  "packages/web-ui/src/components/rumik/notes/recording-player.tsx": {
    counts: { borderRadius: 1 },
    reason: "Tiny geometry: a 1 to 3px corner.",
  },
  "packages/web-ui/src/components/rumik/onboarding/flow-rail.tsx": {
    counts: { borderRadius: 1 },
    reason: "Tiny geometry: a 1 to 3px corner.",
  },
  "packages/web-ui/src/components/rumik/onboarding/flow-ui.tsx": {
    counts: { fontSize: 2, field: 2 },
    reason: "An input with a fixed prefix, a native select and tiny mono glyph text.",
  },
  "packages/web-ui/src/components/rumik/home/home-right.tsx": {
    counts: { field: 2 },
    reason: "The quick note is a borderless input and textarea drawn by its amber frame.",
  },
  "packages/web-ui/src/components/rumik/onboarding/step-forms.tsx": {
    counts: { fontSize: 1 },
    reason: "The price figure, 18px.",
  },
  "packages/web-ui/src/components/rumik/onboarding/step-previews.tsx": {
    counts: { fontSize: 33, borderRadius: 23 },
    reason: "Artwork: a miniature of the product, not interface.",
  },
  "packages/web-ui/src/components/rumik/rail.tsx": {
    counts: { fontSize: 1, borderRadius: 1 },
    reason: "Tiny mono text in a rail tile and a 2px corner.",
  },
  "packages/web-ui/src/components/rumik/sprint-calendar/sprint-calendar.tsx": {
    counts: { zIndex: 1 },
    reason: "Local order inside one calendar row.",
  },
  "packages/web-ui/src/components/rumik/sprint-close-dialog.tsx": {
    counts: { field: 2 },
    reason: "Native radios: there is no shared radio.",
  },
  "packages/web-ui/src/components/rumik/team-mark.tsx": {
    counts: { fontSize: 1 },
    reason: "Tiny mono text inside a fixed glyph, under the smallest type size.",
  },
  "packages/web-ui/src/components/rumik/workspace-auth/workspace-mark.tsx": {
    counts: { fontSize: 1 },
    reason: "Initials scaled to the mark size.",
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
