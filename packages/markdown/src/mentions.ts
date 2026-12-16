/**
 * Member mentions, version 1: a person inside a Markdown document, with no schema node.
 *
 * A mention is an ordinary Markdown link, so it already round-trips through the shared parser and
 * serializer and survives export, mirror edits and reimport:
 *
 *   [@Ana](https://mention.rumik.invalid/v1/member/<memberId>)
 *
 * - **Identity is the member id in the URL**, never the name. Two people called Ana have two ids.
 *   A plain `@Ana` in text is not a mention and identifies nobody.
 * - **The host is reserved.** `.invalid` never resolves (RFC 6761), so even a client that follows
 *   the link goes nowhere. The URL is still an `https:` link, which is what the editor already
 *   accepts as a safe link (`isSafeHref`).
 * - **The version is in the path** (`v1`). A path this code does not understand under the same
 *   host is `unsupported`: shown as a neutral unavailable mention, never as a link to follow.
 * - **The stored label is neutral** (`@member`, `NEUTRAL_MENTION_LABEL`). A member's display name is
 *   never written into the document, so the JSON, the Markdown export, the desktop mirror and a
 *   reimport carry an id and nothing else about the person; a rename or a hidden member cannot leak
 *   through a saved body. A reader sees the name from their own directory (`resolveMention`) or a
 *   neutral unavailable label when the member is missing, removed or not visible to them; both
 *   failures look identical, so the document never tells a reader which one it was. A forged label
 *   cannot impersonate anyone for the same reason. Documents written before this rule may still
 *   carry a snapshot: `neutralizeMentionLabels` clears it (apply it when saving or exporting).
 * - **A mention grants nothing and notifies nobody.** It is text plus an id.
 *
 * Dependency free, like `links.ts`: Convex (V8) may import it.
 */

export const MENTION_HOST = "mention.rumik.invalid";
export const MENTION_VERSION = 1;
export const MENTION_HREF_PREFIX = `https://${MENTION_HOST}/v${MENTION_VERSION}/member/`;

/** Member ids are opaque; this is the alphabet a link may carry (Convex ids and UUIDs fit). */
export const MEMBER_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const MAX_MENTION_NAME_LENGTH = 80;
export const UNAVAILABLE_MENTION_NAME = "Unavailable member";
/** The only text a mention stores: `@member`. Never a person's name. */
export const NEUTRAL_MENTION_LABEL = "@member";

export type MentionHref =
  | { kind: "mention"; version: 1; memberId: string }
  /** Under the mention host, but not a v1 member id: shown neutrally, never followed. */
  | { kind: "unsupported" }
  | { kind: "none" };

/** The canonical URL of a mention. Throws on an id the format cannot carry. */
export function mentionHref(memberId: string): string {
  if (!MEMBER_ID.test(memberId)) throw new RangeError("A mention needs a simple member id");
  return `${MENTION_HREF_PREFIX}${memberId}`;
}

/** Reads a link target. Strict: a query, fragment, port, credentials or extra segment is not v1. */
export function classifyMentionHref(href: string): MentionHref {
  let url: URL;
  try {
    url = new URL(href.trim());
  } catch {
    return { kind: "none" };
  }
  if (url.hostname !== MENTION_HOST) return { kind: "none" };
  if (url.protocol !== "https:") return { kind: "none" };
  const plain = url.port === "" && url.username === "" && url.password === "";
  const segments = url.pathname.split("/");
  // "", "v1", "member", "<id>"
  if (
    plain &&
    url.search === "" &&
    url.hash === "" &&
    segments.length === 4 &&
    segments[1] === `v${MENTION_VERSION}` &&
    segments[2] === "member" &&
    MEMBER_ID.test(segments[3] ?? "")
  ) {
    return { kind: "mention", version: 1, memberId: segments[3]! };
  }
  return { kind: "unsupported" };
}

