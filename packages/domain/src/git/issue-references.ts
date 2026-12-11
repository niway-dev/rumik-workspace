/** Where a reference was found. Also the cap's priority order: branch, then title, then body. */
export type ReferenceSource = "branch" | "title" | "body";

const SOURCES: readonly ReferenceSource[] = ["branch", "title", "body"];

/** A pull request links to at most this many issues. */
export const MAX_ISSUE_REFERENCES = 10;

/** GitHub's own limit on a pull request body; longer text is not scanned past it. */
const MAX_TEXT_LENGTH = 65_536;

export type IssueReference = {
  /** Canonical key: the workspace's current prefix and the number (`RMK-12`), even if `RMK` was a previous prefix. */
  key: string;
  number: number;
  /** `true` when merging the pull request should close the issue. */
  isClosing: boolean;
  /** Every place the key was found, in priority order. */
  sources: ReferenceSource[];
};

export type ExtractIssueReferencesInput = {
  /** `[issuePrefix, ...previousPrefixes]`. The first one is canonical. */
  prefixes: readonly string[];
  branch?: string;
  title?: string;
  body?: string;
  /** Origins of this deployment's own web app. Keys in their URLs count; keys in any other URL do not. */
  rumikOrigins?: readonly string[];
};

export type ExtractIssueReferencesResult = {
  references: IssueReference[];
  /** More than `MAX_ISSUE_REFERENCES` distinct issues were found and the lowest-priority ones were dropped. */
  truncated: boolean;
};

const SKIP = "skip";
const CLOSING = "closing";
const NON_CLOSING = "non-closing";
type DirectiveKind = typeof SKIP | typeof CLOSING | typeof NON_CLOSING;

const DIRECTIVE =
  /(?<![A-Za-z0-9])(skip|ignore|no-link|closes?|closed|fix(?:es|ed)?|resolves?|resolved|refs?|part\s+of|relates?\s+to|related\s+to|towards?|see)(?![A-Za-z0-9])/gi;

function directiveKind(word: string): DirectiveKind {
  const w = word.toLowerCase().replace(/\s+/g, " ");
  if (w === "skip" || w === "ignore" || w === "no-link") return SKIP;
  if (/^(close|fix|resolve)/.test(w)) return CLOSING;
  return NON_CLOSING;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Removes what must not be scanned: HTML comments and fenced code blocks (each replaced by a
 * space so the text around them never fuses into a key), and every URL outside this deployment.
 * A URL of this deployment is replaced by the first key in it, so `Fixes <issue url>` still works.
 * Inline code is kept.
 */
export function stripNonReferenceText(
  text: string,
  keyPattern: RegExp,
  rumikOrigins: readonly string[],
): string {
  const lines = text.slice(0, MAX_TEXT_LENGTH).split(/\r?\n/);
  const out: string[] = [];
  let fence: { char: string; length: number } | null = null;
  let inComment = false;

  for (const line of lines) {
    if (fence !== null) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1]![0] === fence.char && close[1]!.length >= fence.length) fence = null;
      continue;
    }
    if (!inComment) {
      const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
      // A backtick fence's info string cannot hold backticks; otherwise it is inline code.
      if (open && !(open[1]![0] === "`" && line.slice(open[0].length).includes("`"))) {
        fence = { char: open[1]![0]!, length: open[1]!.length };
        continue;
      }
    }
    let rest = line;
    let kept = "";
    while (rest !== "") {
      if (inComment) {
        const end = rest.indexOf("-->");
        if (end === -1) {
          rest = "";
        } else {
          rest = rest.slice(end + 3);
          inComment = false;
          kept += " ";
        }
      } else {
        const start = rest.indexOf("<!--");
        if (start === -1) {
          kept += rest;
          rest = "";
        } else {
          kept += rest.slice(0, start) + " ";
          rest = rest.slice(start + 4);
          inComment = true;
        }
      }
    }
    out.push(kept);
  }
  return out.join("\n").replace(/https?:\/\/[^\s<>)\]]+/gi, (url) => {
    if (!isOwnUrl(url, rumikOrigins)) return " ";
    const found = new RegExp(keyPattern.source, "i").exec(safeDecode(url));
    return found ? ` ${found[0]} ` : " ";
  });
}

