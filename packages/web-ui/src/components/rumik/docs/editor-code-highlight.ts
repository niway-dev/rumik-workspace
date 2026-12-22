/**
 * Syntax highlighting and line indentation for the `codeBlock` node.
 *
 *   extensions: [...editorExtensions, CodeBlockSnippet, CodeBlockHighlight]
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
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { common, createLowlight, type LanguageFn } from "lowlight";

/** The languages offered by the code block selector; terminal shells come first. */
export const HIGHLIGHT_LANGUAGES = [
  "bash",
  "sh",
  "ts",
  "tsx",
  "js",
  "jsx",
  "json",
  "sql",
  "md",
  "python",
  "rust",
  "go",
  "css",
  "html",
  "yaml",
  "diff",
  "graphql",
  "plain",
] as const;

type HighlightLanguage = Exclude<(typeof HIGHLIGHT_LANGUAGES)[number], "plain">;

const grammar = (name: string): LanguageFn => {
  const value = common[name];
  if (value === undefined) throw new Error(`lowlight grammar is missing: ${name}`);
  return value;
};

const LANGUAGE_GRAMMARS = {
  bash: grammar("bash"),
  sh: grammar("shell"),
  ts: grammar("typescript"),
  tsx: grammar("typescript"),
  js: grammar("javascript"),
  jsx: grammar("javascript"),
  json: grammar("json"),
  sql: grammar("sql"),
  md: grammar("markdown"),
  python: grammar("python"),
  rust: grammar("rust"),
  go: grammar("go"),
  css: grammar("css"),
  html: grammar("xml"),
  yaml: grammar("yaml"),
  diff: grammar("diff"),
  graphql: grammar("graphql"),
} satisfies Record<HighlightLanguage, LanguageFn>;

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
  decorations: Decoration[],
): number {
  if (node.type === "text") {
    const text = node.value ?? "";
    const end = offset + text.length;
    if (end > offset && inherited.length > 0) {
      decorations.push(Decoration.inline(offset, end, { class: inherited.join(" ") }));
    }
    return end;
  }
  const own = node.type === "element" ? classNamesOf(node.properties?.className) : [];
  const classes = own.length > 0 ? [...inherited, ...own] : inherited;
  let cursor = offset;
  for (const child of node.children ?? []) {
    cursor = collectDecorations(child, cursor, classes, decorations);
  }
  return cursor;
}

function buildDecorations(doc: ProseNode): DecorationSet {
  const decorations: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock") return true;
    const language = node.attrs.language;
    if (typeof language !== "string" || !HIGHLIGHTED.has(language)) return false;
    const text = node.textContent;
    if (text === "") return false;
    const tree = lowlight.highlight(language, text) as unknown as HastNode;
    collectDecorations(tree, pos + 1, [], decorations);
    return false;
  });
  return DecorationSet.create(doc, decorations);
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

function applySelection(tr: Transaction, from: number, to: number): void {
  tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(from, 1), tr.mapping.map(to, 1)));
}

function indentCodeBlock(state: EditorState, dispatch: (tr: Transaction) => void): boolean {
  const range = codeBlockRange(state);
  if (range === null) return false;
  const { from, to } = state.selection;
  const text = state.doc.textBetween(range.start, range.end, "\n", "\n");
  const lines = linesOf(text);
  const { first, last } = selectedLineRange(lines, from - range.start, to - range.start);
  const tr = state.tr;
  for (let index = last; index >= first; index -= 1) {
    const pos = range.start + (lines[index]?.start ?? 0);
    tr.insertText(INDENT, pos, pos);
  }
  applySelection(tr, from, to);
  dispatch(tr);
  return true;
}

function outdentCodeBlock(state: EditorState, dispatch: (tr: Transaction) => void): boolean {
  const range = codeBlockRange(state);
  if (range === null) return false;
  const { from, to } = state.selection;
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
  if (!tr.docChanged) return true;
  applySelection(tr, from, to);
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
          apply: (tr, set) =>
            tr.docChanged ? buildDecorations(tr.doc) : set.map(tr.mapping, tr.doc),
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