/** True for any link under the reserved host: such a link must never be followed. */
export function isMentionHref(href: string): boolean {
  return classifyMentionHref(href).kind !== "none";
}

/**
 * The persisted text of a mention: neutral and identical for everyone. Use this, never
 * {@link mentionLabel}, for anything that is saved, exported or mirrored.
 */
export function neutralMentionLabel(): string {
  return NEUTRAL_MENTION_LABEL;
}

/**
 * The ProseMirror JSON text node that stores a mention: neutral text plus the versioned link.
 * Throws on an id the format cannot carry.
 */
export function mentionTextNode(memberId: string): {
  type: "text";
  text: string;
  marks: { type: "link"; attrs: { href: string } }[];
} {
  return {
    type: "text",
    text: NEUTRAL_MENTION_LABEL,
    marks: [{ type: "link", attrs: { href: mentionHref(memberId) } }],
  };
}

/**
 * `@Name` as DISPLAY text (a picker row, a view decoration, a projected copy). It is never what a
 * document stores: see {@link neutralMentionLabel}. Control and format characters (bidi overrides, zero-width joiners) are
 * dropped, whitespace is collapsed and the length is capped, so a name cannot spoof its
 * neighbours or break the line the Markdown link lives on.
 */
export function mentionLabel(name: string): string {
  const clean = Array.from(
    name
      .normalize("NFC")
      .replace(/[\p{C}\p{Zl}\p{Zp}]/gu, " ")
      .replace(/\s+/g, " ")
      .trim(),
  )
    .slice(0, MAX_MENTION_NAME_LENGTH)
    .join("")
    .trim();
  return `@${clean === "" ? "member" : clean.replace(/^@+/u, "") || "member"}`;
}

// ── Reading a document ───────────────────────────────────────────────────────────────────────

type JsonNode = {
  type?: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
  content?: JsonNode[];
};

/**
 * The mention href of a text node, or `null`. Code spans are literal text, never mentions. Tolerant
 * of a malformed body (`content` is untyped where a body is saved): a child that is not an object,
 * or marks that are not a list of objects, are no mention.
 */
function mentionHrefOf(node: JsonNode): string | null {
  if (typeof node !== "object" || node === null) return null;
  if (node.type !== "text" || typeof node.text !== "string" || node.text === "") return null;
  const marks = Array.isArray(node.marks) ? node.marks : [];
  const typed = marks.filter(
    (mark): mark is NonNullable<typeof mark> => typeof mark === "object" && mark !== null,
  );
  if (typed.some((mark) => mark.type === "code")) return null;
  const href = typed.find((mark) => mark.type === "link")?.attrs?.href;
  return typeof href === "string" && isMentionHref(href) ? href : null;
}

export type ExtractedMention =
  | { kind: "member"; memberId: string; label: string; occurrences: number }
  | { kind: "unsupported"; label: string; occurrences: number };

/**
 * Every mention of a ProseMirror JSON document, in order, one entry per member. The label is the
 * first snapshot found. Tolerant: anything else is skipped.
 */
export function extractMentions(doc: unknown): ExtractedMention[] {
  const out: ExtractedMention[] = [];
  const index = new Map<string, number>();
  const walk = (node: unknown): void => {
    if (typeof node !== "object" || node === null) return;
    const json = node as JsonNode;
    const href = mentionHrefOf(json);
    if (href !== null) {
      const parsed = classifyMentionHref(href);
      const id = parsed.kind === "mention" ? parsed.memberId : "";
      const at = index.get(id);
      if (at !== undefined) out[at]!.occurrences += 1;
      else {
        index.set(id, out.length);
        out.push(
          parsed.kind === "mention"
            ? { kind: "member", memberId: id, label: json.text!, occurrences: 1 }
            : { kind: "unsupported", label: json.text!, occurrences: 1 },
        );
      }
    }
    if (Array.isArray(json.content)) for (const child of json.content) walk(child);
  };
  walk(doc);
  return out;
}

