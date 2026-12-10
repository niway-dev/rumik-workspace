import type { Root, RootContent } from "mdast";
import type { Plugin } from "unified";

function visit(node: Root | RootContent): void {
  if (!("children" in node)) return;
  const children = node.children as RootContent[];
  const next: RootContent[] = [];
  const push = (child: RootContent) => {
    const previous = next[next.length - 1];
    if (previous?.type === "text" && child.type === "text") {
      next[next.length - 1] = { type: "text", value: previous.value + child.value };
    } else {
      next.push(child);
    }
  };
  for (const child of children) {
    visit(child);
    // A link without a position was made by the GFM autolink transform from text whose source had
    // an escape or a character reference (`https\://x.com`): the author wrote text, not a link.
    // The parser positions every link it reads from the source, bare addresses included.
    if (child.type === "link" && child.position === undefined) child.children.forEach(push);
    else push(child);
  }
  children.splice(0, children.length, ...next);
}

/**
 * Turns the links the GFM autolink transform makes out of escaped text back into text. The
 * serializer writes plain text such as `https://x.com` as `https\://x.com` so that a parser reads it
 * as text; the transform runs on the unescaped text and would link it again.
 */
export const remarkEscapedAutolink: Plugin<[], Root> = () => (tree) => visit(tree);
