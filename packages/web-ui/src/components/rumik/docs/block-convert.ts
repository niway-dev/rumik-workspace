/**
 * "Turn into": what one top-level block becomes as another type. It never drops content: a list
 * keeps every item, code is split into its lines, and a quote, callout or list is unwrapped before
 * it goes into anything else, so containers are not nested. What Markdown could not read back is
 * reshaped without losing content (`writable`); a conversion with no such shape, or that could not
 * hold the content, is refused with a reason.
 *
 * The planning is pure; `convertBlock` (block-actions.ts) dispatches it.
 */
import { Fragment, type Node as ProseMirrorNode, type Schema } from "@tiptap/pm/model";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { canJoin } from "@tiptap/pm/transform";
import { blockStartPos } from "./block-move-port";

/** The types a block can be turned into: ids of the `/` command catalog, in menu order. */
export const BLOCK_TARGETS = [
  "text",
  "heading-1",
  "heading-2",
  "heading-3",
  "bulleted-list",
  "numbered-list",
  "todo-list",
  "quote",
  "callout",
  "code-block",
] as const;

export type BlockTarget = (typeof BLOCK_TARGETS)[number];

export type ConversionRefusal =
  | "unsupported"
  | "same-type"
  | "code-plain-text"
  | "heading-line-break"
  | "callout-content"
  | "list-needs-text";

/** The blocks that can be turned into something else. Everything not named here cannot. */
const SOURCES = new Set([
  "paragraph",
  "heading",
  "bulletList",
  "orderedList",
  "taskList",
  "blockquote",
  "callout",
  "codeBlock",
]);
const LISTS = new Set(["bulletList", "orderedList", "taskList"]);
/** Nodes that only group other blocks, so their text can be taken out without losing anything. */
const WRAPPERS = new Set([...LISTS, "listItem", "taskItem", "blockquote", "callout"]);

const LIST_TARGETS: Partial<Record<BlockTarget, { list: string; item: string }>> = {
  "bulleted-list": { list: "bulletList", item: "listItem" },
  "numbered-list": { list: "orderedList", item: "listItem" },
  "todo-list": { list: "taskList", item: "taskItem" },
};

/** A paragraph that only shows pictures reads as an image block, which has no other type. */
const isImageOnly = (node: ProseMirrorNode): boolean => {
  if (node.type.name !== "paragraph") return false;
  let images = 0;
  let other = 0;
  node.forEach((child) => {
    if (child.type.name === "image") images += 1;
    else if (child.text?.trim() !== "") other += 1;
  });
  return images > 0 && other === 0;
};

export const isConvertible = (node: ProseMirrorNode): boolean =>
  SOURCES.has(node.type.name) && !isImageOnly(node);

/** Which of the targets the block already is, when it is one of them. */
export function currentTarget(node: ProseMirrorNode): BlockTarget | null {
  switch (node.type.name) {
    case "paragraph":
      return "text";
    case "heading": {
      const level = node.attrs.level as number;
      return level <= 3 ? (`heading-${level}` as BlockTarget) : null;
    }
    case "bulletList":
      return "bulleted-list";
    case "orderedList":
      return "numbered-list";
    case "taskList":
      return "todo-list";
    case "blockquote":
      return "quote";
    case "callout":
      return "callout";
    case "codeBlock":
      return "code-block";
    default:
      return null;
  }
}

const children = (node: ProseMirrorNode): ProseMirrorNode[] => {
  const nodes: ProseMirrorNode[] = [];
  node.forEach((child) => nodes.push(child));
  return nodes;
};

const paragraphOf = (schema: Schema, content?: Fragment | string): ProseMirrorNode =>
  schema.nodes.paragraph!.create(
    null,
    typeof content === "string" ? (content === "" ? null : schema.text(content)) : content,
  );

const titleOf = (node: ProseMirrorNode): string | null =>
  node.type.name === "callout" ? (node.attrs.title as string | null) || null : null;

const isEmptyParagraph = (node: ProseMirrorNode): boolean =>
  node.type.name === "paragraph" && node.childCount === 0;

/** The non-blank lines of a code block, as paragraphs; one empty paragraph when it has none. */
function codeLines(node: ProseMirrorNode): ProseMirrorNode[] {
  const lines = node.textContent.split("\n").filter((line) => line.trim() !== "");
  return (lines.length === 0 ? [""] : lines).map((line) => paragraphOf(node.type.schema, line));
}

/** The items of a list, and of the lists inside them, as one run of blocks. */
const listBlocks = (list: ProseMirrorNode): ProseMirrorNode[] =>
  children(list).flatMap((item) =>
    children(item).flatMap((child) => (LISTS.has(child.type.name) ? listBlocks(child) : [child])),
  );