// ── What a reader sees ───────────────────────────────────────────────────────────────────────

/**
 * The part of the reader's own directory a mention may use: members the reader is allowed to see.
 * Return `undefined` for anyone else; the caller must not distinguish removed from hidden.
 */
export type MentionDirectory = (memberId: string) => { name: string } | undefined;

export type MentionResolution =
  | { status: "member"; memberId: string; name: string; label: string }
  | { status: "unavailable"; label: string };

/**
 * What a reader sees for a mention link. A member found in the reader's directory shows the
 * current name, whatever the stored label says. Everything else (never existed, removed, not
 * visible to this reader, unknown version, not a mention) is the same neutral result.
 */
export function resolveMention(
  href: string,
  directory: MentionDirectory,
  options: { unavailableName?: string } = {},
): MentionResolution {
  const parsed = classifyMentionHref(href);
  if (parsed.kind === "mention") {
    const member = directory(parsed.memberId);
    if (member !== undefined) {
      return {
        status: "member",
        memberId: parsed.memberId,
        name: member.name,
        label: mentionLabel(member.name),
      };
    }
  }
  return {
    status: "unavailable",
    label: mentionLabel(options.unavailableName ?? UNAVAILABLE_MENTION_NAME),
  };
}

export type RewriteMentionOptions = {
  unavailableName?: string;
  /**
   * `neutral` (default) replaces the text of a member the reader cannot see with the unavailable
   * label, so a copy shown to someone else never carries a stored snapshot. `keep` leaves the
   * stored text of those mentions as it is.
   */
  unavailable?: "neutral" | "keep";
};

/**
 * A DISPLAY copy of a ProseMirror JSON document whose mention texts follow the directory: renamed
 * members show their current name; the others get the unavailable label (or stay, with `keep`).
 * Marks and hrefs are untouched. **Never save, export or mirror the result**: it carries names the
 * reader is allowed to see, not the document's own text. To show names in a live editor without
 * touching the body, decorate it (`MemberMentionView` in web-ui) instead. Adjacent text nodes of
 * one mention (the writer bolded half of it) collapse to one node with the first node's marks.
 */
export function rewriteMentionLabels<T>(
  doc: T,
  directory: MentionDirectory,
  options: RewriteMentionOptions = {},
): T {
  return mapMentionTexts(doc, (href, original) => {
    const result = resolveMention(href, directory, options);
    return result.status === "unavailable" && options.unavailable === "keep"
      ? original
      : result.label;
  });
}

/**
 * A copy of a ProseMirror JSON document whose every mention text is the neutral `@member`, whatever
 * it said before: the clean-up for a body written by an older client, hand-typed Markdown or a
 * paste that carried a name. Apply it where a body is saved or exported. Marks, hrefs and
 * everything else are untouched; a document without a snapshot comes back equal. Adjacent text
 * nodes of one mention collapse into one node with the first node's marks.
 */
export function neutralizeMentionLabels<T>(doc: T): T {
  return mapMentionTexts(doc, neutralMentionLabel);
}

function mapMentionTexts<T>(doc: T, labelFor: (href: string, original: string) => string): T {
  const rewrite = (node: JsonNode): JsonNode => {
    if (typeof node !== "object" || node === null || !Array.isArray(node.content)) return node;
    const children: JsonNode[] = [];
    for (let i = 0; i < node.content.length; i += 1) {
      const child = node.content[i]!;
      const href = mentionHrefOf(child);
      if (href === null) {
        children.push(rewrite(child));
        continue;
      }
      let end = i;
      let original = child.text!;
      while (mentionHrefOf(node.content[end + 1] ?? {}) === href) {
        end += 1;
        original += node.content[end]!.text!;
      }
      children.push({ ...child, text: labelFor(href, original) });
      i = end;
    }
    return { ...node, content: children };
  };
  return rewrite(doc as JsonNode) as T;
}
