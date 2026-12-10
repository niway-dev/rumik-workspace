import type { Blockquote, Paragraph, PhrasingContent, Root, RootContent } from "mdast";
import type { Plugin } from "unified";
import type { Callout } from "./mdast";

const MARKER = /^\[!([^\]\n]+)\]/;

function mapBlocks(node: Root | RootContent, visit: (node: Blockquote) => RootContent): void {
  if (!("children" in node)) return;
  const children = node.children as RootContent[];
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    mapBlocks(child, visit);
    if (child.type === "blockquote") children[i] = visit(child);
  }
}

/**
 * Splits the first paragraph of a callout at its first line break. Returns the header line (the
 * marker and the title, as text), the phrasing that follows the break, and the line of the first
 * node on the header line that is not text (a title is plain text).
 */
function splitFirstLine(paragraph: Paragraph): {
  header: string;
  rest: PhrasingContent[];
  markupLine?: number;
} {
  const rest: PhrasingContent[] = [];
  let header = "";
  const children = paragraph.children;
  for (let i = 0; i < children.length; i++) {
    const child = children[i]!;
    if (child.type === "break") {
      rest.push(...children.slice(i + 1));
      return { header, rest };
    }
    if (child.type !== "text") {
      const markupLine = child.position?.start.line ?? paragraph.position?.start.line ?? 1;
      return { header, rest, markupLine };
    }
    const newline = child.value.indexOf("\n");
    if (newline === -1) {
      header += child.value;
      continue;
    }
    header += child.value.slice(0, newline);
    const after = child.value.slice(newline + 1);
    if (after) rest.push({ type: "text", value: after });
    rest.push(...children.slice(i + 1));
    return { header, rest };
  }
  return { header, rest };
}

/**
 * Turns a blockquote whose first paragraph starts with `[!KIND]` into a `callout` node. The kind
 * is kept as written, and so is the line of any markup in the title; `from-markdown.ts` rejects
 * both, so the errors come in document order with every other unsupported construct.
 */
export const remarkCallout: Plugin<[], Root> = () => (tree, file) => {
  const source = String(file.value);
  mapBlocks(tree, (quote) => {
    const first = quote.children[0];
    if (first?.type !== "paragraph") return quote;
    // The marker is the file's own `[!`. Text that reads `[!NOTE]` (escaped as `\[!NOTE]`, or
    // inside bold or code) is a plain quote: the parser drops the escape, so only the source tells.
    const offset = first.position?.start.offset;
    if (offset === undefined || !source.startsWith("[!", offset)) return quote;
    // The marker is the first line of the paragraph's first text node: a marker that a link, an
    // image or a hard break cuts short is not one.
    const lead = first.children[0];
    if (lead?.type !== "text") return quote;
    const match = MARKER.exec(lead.value);
    if (!match) return quote;

    const split = splitFirstLine(first);
    const afterMarker = split.header.slice(match[0].length);
    const title = afterMarker.trim();

    const body: Blockquote["children"] = [];
    if (split.rest.length > 0) {
      body.push({ type: "paragraph", children: split.rest, position: first.position });
    }
    body.push(...quote.children.slice(1));

    return {
      type: "callout",
      kind: match[1]!,
      title: title === "" ? null : title,
      markupLine: split.markupLine,
      children: body as Callout["children"],
      position: quote.position,
    };
  });
};
