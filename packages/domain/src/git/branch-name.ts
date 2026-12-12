import { isValidGitRefName } from "./ref-name";

/** The workspace's default `branchNameTemplate`. */
export const DEFAULT_BRANCH_TEMPLATE = "{type}/{key}-{slug}";

/** A branch name never exceeds this many characters; only `{slug}` gives way. */
export const MAX_BRANCH_LENGTH = 72;

/** Longest template a workspace may store. */
export const MAX_TEMPLATE_LENGTH = 120;

/** What `{type}` is when no label maps to another type. */
export const DEFAULT_BRANCH_TYPE = "feat";

const PLACEHOLDERS = ["{type}", "{key}", "{KEY}", "{slug}", "{team}"] as const;

/**
 * Label name (lowercase) -> branch type, in priority order: when an issue has labels of several
 * types, the first group below that matches wins, whatever the order of the labels.
 */
const TYPE_PRIORITY: readonly { type: string; labels: readonly string[] }[] = [
  { type: "fix", labels: ["bug", "fix", "hotfix"] },
  { type: "docs", labels: ["docs", "documentation"] },
  { type: "chore", labels: ["chore", "maintenance"] },
  { type: "refactor", labels: ["refactor"] },
  { type: "test", labels: ["test", "tests"] },
  { type: "perf", labels: ["perf", "performance"] },
];

/** Letters that NFKD does not decompose into a base letter and a mark. */
const TRANSLITERATIONS: Record<string, string> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  đ: "d",
  ð: "d",
  ł: "l",
  þ: "th",
};

/** Lowercase ASCII `[a-z0-9-]` with no repeated, leading or trailing hyphen. */
export function slugify(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[ßæœøđðłþ]/g, (char) => TRANSLITERATIONS[char] ?? "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** The branch type for an issue's labels (see `TYPE_PRIORITY`), or an explicit override. */
export function resolveBranchType(
  labelNames: readonly string[] = [],
  typeOverride?: string,
): string {
  const override = typeOverride === undefined ? "" : slugify(typeOverride).slice(0, 20);
  if (override !== "") return override;
  const names = new Set(labelNames.map((name) => name.trim().toLowerCase()));
  for (const { type, labels } of TYPE_PRIORITY) {
    if (labels.some((label) => names.has(label))) return type;
  }
  return DEFAULT_BRANCH_TYPE;
}

export type TemplateCheck = { ok: true } | { ok: false; reason: string };

/**
 * A template is valid when it holds `{key}` or `{KEY}` (linking depends on the key), only known
 * placeholders, at most one `{slug}`, literal text git accepts, and leaves room for a slug.
 */
export function validateBranchTemplate(template: string): TemplateCheck {
  if (template.length === 0 || template.length > MAX_TEMPLATE_LENGTH) {
    return { ok: false, reason: `Template must be 1 to ${MAX_TEMPLATE_LENGTH} characters.` };
  }
  if (!template.includes("{key}") && !template.includes("{KEY}")) {
    return { ok: false, reason: "Template must include {key} or {KEY}." };
  }
  // A letter or digit touching the key ("{type}{key}", "{key}5") glues it to its neighbour, so
  // the branch name no longer holds a key the issue-reference parser can match.
  if (/[A-Za-z0-9}]\{(?:key|KEY)\}|\{(?:key|KEY)\}[A-Za-z0-9{]/.test(template)) {
    return {
      ok: false,
      reason: "{key} must be separated from its neighbours by '-', '/', '.' or '_'.",
    };
  }
  const unknown = (template.match(/\{[^{}]*\}/g) ?? []).find(
    (token) => !(PLACEHOLDERS as readonly string[]).includes(token),
  );
  if (unknown !== undefined) {
    return { ok: false, reason: `Unknown placeholder ${unknown}.` };
  }
  if (template.split("{slug}").length > 2) {
    return { ok: false, reason: "Template may include {slug} only once." };
  }
  const literal = template.replace(/\{[^{}]*\}/g, "");
  if (/[^A-Za-z0-9._/-]/.test(literal)) {
    return {
      ok: false,
      reason: "Template text may only use letters, digits, '.', '_', '/' and '-'.",
    };
  }
  // The longest values a key, type and team can take.
  const worst = render(template, {
    type: "refactor",
    key: "ABCDE-999999",
    team: "abcde",
    slug: "",
  });
  if (!isValidGitRefName(worst) || worst.length > MAX_BRANCH_LENGTH - 8) {
    return { ok: false, reason: "Template leaves no room for the slug or is not a valid branch." };
  }
  return { ok: true };
}

type Values = { type: string; key: string; team: string; slug: string };

/**
 * Fills the placeholders. A placeholder with an empty value is dropped together with the
 * separator before it (`feat/rmk-12-` + empty slug -> `feat/rmk-12`), or after it when it opens
 * the template.
 */
function render(template: string, values: Values): string {
  const byToken: Record<string, string> = {
    "{type}": values.type,
    "{key}": values.key.toLowerCase(),
    "{KEY}": values.key.toUpperCase(),
    "{slug}": values.slug,
    "{team}": values.team,
  };
  let out = template;
  for (const token of ["{slug}", "{team}", "{type}"]) {
    if (byToken[token] !== "") continue;
    out = out.replace(new RegExp(`[-_/.]?${escapeToken(token)}|${escapeToken(token)}[-_/.]?`), "");
  }
  return out.replace(/\{(?:type|key|KEY|slug|team)\}/g, (token) => byToken[token] ?? "");
}

function escapeToken(token: string): string {
  return token.replace(/[{}]/g, "\\$&");
}

/** Git-safe form of a rendered name: ASCII, no repeated or edge separators, no `..`, `@{`, `.lock`. */
function finalize(name: string): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9._/-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/-{2,}/g, "-")
    .replace(/\/{2,}/g, "/")
    .split("/")
    .map((part) =>
      part
        .replace(/^[-.]+|[-.]+$/g, "")
        .replace(/\.lock$/i, "")
        .replace(/^[-.]+|[-.]+$/g, ""),
    )
    .filter((part) => part !== "")
    .join("/");
  return cleaned;
}