function safeDecode(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

function isOwnUrl(url: string, rumikOrigins: readonly string[]): boolean {
  try {
    const origin = new URL(url).origin;
    return rumikOrigins.some((own) => {
      try {
        return new URL(own).origin === origin;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

/**
 * Matches an issue key anywhere in `text`: only the workspace's prefixes (longest first), a number
 * with no leading zero, and no ASCII letter or digit on either side.
 */
function keyPatternFor(prefixes: readonly string[]): RegExp {
  const alternatives = [...prefixes]
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp)
    .join("|");
  return new RegExp(`(?<![A-Za-z0-9])(${alternatives})-([1-9]\\d*)(?![A-Za-z0-9])`, "gi");
}

type Mention = { key: string; number: number; index: number };

function mentionsIn(text: string, pattern: RegExp, canonical: string): Mention[] {
  const found: Mention[] = [];
  for (const match of text.matchAll(pattern)) {
    const number = Number(match[2]);
    if (!Number.isSafeInteger(number)) continue;
    found.push({ key: `${canonical}-${number}`, number, index: match.index });
  }
  return found;
}

/** The keys of a list that follows a directive word: `Fixes RMK-1, [RMK-2] and RMK-3`. */
function readList(text: string, from: number, sticky: RegExp, canonical: string): string[] {
  const keys: string[] = [];
  const open = /[[(`*_]*/y;
  const close = /[\])`*_]*/y;
  const separator = /(?:\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*)/y;
  const lead = /[ \t]*:?[ \t]*/y;
  lead.lastIndex = from;
  lead.exec(text);
  let at = lead.lastIndex;
  for (;;) {
    open.lastIndex = at;
    open.exec(text);
    sticky.lastIndex = open.lastIndex;
    const match = sticky.exec(text);
    if (match === null) return keys;
    const number = Number(match[2]);
    if (Number.isSafeInteger(number)) keys.push(`${canonical}-${number}`);
    close.lastIndex = sticky.lastIndex;
    close.exec(text);
    separator.lastIndex = close.lastIndex;
    if (separator.exec(text) === null) return keys;
    at = separator.lastIndex;
  }
}

/**
 * The issues a pull request refers to, from its branch name, title and description. Commits are
 * never scanned. Rules, in order of precedence:
 *
 * 1. `skip` / `ignore` / `no-link` before a key removes it everywhere.
 * 2. An explicit `Fixes` / `Closes` / `Resolves` makes the link closing.
 * 3. An explicit `Refs` / `Part of` / `Relates to` / `Towards` / `See` makes it non-closing, even if
 *    the branch or title also names it (a stacked `feat/rmk-12-part-1` must not close RMK-12).
 * 4. With no keyword, a key in the branch or title closes; one only in the body does not.
 *
 * Keys are made canonical (a previous prefix becomes the current one) and merged before the cap of
 * `MAX_ISSUE_REFERENCES`, which keeps branch keys first, then title, then body.
 */
export function extractIssueReferences(
  input: ExtractIssueReferencesInput,
): ExtractIssueReferencesResult {
  const prefixes = input.prefixes.map((p) => p.trim().toUpperCase()).filter((p) => p !== "");
  const canonical = prefixes[0];
  if (canonical === undefined) return { references: [], truncated: false };

  const pattern = keyPatternFor(prefixes);
  const rumikOrigins = input.rumikOrigins ?? [];
  const texts: Record<ReferenceSource, string> = {
    branch: (input.branch ?? "").slice(0, 255),
    title: stripNonReferenceText(input.title ?? "", pattern, rumikOrigins),
    body: stripNonReferenceText(input.body ?? "", pattern, rumikOrigins),
  };

  const firstSeen = new Map<string, { number: number; rank: number; index: number }>();
  const found = new Map<string, Set<ReferenceSource>>();
  const skipped = new Set<string>();
  const closing = new Set<string>();
  const nonClosing = new Set<string>();

  SOURCES.forEach((source, rank) => {
    const text = texts[source];
    for (const mention of mentionsIn(text, pattern, canonical)) {
      const seen = firstSeen.get(mention.key);
      if (
        seen === undefined ||
        rank < seen.rank ||
        (rank === seen.rank && mention.index < seen.index)
      ) {
        firstSeen.set(mention.key, { number: mention.number, rank, index: mention.index });
      }
      (found.get(mention.key) ?? found.set(mention.key, new Set()).get(mention.key)!).add(source);
    }
    if (source === "branch") return;
    const sticky = new RegExp(pattern.source, "iy");
    for (const directive of text.matchAll(DIRECTIVE)) {
      const kind = directiveKind(directive[1]!);
      const target = kind === SKIP ? skipped : kind === CLOSING ? closing : nonClosing;
      for (const key of readList(text, directive.index + directive[0].length, sticky, canonical)) {
        target.add(key);
      }
    }
  });

  const kept = [...firstSeen.entries()]
    .filter(([key]) => !skipped.has(key))
    .sort(([, a], [, b]) => a.rank - b.rank || a.index - b.index || a.number - b.number);

  const references = kept.slice(0, MAX_ISSUE_REFERENCES).map(([key, info]): IssueReference => {
    const sources = SOURCES.filter((source) => found.get(key)?.has(source));
    const implicit = sources.includes("branch") || sources.includes("title");
    const isClosing = closing.has(key) ? true : nonClosing.has(key) ? false : implicit;
    return { key, number: info.number, isClosing, sources };
  });
  return { references, truncated: kept.length > MAX_ISSUE_REFERENCES };
}
