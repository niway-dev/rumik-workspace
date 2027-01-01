import * as stylex from "@stylexjs/stylex";
import { memo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { MEMBER_SCHEME, TYPED_MENTION } from "@rumik/domain/people";
import type { CommentSuggestion } from "./comment-suggest";

const DOC_SCHEME = "rumik-doc:";
const TAG_SCHEME = "rumik-tag:";

const styles = stylex.create({
  root: { fontSize: typeScale.ui, lineHeight: 1.5, minWidth: 0, overflowWrap: "anywhere" },
  paragraph: { margin: "2px 0 0" },
  list: { margin: "2px 0 0", paddingInlineStart: "20px" },
  code: {
    backgroundColor: v5.chip,
    borderRadius: radii.chip,
    fontFamily: v5.fontMono,
    fontSize: typeScale.small,
    padding: "1px 4px",
    // A fenced block has no `<pre>` here; keep its line breaks.
    whiteSpace: "pre-wrap",
  },
  link: { color: v5.ink, textDecorationLine: "underline", textUnderlineOffset: "2px" },
  mention: {
    backgroundColor: v5.chip,
    borderRadius: radii.chip,
    color: v5.ink,
    padding: "0 4px",
  },
  doc: { fontStyle: "normal" },
  tag: { color: v5.ink2, fontFamily: v5.fontMono, fontSize: typeScale.small },
});

/** Only these elements render. Raw HTML never reaches this list: it is escaped to text first. */
const ALLOWED = ["p", "strong", "em", "code", "a", "ul", "ol", "li", "br"];

type Node = { type: string; value?: string; url?: string; children?: Node[] };

// `[[Title]]` and `#tag` in plain text. A `#` must follow a space or the start, then a letter.
const INLINE =
  /\[\[([^[\]\n]{1,200})\]\]|(^|[^\p{L}\p{N}_&/])#(\p{L}[\p{L}\p{N}_-]{0,49})(?![\p{L}\p{N}_-])/gu;

function splitText(value: string): Node[] | null {
  const out: Node[] = [];
  let last = 0;
  for (const match of value.matchAll(INLINE)) {
    const at = match.index ?? 0;
    const lead = match[2] ?? "";
    const from = at + lead.length;
    if (from > last || lead !== "") {
      out.push({ type: "text", value: value.slice(last, from) });
    }
    const wiki = match[1];
    const link: Node =
      wiki !== undefined
        ? {
            type: "link",
            url: `${DOC_SCHEME}${encodeURIComponent(wiki)}`,
            children: [{ type: "text", value: wiki }],
          }
        : {
            type: "link",
            url: `${TAG_SCHEME}${encodeURIComponent(match[3] ?? "")}`,
            children: [{ type: "text", value: `#${match[3] ?? ""}` }],
          };
    out.push(link);
    last = at + match[0].length;
  }
  if (out.length === 0) return null;
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

function splitUsernames(value: string, people: readonly CommentSuggestion[]): Node[] {
  const out: Node[] = [];
  let last = 0;
  for (const match of value.matchAll(TYPED_MENTION)) {
    const handle = (match[2] ?? "").toLowerCase();
    const person = people.find((candidate) => candidate.username === handle);
    if (person === undefined) continue;
    const from = (match.index ?? 0) + (match[1] ?? "").length;
    if (from > last) out.push({ type: "text", value: value.slice(last, from) });
    out.push({
      type: "link",
      url: `${MEMBER_SCHEME}${person.id}`,
      children: [{ type: "text", value: `@${person.label}` }],
    });
    last = (match.index ?? 0) + match[0].length;
  }
  if (last < value.length) out.push({ type: "text", value: value.slice(last) });
  return out;
}

/**
 * Turns `[[Title]]`, `#tag` and the `@username` of a known person into marker links, outside code
 * and existing links.
 */
function remarkInlineMentions({ people }: { people: readonly CommentSuggestion[] }) {
  const walk = (node: Node) => {
    if (node.children === undefined || node.type === "link" || node.type === "linkReference")
      return;
    const next: Node[] = [];
    for (const child of node.children) {
      if (child.type === "text" && child.value !== undefined) {
        for (const part of splitText(child.value) ?? [child]) {
          if (part.type === "text") next.push(...splitUsernames(part.value ?? "", people));
          else next.push(part);
        }
      } else {
        walk(child);
        next.push(child);
      }
    }
    node.children = next;
  };
  return (tree: Node) => walk(tree);
}

const SAFE_URL = /^(https?:|mailto:)/i;

/** Keeps web links and the three mention markers; anything else (javascript:, data:) becomes empty. */
function urlTransform(url: string): string {
  if (SAFE_URL.test(url)) return url;
  if (url.startsWith(MEMBER_SCHEME) || url.startsWith(DOC_SCHEME) || url.startsWith(TAG_SCHEME)) {
    return url;
  }
  return "";
}

export type CommentMarkdownProps = {
  body: string;
  /** Resolves a mentioned member id to the current name; a member not listed keeps the stored text. */
  people?: readonly CommentSuggestion[];
};

/**
 * A comment body as safe Markdown: bold, italic, inline code, links (opened with
 * `rel="noopener noreferrer"`) and lists. Raw HTML is shown as text, headings and images are not
 * rendered, and `@` / `[[` / `#` mentions render as chips.
 */
const NO_PEOPLE: readonly CommentSuggestion[] = [];

function CommentMarkdownBody({ body, people = NO_PEOPLE }: CommentMarkdownProps) {
  const components: Components = {
    p: ({ children }) => <p {...stylex.props(styles.paragraph)}>{children}</p>,
    ul: ({ children }) => <ul {...stylex.props(styles.list)}>{children}</ul>,
    ol: ({ children }) => <ol {...stylex.props(styles.list)}>{children}</ol>,
    code: ({ children }) => <code {...stylex.props(styles.code)}>{children}</code>,
    a: ({ href, children }) => {
      if (href === undefined || href === "") return <span>{children}</span>;
      if (href.startsWith(MEMBER_SCHEME)) {
        const id = href.slice(MEMBER_SCHEME.length);
        const current = people.find((person) => person.id === id);
        return (
          <span data-mention="person" {...stylex.props(styles.mention)}>
            {current === undefined ? children : `@${current.label}`}
          </span>
        );
      }
      if (href.startsWith(DOC_SCHEME)) {
        return (
          <span data-mention="document" {...stylex.props(styles.mention, styles.doc)}>
            {children}
          </span>
        );
      }
      if (href.startsWith(TAG_SCHEME)) {
        return (
          <span data-mention="tag" {...stylex.props(styles.tag)}>
            {children}
          </span>
        );
      }
      return (
        <a href={href} target="_blank" rel="noopener noreferrer" {...stylex.props(styles.link)}>
          {children}
        </a>
      );
    },
  };
  return (
    <div {...stylex.props(styles.root)}>
      <ReactMarkdown
        allowedElements={ALLOWED}
        unwrapDisallowed
        urlTransform={urlTransform}
        remarkPlugins={[[remarkInlineMentions, { people }]]}
        components={components}
      >
        {body}
      </ReactMarkdown>
    </div>
  );
}

/**
 * Memoized: a stable `body` and `people` array let a comment body skip `react-markdown` when an
 * unrelated parent render happens (callers memoize `people` for that).
 */
export const CommentMarkdown = memo(CommentMarkdownBody);
