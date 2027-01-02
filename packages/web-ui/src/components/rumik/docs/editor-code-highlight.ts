/**
 * Syntax highlighting and line indentation for the `codeBlock` node.
 *
 *   extensions: [...createEditorExtensions({ codeBlockView: codeBlockNodeView }), CodeBlockHighlight]
 *
 * Highlighting is a ProseMirror decoration plugin: the document keeps the shared schema's plain
 * `codeBlock` text, and `lowlight` only paints inline `hljs-*` spans over it. `editor.getJSON()` and
 * the `.md` mirror are byte-for-byte what they are without this extension. Languages outside the
 * curated list (for example a stored `zig` or `ruby`) pass through unhighlighted and unchanged.
 *
 * `Tab` and `Shift+Tab` indent and outdent the touched lines with two spaces while the caret stays
 * in the block. The plugin is layered over Tiptap's stock code block, whose own Tab indentation is
 * off by default.
 */
import { Extension } from "@tiptap/react";
import {
  Plugin,
  PluginKey,
  TextSelection,
  type EditorState,
  type Transaction,
} from "@tiptap/pm/state";
import type { Node as ProseNode } from "@tiptap/pm/model";
import { ReplaceStep, type Step } from "@tiptap/pm/transform";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import bash from "highlight.js/lib/languages/bash";
import css from "highlight.js/lib/languages/css";
import diff from "highlight.js/lib/languages/diff";
import go from "highlight.js/lib/languages/go";
import graphql from "highlight.js/lib/languages/graphql";
import javascript from "highlight.js/lib/languages/javascript";
import json from "highlight.js/lib/languages/json";
import markdown from "highlight.js/lib/languages/markdown";
import python from "highlight.js/lib/languages/python";
import rust from "highlight.js/lib/languages/rust";
import sql from "highlight.js/lib/languages/sql";
import typescript from "highlight.js/lib/languages/typescript";
import xml from "highlight.js/lib/languages/xml";
import yaml from "highlight.js/lib/languages/yaml";
import { createLowlight, type LanguageFn } from "lowlight";

/**
 * The one language catalog: the labels and which lowlight grammar highlights each language. `sh`
 * shares `bash` so ordinary shell scripts highlight without needing a `$ ` transcript prompt.
 * `plain` is a fence with no language.
 */
export const CODE_LANGUAGE_CATALOG = [
  { id: "bash", label: "Bash", grammar: "bash" },
  { id: "sh", label: "Shell", grammar: "bash" },
  { id: "zsh", label: "Zsh", grammar: "bash" },
  { id: "ts", label: "TypeScript", grammar: "typescript" },
  { id: "tsx", label: "TSX", grammar: "typescript" },
  { id: "js", label: "JavaScript", grammar: "javascript" },
  { id: "jsx", label: "JSX", grammar: "javascript" },
  { id: "json", label: "JSON", grammar: "json" },
  { id: "sql", label: "SQL", grammar: "sql" },
  { id: "md", label: "Markdown", grammar: "markdown" },
  { id: "python", label: "Python", grammar: "python" },
  { id: "rust", label: "Rust", grammar: "rust" },
  { id: "go", label: "Go", grammar: "go" },
  { id: "css", label: "CSS", grammar: "css" },
  { id: "html", label: "HTML", grammar: "xml" },
  { id: "yaml", label: "YAML", grammar: "yaml" },
  { id: "diff", label: "Diff", grammar: "diff" },
  { id: "graphql", label: "GraphQL", grammar: "graphql" },
  { id: "plain", label: "Plain text", grammar: null },
] as const;

export type CodeLanguageId = (typeof CODE_LANGUAGE_CATALOG)[number]["id"];

export const HIGHLIGHT_LANGUAGES: readonly CodeLanguageId[] = CODE_LANGUAGE_CATALOG.map(
  (entry) => entry.id,
);

type GrammarName = NonNullable<(typeof CODE_LANGUAGE_CATALOG)[number]["grammar"]>;

/** Imported one by one: lowlight's `common` set would ship every grammar it lists. */
const GRAMMARS: Record<GrammarName, LanguageFn> = {
  bash,
  css,
  diff,
  go,
  graphql,
  javascript,
  json,
  markdown,
  python,
  rust,
  sql,
  typescript,
  xml,
  yaml,
};

const LANGUAGE_GRAMMARS: Record<string, LanguageFn> = {};
for (const entry of CODE_LANGUAGE_CATALOG) {
  if (entry.grammar !== null) LANGUAGE_GRAMMARS[entry.id] = GRAMMARS[entry.grammar];
}

const lowlight = createLowlight(LANGUAGE_GRAMMARS);

const HIGHLIGHTED = new Set<string>(Object.keys(LANGUAGE_GRAMMARS));