/** The blocks inside `node` once its own container is taken off. */
function unwrapped(node: ProseMirrorNode): ProseMirrorNode[] {
  const name = node.type.name;
  if (name === "codeBlock") return codeLines(node);
  if (LISTS.has(name)) return listBlocks(node);
  if (name === "blockquote") return children(node);
  if (name === "callout") {
    const title = titleOf(node);
    if (title === null) return children(node);
    // With the title as its first line, an empty body would be a stray empty block.
    const body = children(node).filter((child) => !isEmptyParagraph(child));
    return [paragraphOf(node.type.schema, title), ...body];
  }
  return [node];
}

/** The same blocks with the quotes among them taken off, for what goes into a quote. */
const unquoted = (nodes: readonly ProseMirrorNode[]): ProseMirrorNode[] =>
  nodes.flatMap((node) => (node.type.name === "blockquote" ? unquoted(children(node)) : [node]));

/** The same with every container inside taken off too, down to text blocks and other blocks. */
const flattened = (nodes: readonly ProseMirrorNode[]): ProseMirrorNode[] =>
  nodes.flatMap((node) =>
    WRAPPERS.has(node.type.name)
      ? flattened(node.type.name === "callout" ? unwrapped(node) : children(node))
      : [node],
  );

const isText = (node: ProseMirrorNode): boolean =>
  node.type.name === "paragraph" || node.type.name === "heading";

/** The text a code block can hold for `node`, or null when it holds more than text and formatting. */
function plainText(node: ProseMirrorNode): string | null {
  if (!node.isTextblock) return null;
  let text = "";
  let plain = true;
  node.forEach((child) => {
    // A link's address is not in its text: a code block would lose it.
    if (child.marks.some((mark) => mark.type.name === "link")) plain = false;
    else if (child.isText) text += child.text;
    else if (child.type.name === "hardBreak") text += "\n";
    else plain = false;
  });
  return plain ? text : null;
}

const hasHardBreak = (node: ProseMirrorNode): boolean =>
  children(node).some((child) => child.type.name === "hardBreak");

/*
 * What Markdown cannot read back, and so is never produced: a bulleted or numbered item that does
 * not start with text, an empty bulleted or numbered item right under its parent item's line (it
 * reads as a heading underline), and an empty paragraph beside other blocks in a container.
 */

/** `node` in a shape Markdown can read back, or null when there is none that keeps its content. */
function writable(node: ProseMirrorNode): ProseMirrorNode | null {
  const name = node.type.name;
  if (LISTS.has(name)) return writableList(node);
  if (name !== "blockquote" && name !== "callout") return node;
  const blocks = writableAll(children(node));
  if (blocks === null) return null;
  const filled = blocks.filter((block) => !isEmptyParagraph(block));
  return node.copy(Fragment.from(filled.length > 0 ? filled : blocks.slice(0, 1)));
}

function writableAll(nodes: readonly ProseMirrorNode[]): ProseMirrorNode[] | null {
  const blocks = nodes.map(writable);
  return blocks.every((block) => block !== null) ? blocks : null;
}

/**
 * A bulleted or numbered item with no text of its own gives its place to the items nested in it.
 * Anything else it holds moves into the item above; with no item above, there is no shape.
 */
function writableList(list: ProseMirrorNode): ProseMirrorNode | null {
  const queue = children(list);
  const items: { item: ProseMirrorNode; blocks: ProseMirrorNode[] }[] = [];
  for (let item = queue.shift(); item; item = queue.shift()) {
    const all = writableAll(children(item));
    if (all === null) return null;
    const blocks = all.filter((block, index) => index === 0 || !isEmptyParagraph(block));
    const [first, second, ...others] = blocks;
    const opensEmpty = item.type.name === "listItem" && second && isEmptyParagraph(first!);
    if (!opensEmpty || second.type.name === "paragraph") {
      items.push({ item, blocks: opensEmpty ? [second, ...others] : blocks });
    } else if (LISTS.has(second.type.name)) {
      const lifted = children(second).map((nested, index) =>
        item.type.create(
          null,
          index === second.childCount - 1
            ? nested.content.append(Fragment.from(others))
            : nested.content,
        ),
      );
      queue.unshift(...lifted);
    } else if (items.length > 0) {
      items[items.length - 1]!.blocks.push(second, ...others);
    } else {
      return null;
    }
  }
  return list.copy(
    Fragment.from(items.map(({ item, blocks }) => item.copy(Fragment.from(tidyItem(blocks))))),
  );
}

