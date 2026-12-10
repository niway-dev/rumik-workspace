import type { ListItem, Root, RootContent } from "mdast";
import type { Plugin } from "unified";

const MARKER = /^\[([ xX])\]$/;

function visit(node: Root | RootContent, source: string): void {
  if (!("children" in node)) return;
  for (const child of node.children as RootContent[]) {
    visit(child, source);
    if (child.type === "listItem") markEmptyTask(child, source);
  }
}

/**
 * GFM has no empty task item: `- [ ]` is a bullet whose text is `[ ]`. The serializer writes an
 * empty task item exactly that way, so an item whose paragraph is only the marker, as the source
 * wrote it (not as the escaped text `\[ ]`), is read as an empty task item.
 */
function markEmptyTask(item: ListItem, source: string): void {
  const [first] = item.children;
  if (first?.type !== "paragraph" || first.children.length !== 1) return;
  const [only] = first.children;
  const match = only?.type === "text" ? MARKER.exec(only.value) : null;
  const offset = first.position?.start.offset;
  if (
    !match ||
    offset === undefined ||
    !source.startsWith(only!.type === "text" ? only.value : "", offset)
  ) {
    return;
  }
  item.checked = match[1] !== " ";
  first.children = [];
}

/** Reads `- [ ]` and `- [x]` with no text as empty task items. */
export const remarkEmptyTask: Plugin<[], Root> = () => (tree, file) =>
  visit(tree, String(file.value));
