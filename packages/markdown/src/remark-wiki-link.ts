import type { Root, RootContent } from "mdast";
import type { Plugin } from "unified";

import { isGhostTitle, WIKI_KEY } from "./links";

/** `[[KEY]]`, `[[KEY|label]]`, and `[[Ghost Title]]` (a title is checked by `isGhostTitle`). */
const WIKI_LINK = /\[\[([^[\]|\n]+)(?:\|((?:[^[\]]|\[(?!\[))+))?\]\]/g;
const SKIPPED = new Set(["link", "inlineCode", "code"]);

function split(value: string): RootContent[] | null {
  const parts: RootContent[] = [];
  let last = 0;
  for (const match of value.matchAll(WIKI_LINK)) {
    const target = match[1]!;
    const kind = WIKI_KEY.test(target) ? "key" : isGhostTitle(target) ? "ghost" : null;
    if (kind === null) continue; // not a link: it stays text
    if (match.index > last) parts.push({ type: "text", value: value.slice(last, match.index) });
    parts.push({ type: "wikiLink", key: target, label: match[2] ?? null, kind });
    last = match.index + match[0].length;
  }
  if (parts.length === 0) return null;
  if (last < value.length) parts.push({ type: "text", value: value.slice(last) });
  return parts;
}

function visit(node: Root | RootContent): void {
  if (!("children" in node) || SKIPPED.has(node.type)) return;
  const children = node.children as RootContent[];
  const next: RootContent[] = [];
  for (const child of children) {
    if (child.type === "text") {
      next.push(...(split(child.value) ?? [child]));
    } else {
      visit(child);
      next.push(child);
    }
  }
  children.splice(0, children.length, ...next);
}

/** Replaces `[[KEY]]`, `[[KEY|label]]` and `[[Ghost Title]]` in text with `wikiLink` nodes. */
export const remarkWikiLink: Plugin<[], Root> = () => (tree) => visit(tree);