/** `slug` cut to `budget` characters at a hyphen when it has one, else at the budget. */
function truncateSlug(slug: string, budget: number): string {
  if (budget <= 0) return "";
  if (slug.length <= budget) return slug;
  const cut = slug.slice(0, budget + 1);
  const boundary = cut.lastIndexOf("-");
  const word = boundary > 0 ? cut.slice(0, boundary) : slug.slice(0, budget);
  return word.replace(/-+$/g, "");
}

export type BranchNameInput = {
  /** The issue key, `RMK-12`. */
  key: string;
  title: string;
  /** Names of the issue's labels. */
  labelNames?: readonly string[];
  /** The team's key; `{team}` renders it lowercase. */
  teamKey?: string;
  /** The workspace's `branchNameTemplate`; an invalid or missing one falls back to the default. */
  template?: string;
  /** An explicit type (`--type chore`) that beats the labels. */
  typeOverride?: string;
};

/**
 * The branch name of an issue. Pure and deterministic: web, desktop, CLI and MCP all call this and
 * get the same string, which is a valid `git check-ref-format` ref of at most
 * `MAX_BRANCH_LENGTH` characters. Only `{slug}` is shortened.
 */
export function formatBranchName(input: BranchNameInput): string {
  const template =
    input.template !== undefined && validateBranchTemplate(input.template).ok
      ? input.template
      : DEFAULT_BRANCH_TEMPLATE;
  const values: Values = {
    type: resolveBranchType(input.labelNames, input.typeOverride),
    key: input.key.replace(/[^A-Za-z0-9-]+/g, "-"),
    team: slugify(input.teamKey ?? ""),
    slug: slugify(input.title),
  };
  // With an empty slug the template renders without it, so the length of that form is the budget base.
  const withoutSlug = finalize(render(template, { ...values, slug: "" }));
  // One character for the separator that precedes the slug.
  const budget = MAX_BRANCH_LENGTH - withoutSlug.length - 1;
  const slug = truncateSlug(values.slug, budget);
  const name = finalize(render(template, { ...values, slug }));
  return name.length > MAX_BRANCH_LENGTH
    ? name.slice(0, MAX_BRANCH_LENGTH).replace(/[-./]+$/g, "")
    : name;
}