type HastNode = {
  type: string;
  value?: string;
  properties?: { className?: unknown };
  children?: HastNode[];
};

const classNamesOf = (value: unknown): string[] => {
  if (typeof value === "string") return value.split(/\s+/).filter(Boolean);
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === "string" && entry !== "");
};

/** Flattens a lowlight tree into non-overlapping decorations over the code block's text. */
function collectDecorations(
  node: HastNode,
  offset: number,
  inherited: readonly string[],
  spec: object,
  decorations: Decoration[],
): number {
  if (node.type === "text") {
    const text = node.value ?? "";
    const end = offset + text.length;
    if (end > offset && inherited.length > 0) {
      decorations.push(Decoration.inline(offset, end, { class: inherited.join(" ") }, spec));
    }
    return end;
  }
  const own = node.type === "element" ? classNamesOf(node.properties?.className) : [];
  const classes = own.length > 0 ? [...inherited, ...own] : inherited;
  let cursor = offset;
  for (const child of node.children ?? []) {
    cursor = collectDecorations(child, cursor, classes, spec, decorations);
  }
  return cursor;
}

export type CodeHighlightRun = { text: string; className: string };

function collectRuns(node: HastNode, inherited: readonly string[], runs: CodeHighlightRun[]): void {
  if (node.type === "text") {
    const text = node.value ?? "";
    if (text !== "") runs.push({ text, className: inherited.join(" ") });
    return;
  }
  const own = node.type === "element" ? classNamesOf(node.properties?.className) : [];
  const classes = own.length > 0 ? [...inherited, ...own] : inherited;
  for (const child of node.children ?? []) collectRuns(child, classes, runs);
}

export function codeHighlightRuns(
  language: string | null | undefined,
  text: string,
): CodeHighlightRun[] {
  if (text === "") return [];
  if (typeof language !== "string" || !HIGHLIGHTED.has(language)) {
    return [{ text, className: "" }];
  }
  const tree = lowlight.highlight(language, text) as unknown as HastNode;
  const runs: CodeHighlightRun[] = [];
  collectRuns(tree, [], runs);
  return runs;
}

const paintedBlocks = new WeakMap<object, ProseNode>();
const parsedBlocks = new WeakMap<ProseNode, HastNode>();

function highlightCodeBlock(node: ProseNode, pos: number, decorations: Decoration[]): void {
  const language = node.attrs.language;
  if (typeof language !== "string" || !HIGHLIGHTED.has(language)) return;
  const text = node.textContent;
  if (text === "") return;
  let tree = parsedBlocks.get(node);
  if (tree === undefined) {
    tree = lowlight.highlight(language, text) as unknown as HastNode;
    parsedBlocks.set(node, tree);
  }
  const spec = {};
  paintedBlocks.set(spec, node);
  collectDecorations(tree, pos + 1, [], spec, decorations);
}

function buildDecorations(doc: ProseNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return true;
    highlightCodeBlock(node, pos, decorations);
    return false;
  });
  return DecorationSet.create(doc, decorations);
}

function keepsBlockStructure(step: Step, doc: ProseNode): boolean {
  let movesPositions = false;
  step.getMap().forEach(() => {
    movesPositions = true;
  });
  if (!movesPositions) return true;
  if (!(step instanceof ReplaceStep)) return false;
  const from = doc.resolve(step.from);
  const { content, openStart, openEnd } = step.slice;
  return (
    from.parent.inlineContent &&
    from.sameParent(doc.resolve(step.to)) &&
    openStart === 0 &&
    openEnd === 0 &&
    content.content.every((node) => node.isInline)
  );
}

// Keep the full repaint for anything else, the mapped set is wrong there: docs/features/docs-bank.md
const canMapDecorations = (tr: Transaction): boolean =>
  !(tr.getMeta("rebased") > 0) &&
  tr.steps.every((step, index) => keepsBlockStructure(step, tr.docs[index] ?? tr.doc));

function untouchedCodeBlocks(tr: Transaction): Set<number> {
  const positions = new Set<number>();
  tr.before.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return true;
    const moved = tr.mapping.mapResult(pos, 1);
    if (!moved.deleted && tr.doc.nodeAt(moved.pos) === node) positions.add(moved.pos);
    return false;
  });
  return positions;
}