/** Two lists of a kind become one, and empty items leave the head of a list under the item's line. */
function tidyItem(blocks: readonly ProseMirrorNode[]): ProseMirrorNode[] {
  const merged: ProseMirrorNode[] = [];
  for (const block of blocks) {
    const previous = merged[merged.length - 1];
    if (previous && LISTS.has(block.type.name) && previous.type === block.type) {
      merged[merged.length - 1] = previous.copy(previous.content.append(block.content));
    } else {
      merged.push(block);
    }
  }
  const nested = merged[1];
  if (!nested || (nested.type.name !== "bulletList" && nested.type.name !== "orderedList")) {
    return merged;
  }
  const kept = children(nested);
  while (kept[0] && kept[0].childCount === 1 && isEmptyParagraph(kept[0].firstChild!)) kept.shift();
  merged.splice(1, 1, ...(kept.length > 0 ? [nested.copy(Fragment.from(kept))] : []));
  return merged;
}

export type ConversionPlan =
  | { ok: true; blocks: ProseMirrorNode[] }
  | { ok: false; reason: ConversionRefusal };

const refused = (reason: ConversionRefusal): ConversionPlan => ({ ok: false, reason });

/** What `node` becomes as `target`: the blocks that replace it. */
export function planConversion(node: ProseMirrorNode, target: BlockTarget): ConversionPlan {
  if (!isConvertible(node)) return refused("unsupported");
  if (currentTarget(node) === target) return refused("same-type");
  const planned = shape(node, target);
  if (!planned.ok || target === "code-block") return planned;
  const blocks = writableAll(planned.blocks);
  return blocks === null ? refused("list-needs-text") : { ok: true, blocks };
}

/** The conversion itself, before it is made writable. */
function shape(node: ProseMirrorNode, target: BlockTarget): ConversionPlan {
  const { schema } = node.type;
  const units = unwrapped(node);

  if (target === "text") {
    return {
      ok: true,
      blocks: node.type.name === "heading" ? [paragraphOf(schema, node.content)] : units,
    };
  }

  if (target.startsWith("heading-")) {
    const level = Number(target.slice(-1));
    const blocks = flattened(units).map((unit) =>
      isText(unit) ? schema.nodes.heading!.create({ level }, unit.content) : unit,
    );
    // Markdown writes a line break inside a heading only for levels 1 and 2.
    if (level > 2 && blocks.some((block) => block.type.name === "heading" && hasHardBreak(block))) {
      return refused("heading-line-break");
    }
    return { ok: true, blocks };
  }

  const listTarget = LIST_TARGETS[target];
  if (listTarget) {
    const list = schema.nodes[listTarget.list]!;
    const item = schema.nodes[listTarget.item]!;
    // A list keeps its items, and the lists nested in them keep their own type.
    if (LISTS.has(node.type.name)) {
      return {
        ok: true,
        blocks: [
          list.create(
            null,
            children(node).map((child) => item.create(null, child.content)),
          ),
        ],
      };
    }
    const items: ProseMirrorNode[][] = [];
    for (const unit of units) {
      if (isText(unit)) items.push([paragraphOf(schema, unit.content)]);
      else if (items.length > 0) items[items.length - 1]!.push(unit);
      else return refused("list-needs-text");
    }
    return {
      ok: true,
      blocks: [
        list.create(
          null,
          items.map((blocks) => item.create(null, blocks)),
        ),
      ],
    };
  }

  if (target === "code-block") {
    const lines: string[] = [];
    for (const unit of flattened(units)) {
      const text = plainText(unit);
      if (text === null) return refused("code-plain-text");
      lines.push(text);
    }
    const text = lines.join("\n").replace(/\n+$/u, "");
    return {
      ok: true,
      blocks: [schema.nodes.codeBlock!.create(null, text === "" ? null : schema.text(text))],
    };
  }

  let inner = isText(node) ? [paragraphOf(schema, node.content)] : units;
  if (target === "quote") inner = unquoted(inner);
  const container = schema.nodes[target === "quote" ? "blockquote" : "callout"]!;
  const content = Fragment.from(inner);
  if (!container.validContent(content)) return refused("callout-content");
  return {
    ok: true,
    blocks: [container.create(target === "callout" ? { kind: "note" } : null, content)],
  };
}

/** A line of text and where its content starts: a text block, or one line of a code block. */
type Line = { from: number; length: number; blank: boolean };

/** The lines of `node`, whose position is `pos`. */
function linesOf(node: ProseMirrorNode, pos: number): Line[] {
  if (node.isTextblock) {
    if (node.type.name !== "codeBlock") {
      return [{ from: pos + 1, length: node.content.size, blank: node.content.size === 0 }];
    }
    let from = pos + 1;
    return node.textContent.split("\n").map((text) => {
      const line = { from, length: text.length, blank: text.trim() === "" };
      from += text.length + 1;
      return line;
    });
  }
  const lines: Line[] = [];
  node.forEach((child, offset) => lines.push(...linesOf(child, pos + 1 + offset)));
  return lines;
}

