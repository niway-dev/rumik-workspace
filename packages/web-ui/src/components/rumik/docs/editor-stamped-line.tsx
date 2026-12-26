/**
 * The stamped line of a recording: `` `00:52` Tray controls wait. `` is a paragraph that opens with
 * the recorded time in inline code, followed by text. The saved body stays that plain Markdown;
 * this extension only paints the time as a small mono chip, so a line the member added during a
 * recording reads like the design's note. Any other inline code is left alone.
 */
import * as stylex from "@stylexjs/stylex";
import { Decoration, Extension } from "@tiptap/react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  chip: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "inline-flex",
    fontFamily: "var(--reading-code-family)",
    fontSize: typeScale.caption,
    height: "20px",
    lineHeight: 1,
    marginRight: "6px",
    paddingBlock: 0,
    paddingInline: "7px",
    verticalAlign: "1px",
  },
});

/** The attribute the chip carries; the shared stylesheet clears the generic code look under it. */
export const STAMP_ATTRIBUTE = "data-stamp";

/** The recorded clock the app writes: minutes (any count) and seconds. */
const CLOCK = /^\d{2,}:\d{2}$/;

type Child = {
  isText: boolean;
  text?: string | null;
  nodeSize: number;
  marks: readonly { type: { name: string } }[];
};
type Block = {
  isTextblock: boolean;
  type: { name: string };
  forEach(callback: (child: Child, offset: number) => void): void;
};
type Doc = {
  content: { size: number };
  descendants(callback: (node: Block, pos: number) => boolean | void): void;
  nodesBetween(
    from: number,
    to: number,
    callback: (node: Block, pos: number) => boolean | void,
  ): void;
};

const isCode = (child: Child): boolean => child.marks.some((mark) => mark.type.name === "code");

/** The `[from, to)` of the time chip of a text block, or `null` when it is not a stamped line. */
export function stampRange(block: Block, blockPos: number): { from: number; to: number } | null {
  if (!block.isTextblock || block.type.name !== "paragraph") return null;
  const children: Array<{ child: Child; offset: number }> = [];
  block.forEach((child, offset) => children.push({ child, offset }));
  const [first, second] = children;
  if (first === undefined || second === undefined) return null;
  if (first.offset !== 0 || !first.child.isText || !isCode(first.child)) return null;
  if (!CLOCK.test(first.child.text ?? "")) return null;
  if (!second.child.isText || isCode(second.child)) return null;
  const from = blockPos + 1;
  return { from, to: from + first.child.nodeSize };
}

function decorationFor(range: { from: number; to: number }) {
  const { className } = stylex.props(styles.chip);
  return Decoration.Inline(
    range.from,
    range.to,
    { class: className ?? "", [STAMP_ATTRIBUTE]: "" },
    { inclusiveStart: false, inclusiveEnd: false },
  );
}

/** Every stamp of a document, in order. */
export function findStampRanges(doc: unknown): Array<{ from: number; to: number }> {
  const found: Array<{ from: number; to: number }> = [];
  (doc as Doc).descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const range = stampRange(node, pos);
    if (range !== null) found.push(range);
    return false;
  });
  return found;
}

export const StampedLine = Extension.create({
  name: "stampedLine",

  addDecorations() {
    return {
      update: "changedRanges",
      create: ({ state }) => findStampRanges(state.doc).map(decorationFor),
      createInRange: ({ state, from, to }) => {
        const docSize = state.doc.content.size;
        const out: ReturnType<typeof decorationFor>[] = [];
        (state.doc as unknown as Doc).nodesBetween(from, to, (node, pos) => {
          if (!node.isTextblock) return true;
          const range = stampRange(node, pos);
          // The manager gives each block range to one owner: keep what starts inside it.
          if (range !== null && range.from >= from && (range.from < to || to >= docSize)) {
            out.push(decorationFor(range));
          }
          return false;
        });
        return out;
      },
    };
  },
});