function updateDecorations(tr: Transaction, previous: DecorationSet): DecorationSet {
  if (!tr.docChanged) return previous.map(tr.mapping, tr.doc);
  if (!canMapDecorations(tr)) return buildDecorations(tr.doc);
  const faded = new Set<ProseNode>();
  const mapped = previous.map(tr.mapping, tr.doc, {
    onRemove: (spec) => {
      const block = paintedBlocks.get(spec);
      if (block !== undefined) faded.add(block);
    },
  });
  const untouched = untouchedCodeBlocks(tr);
  const stale: Decoration[] = [];
  const fresh: Decoration[] = [];
  let gapStart = 0;
  tr.doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return true;
    if (untouched.has(pos) && !faded.has(node)) {
      stale.push(...mapped.find(gapStart, pos));
      gapStart = pos + node.nodeSize;
    } else {
      highlightCodeBlock(node, pos, fresh);
    }
    return false;
  });
  stale.push(...mapped.find(gapStart, tr.doc.content.size));
  return mapped.remove(stale).add(tr.doc, fresh);
}

const highlightKey = new PluginKey<DecorationSet>("rumikCodeBlockHighlight");

const INDENT = "  ";

type Line = { start: number; end: number };

function linesOf(text: string): Line[] {
  const lines: Line[] = [];
  let start = 0;
  for (let index = 0; index <= text.length; index += 1) {
    if (index === text.length || text[index] === "\n") {
      lines.push({ start, end: index });
      start = index + 1;
    }
  }
  return lines;
}

function lineIndexAt(lines: readonly Line[], offset: number): number {
  const index = lines.findIndex((line) => offset >= line.start && offset <= line.end);
  return index === -1 ? lines.length - 1 : index;
}

function selectedLineRange(
  lines: readonly Line[],
  from: number,
  to: number,
): { first: number; last: number } {
  const first = lineIndexAt(lines, from);
  const last = to > from ? lineIndexAt(lines, to - 1) : first;
  return { first, last: Math.max(first, last) };
}

type CodeBlockRange = { start: number; end: number };

function codeBlockRange(state: EditorState): CodeBlockRange | null {
  const { $from, $to } = state.selection;
  if ($from.parent.type.name !== "codeBlock" || !$from.sameParent($to)) return null;
  return { start: $from.start(), end: $from.end() };
}

function applySelection(tr: Transaction, anchor: number, head: number): void {
  tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(anchor, 1), tr.mapping.map(head, 1)));
}

function indentCodeBlock(state: EditorState, dispatch: (tr: Transaction) => void): boolean {
  const range = codeBlockRange(state);
  if (range === null) return false;
  const { from, to, empty, anchor, head } = state.selection;
  const text = state.doc.textBetween(range.start, range.end, "\n", "\n");
  const lines = linesOf(text);
  const { first, last } = selectedLineRange(lines, from - range.start, to - range.start);
  const lastLine = lines[last];
  // Tab leaves the block from the end of a non-empty last line, so a new empty last line can indent.
  if (
    empty &&
    last === lines.length - 1 &&
    lastLine !== undefined &&
    lastLine.end > lastLine.start &&
    to - range.start === lastLine.end
  ) {
    return false;
  }
  const tr = state.tr;
  for (let index = last; index >= first; index -= 1) {
    const pos = range.start + (lines[index]?.start ?? 0);
    tr.insertText(INDENT, pos, pos);
  }
  applySelection(tr, anchor, head);
  dispatch(tr);
  return true;
}

function outdentCodeBlock(state: EditorState, dispatch: (tr: Transaction) => void): boolean {
  const range = codeBlockRange(state);
  if (range === null) return false;
  const { from, to, anchor, head } = state.selection;
  const text = state.doc.textBetween(range.start, range.end, "\n", "\n");
  const lines = linesOf(text);
  const { first, last } = selectedLineRange(lines, from - range.start, to - range.start);
  const tr = state.tr;
  for (let index = last; index >= first; index -= 1) {
    const line = lines[index];
    if (line === undefined) continue;
    const lineText = text.slice(line.start, line.end);
    const match = /^(?: {1,2}|\t)/.exec(lineText);
    if (match === null) continue;
    const pos = range.start + line.start;
    tr.delete(pos, pos + match[0].length);
  }
  if (!tr.docChanged) return false;
  applySelection(tr, anchor, head);
  dispatch(tr);
  return true;
}

export const CodeBlockHighlight = Extension.create({
  name: "codeBlockHighlight",

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: highlightKey,
        state: {
          init: (_config, state) => buildDecorations(state.doc),
          apply: (tr, set) => updateDecorations(tr, set),
        },
        props: {
          decorations: (state) => highlightKey.getState(state) ?? null,
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    return {
      Tab: () => {
        if (!this.editor.isEditable) return false;
        return indentCodeBlock(this.editor.state, (tr) => this.editor.view.dispatch(tr));
      },
      "Shift-Tab": () => {
        if (!this.editor.isEditable) return false;
        return outdentCodeBlock(this.editor.state, (tr) => this.editor.view.dispatch(tr));
      },
    };
  },
});