/**
 * Where the caret is in the block, in terms that survive a conversion that drops empty lines: how
 * many filled lines come before its line, whether that line is empty, and the offset in it. Null
 * when the caret is elsewhere.
 */
function caretLine(node: ProseMirrorNode, pos: number, caret: number) {
  if (caret <= pos || caret >= pos + node.nodeSize) return null;
  let lines = linesOf(node, pos);
  // A code block's blank lines are not carried over.
  if (node.type.name === "codeBlock") lines = lines.filter((line) => !line.blank);
  const title = titleOf(node) === null ? 0 : 1;
  const found = lines.findIndex((line) => caret <= line.from + line.length);
  const index = found === -1 ? Math.max(lines.length - 1, 0) : found;
  const line = lines[index];
  return {
    before: lines.slice(0, index).filter((other) => !other.blank).length + title,
    blank: line?.blank ?? true,
    offset: line ? Math.min(Math.max(caret - line.from, 0), line.length) : 0,
  };
}

/** The line of the converted block that stands for the caret's line. */
function lineAt(lines: readonly Line[], caret: { before: number; blank: boolean }) {
  const filled = lines.filter((line) => !line.blank);
  if (!caret.blank) return filled[caret.before] ?? lines[lines.length - 1];
  const above = caret.before > 0 ? filled[caret.before - 1] : undefined;
  const next = lines[above ? lines.indexOf(above) + 1 : 0];
  // The empty line itself when it was kept, else the end of the line above it.
  return next?.blank ? next : (above ?? next);
}

export type ConversionResult =
  | { ok: true; index: number }
  | { ok: false; reason: ConversionRefusal };

/**
 * Writes the conversion of top-level block `index` into `tr`, keeps the caret at the same text (or
 * at the end of the block, when it was elsewhere) and joins the list it may now be next to. Returns
 * the index of the converted block.
 */
export function applyConversion(
  tr: Transaction,
  index: number,
  target: BlockTarget,
): ConversionResult {
  const node = tr.doc.child(index);
  const planned = planConversion(node, target);
  if (!planned.ok) return planned;
  const start = blockStartPos(tr.doc, index);
  const caret = caretLine(node, start, tr.selection.from);
  const { blocks } = planned;
  const only = blocks.length === 1 ? blocks[0]! : null;

  if (isText(node) && only && isText(only)) {
    // Only the type changes, so text typed meanwhile by someone else stays where it is.
    tr.setNodeMarkup(start, only.type, only.attrs);
  } else if (node.type.name === "paragraph" && only && WRAPPERS.has(only.type.name)) {
    // Wrapping keeps the paragraph itself, for the same reason.
    const wrapper = { type: only.type, attrs: only.attrs };
    const item = only.firstChild!;
    tr.wrap(
      tr.doc.resolve(start + 1).blockRange()!,
      LISTS.has(only.type.name) ? [wrapper, { type: item.type, attrs: item.attrs }] : [wrapper],
    );
  } else {
    tr.replaceWith(start, start + node.nodeSize, blocks);
  }

  const end = start + blocks.reduce((size, block) => size + block.nodeSize, 0);
  const lines: Line[] = [];
  for (let pos = start; pos < end; ) {
    const block = tr.doc.nodeAt(pos)!;
    lines.push(...linesOf(block, pos));
    pos += block.nodeSize;
  }
  const line = caret ? lineAt(lines, caret) : lines[lines.length - 1];
  if (line) {
    const offset = !caret ? line.length : line.blank ? 0 : caret.blank ? line.length : caret.offset;
    tr.setSelection(TextSelection.create(tr.doc, line.from + Math.min(offset, line.length)));
  }

  let converted = index;
  if (LIST_TARGETS[target] && only) {
    const sameList = (other: ProseMirrorNode | null | undefined) => other?.type === only.type;
    if (sameList(tr.doc.nodeAt(end)) && canJoin(tr.doc, end)) tr.join(end);
    if (sameList(tr.doc.resolve(start).nodeBefore) && canJoin(tr.doc, start)) {
      tr.join(start);
      converted -= 1;
    }
  }
  return { ok: true, index: converted };
}

/** Why the block cannot be turned into `target`, or null when it can. */
export function conversionRefusal(
  doc: ProseMirrorNode,
  index: number,
  target: BlockTarget,
): ConversionRefusal | null {
  const planned = planConversion(doc.child(index), target);
  return planned.ok ? null : planned.reason;
}
