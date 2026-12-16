/**
 * The Tiptap side of the Docs editor interactions (Layer 2): Markdown typing rules and the trigger
 * controller that drives the `/`, `@`, `#` and `[[` menus. It adds no node, mark or attribute: it
 * works on the schema `editorExtensions` already defines and needs no ProseMirror plugin of its own.
 *
 *   const extensions = [...editorExtensions, DocsInteractions.configure({ ... })];
 *   const editor = useEditor({ extensions, ... });
 *   const controller = getSuggestionController(editor);
 *
 * The React side (`useEditorSuggestions`, `EditorSuggestionPopup`) lives in `editor-suggestions.tsx`.
 */
import { Extension, InputRule, type Editor } from "@tiptap/react";
import type { DocRange } from "./editor-commands";
import {
  defaultTriggers,
  detectTrigger,
  ATOM_CHAR,
  isSafeHref,
  isSafeImageSrc,
  type DefaultTriggerOptions,
  type TriggerDefinition,
} from "./editor-triggers";

/** An open menu: which trigger, what was typed after it and the document range it occupies. */
export type SuggestionSession = {
  trigger: TriggerDefinition;
  /** What follows the trigger character(s) up to the caret. */
  query: string;
  /** The trigger text itself (`/head`). Commit replaces exactly this and nothing else. */
  range: DocRange;
  /** Changes whenever the trigger, its position or its query changes. Tag async results with it. */
  revision: number;
};

/** The keys a menu takes while it is open and has something to choose. */
export type SuggestionKey = "ArrowDown" | "ArrowUp" | "Enter" | "Escape";

/** Registered by the menu UI. Returns true when it used the key, so the editor ignores it. */
export type SuggestionKeyHandler = (key: SuggestionKey) => boolean;

type Listener = () => void;

/** Text of the block before the caret. Inline atoms become `ATOM_CHAR`, a soft break a newline. */
function textBeforeCaret(editor: Editor): string | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  const parent = $from.parent;
  if (!parent.isTextblock || parent.type.spec.code) return null;
  let text = "";
  parent.forEach((child, offset) => {
    if (offset >= $from.parentOffset) return;
    if (child.isText) {
      const end = $from.parentOffset - offset;
      text += child.text!.slice(0, Math.min(end, child.text!.length));
    } else {
      text += child.type.name === "hardBreak" ? "\n" : ATOM_CHAR;
    }
  });
  return text;
}

/**
 * Watches one editor and reports the trigger the caret is in, or none. Framework-free; the React
 * hook subscribes to it. The rules it applies:
 *
 * - Nothing opens in a read-only editor, with a range selection, in a code block, inside an inline
 *   code or link mark, or while an IME composition is active (it reopens when the composition ends).
 * - Escape closes the menu and keeps the typed text. It stays closed for that trigger until the
 *   trigger text is gone or the caret leaves it.
 * - Losing focus closes it; regaining focus with the caret still inside a trigger reopens it.
 */
export class SuggestionController {
  private session: SuggestionSession | null = null;
  private revision = 0;
  private composing = false;
  /** Set by `blur`, cleared by `focus`: while true no transaction may reopen the menu. */
  private blurred = false;
  private dismissedKey: string | null = null;
  private forcedOpen: { triggerId: string; from: number } | null = null;
  private keyHandler: SuggestionKeyHandler | null = null;
  private readonly listeners = new Set<Listener>();
  private readonly cleanup: Array<() => void> = [];

  constructor(
    private readonly editor: Editor,
    private triggers: readonly TriggerDefinition[],
  ) {
    const recompute = () => this.recompute();
    const close = () => {
      this.blurred = true;
      this.setSession(null);
    };
    const refocus = () => {
      this.blurred = false;
      this.recompute();
    };
    editor.on("transaction", recompute);
    // `setEditable` reports itself as an update, not as a transaction.
    editor.on("update", recompute);
    editor.on("focus", refocus);
    editor.on("blur", close);
    this.cleanup.push(
      () => editor.off("transaction", recompute),
      () => editor.off("update", recompute),
      () => editor.off("focus", refocus),
      () => editor.off("blur", close),
    );
    const dom = editor.view.dom;
    const start = () => {
      this.composing = true;
      this.setSession(null);
    };
    const end = () => {
      this.composing = false;
      // The composed text lands after this event; look at the document once it has.
      queueMicrotask(() => this.recompute());
    };
    dom.addEventListener("compositionstart", start);
    dom.addEventListener("compositionend", end);
    this.cleanup.push(
      () => dom.removeEventListener("compositionstart", start),
      () => dom.removeEventListener("compositionend", end),
    );
  }

  /** The open menu, or null. */
  getSession(): SuggestionSession | null {
    return this.session;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** The ids of the triggers this editor opens menus for. */
  getTriggerIds(): string[] {
    return this.triggers.map((trigger) => trigger.id);
  }

  /** Replaces the trigger set (a host enabling People once the identity format is approved). */
  setTriggers(triggers: readonly TriggerDefinition[]): void {
    this.triggers = triggers;
    this.recompute();
  }

  /** The menu UI registers here to take Arrow, Enter and Escape. Returns an unregister function. */
  setKeyHandler(handler: SuggestionKeyHandler | null): () => void {
    this.keyHandler = handler;
    return () => {
      if (this.keyHandler === handler) this.keyHandler = null;
    };
  }

  /** Called by the editor's key bindings. True when an open menu used the key. */
  handleKey(key: SuggestionKey): boolean {
    if (!this.session || !this.keyHandler) return false;
    return this.keyHandler(key);
  }

  /** Closes the menu and keeps the typed text. It does not reopen for the same trigger. */
  dismiss(): void {
    this.forcedOpen = null;
    if (!this.session) return;
    this.dismissedKey = this.keyOf(this.session);
    this.setSession(null);
  }

  /**
   * Explicitly opens a trigger at `from` (e.g. `/tag` inserting `#`), bypassing `minQuery` for
   * that exact trigger instance until the caret moves away or the menu closes.
   */
  openTriggerAt(triggerId: string, from: number): void {
    this.forcedOpen = { triggerId, from };
    this.dismissedKey = null;
    this.recompute();
  }

  /** Forgets everything: the document was replaced (a switch, a conflict, a publish). */
  reset(): void {
    this.forcedOpen = null;
    this.dismissedKey = null;
    this.setSession(null);
  }

  destroy(): void {
    for (const fn of this.cleanup.splice(0)) fn();
    this.listeners.clear();
    this.session = null;
    this.keyHandler = null;
  }

  private keyOf(session: Pick<SuggestionSession, "trigger" | "range">): string {
    return `${session.trigger.id}:${session.range.from}`;
  }

  private recompute(): void {
    const { editor } = this;
    // A blurred editor never shows the menu: a transaction that is no focus change (a remote step)
    // must not reopen what `blur` closed, because the keys that drive the menu would not reach it.
    if (!editor.isEditable || this.blurred || this.composing || editor.view.composing) {
      this.setSession(null);
      return;
    }
    const textBefore = textBeforeCaret(editor);
    const to = editor.state.selection.from;
    const activeTriggers =
      this.forcedOpen === null
        ? this.triggers
        : this.triggers.map((trigger) =>
            trigger.id === this.forcedOpen?.triggerId && (trigger.minQuery ?? 0) > 0
              ? { ...trigger, minQuery: 0 }
              : trigger,
          );
    let match = textBefore === null ? null : detectTrigger(textBefore, activeTriggers);
    if (
      match !== null &&
      this.forcedOpen !== null &&
      match.definition.id === this.forcedOpen.triggerId
    ) {
      const from = to - match.length;
      if (from !== this.forcedOpen.from) {
        this.forcedOpen = null;
        match = textBefore === null ? null : detectTrigger(textBefore, this.triggers);
      } else {
        const original = this.triggers.find((trigger) => trigger.id === match!.definition.id);
        if (original !== undefined) match = { ...match, definition: original };
      }
    } else if (this.forcedOpen !== null) {
      this.forcedOpen = null;
    }
    if (!match) {
      this.dismissedKey = null;
      this.setSession(null);
      return;
    }
    const from = to - match.length;
    const { doc, schema } = editor.state;
    const literal = [schema.marks.code, schema.marks.link].some(
      (mark) => mark !== undefined && doc.rangeHasMark(from, to, mark),
    );
    if (literal) {
      this.setSession(null);
      return;
    }
    const next = { trigger: match.definition, query: match.query, range: { from, to } };
    if (this.dismissedKey === this.keyOf(next)) {
      this.setSession(null);
      return;
    }
    this.setSession(next);
  }

  private setSession(next: Omit<SuggestionSession, "revision"> | null): void {
    const previous = this.session;
    if (next === null) {
      if (previous === null) return;
      this.session = null;
    } else if (
      previous &&
      previous.trigger === next.trigger &&
      previous.query === next.query &&
      previous.range.from === next.range.from &&
      previous.range.to === next.range.to
    ) {
      return;
    } else {
      this.session = { ...next, revision: ++this.revision };
    }
    for (const listener of Array.from(this.listeners)) listener();
  }
}

export type DocsInteractionsOptions = DefaultTriggerOptions & {
  /** The menus to open. Default: `/`, `@`, `#` and `[[`. Pass `[]` to turn all menus off. */
  triggers?: TriggerDefinition[];
  /** Typed Markdown (links, checkbox after a bullet, divider and code fence on Enter). Default true. */
  markdownShortcuts?: boolean;
};

type Storage = { controller: SuggestionController | null; triggers: TriggerDefinition[] };

/**
 * The controller of an editor built with `DocsInteractions`, created on first use (Tiptap's own
 * `create` event is deferred, and a menu hook must not wait for it). Null for an editor without
 * the extension or one that was destroyed.
 */
export function getSuggestionController(
  editor: Editor | null | undefined,
): SuggestionController | null {
  if (!editor || editor.isDestroyed) return null;
  const storage = (editor.storage as { docsInteractions?: Storage }).docsInteractions;
  if (!storage) return null;
  storage.controller ??= new SuggestionController(editor, storage.triggers);
  return storage.controller;
}

/** A thematic break the way Markdown writes it: three or more of the same mark, alone in its line. */
const DIVIDER_LINE = /^(?:-{3,}|\*{3,}|_{3,})\s*$/;
const FENCE_LINE = /^(?:`{3}|~{3})([A-Za-z0-9_+#.-]{0,32})$/;
/** `[text](url)` closed by its last parenthesis; not escaped (`\[`) and not an image (`![`). */
const LINK_RULE = /(?<![\\!])\[([^[\]\n]+)\]\(([^\s()]+)\)$/;
/** `![alt](url "title")` closed by its last parenthesis; the stock image rule uses the same shape. */
const IMAGE_RULE = /!\[[^\]\n]*\]\((\S+)(?:\s+["'][^"'\n]*["'])?\)$/;
const TASK_BOX_RULE = /^\[( |x|X)?\]\s$/;

/** The text of a lone paragraph with the caret at its end, or null. */
function caretAtEndOfParagraph(
  editor: Editor,
): { text: string; start: number; end: number } | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if ($from.parent.type.name !== "paragraph" || $from.parentOffset !== $from.parent.content.size)
    return null;
  return { text: $from.parent.textContent, start: $from.start(), end: $from.end() };
}

export const DocsInteractions = Extension.create<DocsInteractionsOptions, Storage>({
  name: "docsInteractions",
  // Above the default node extensions, so these bindings and rules are tried first.
  priority: 1000,

  addOptions() {
    return { markdownShortcuts: true };
  },

  addStorage() {
    return { controller: null, triggers: this.options.triggers ?? defaultTriggers(this.options) };
  },

  onDestroy() {
    this.storage.controller?.destroy();
    this.storage.controller = null;
  },

  addInputRules() {
    if (this.options.markdownShortcuts === false) return [];
    return [
      // `[text](url)` becomes a link on the closing parenthesis, for a safe URL only.
      new InputRule({
        find: LINK_RULE,
        handler: ({ state, range, match }) => {
          const label = match[1];
          const href = match[2];
          const link = state.schema.marks.link;
          if (!label || !href || !link || !isSafeHref(href)) return null;
          state.tr.replaceWith(
            range.from,
            range.to,
            state.schema.text(label, [link.create({ href })]),
          );
          return undefined;
        },
      }),
      // The stock image rule accepts any URL. This one runs first: a safe `http(s)` address falls
      // through to it, anything else (`javascript:`, `data:`) is kept as the text that was typed.
      new InputRule({
        find: IMAGE_RULE,
        undoable: false,
        handler: ({ state, range, match }) => {
          if (isSafeImageSrc(match[1] ?? "")) return null;
          state.tr.insertText(match[0], range.from, range.to);
          return undefined;
        },
      }),
      // `[ ] ` or `[x] ` at the start of an empty bullet item turns the list into a to-do list,
      // so `- [ ] ` works whether it is typed in one go or after the bullet rule has fired.
      new InputRule({
        find: TASK_BOX_RULE,
        handler: ({ state, range, match, chain }) => {
          const { $from } = state.selection;
          const item = $from.node(-1);
          const list = $from.node(-2);
          if (item?.type.name !== "listItem" || list?.type.name !== "bulletList") return null;
          if ($from.parent.type.name !== "paragraph" || $from.index(-1) !== 0) return null;
          chain()
            .deleteRange(range)
            .toggleTaskList()
            .updateAttributes("taskItem", { checked: match[1] === "x" || match[1] === "X" })
            .run();
          return undefined;
        },
      }),
      // A divider is `---` (or `*** `, `___ `) and then Enter. The stock rule fires on the third
      // mark; this rule matches first, rewrites the same text and so keeps it a paragraph until
      // Enter, the same pattern the Enter handler accepts as a divider line.
      new InputRule({
        find: /^(?:---|—-|\*\*\*\s|___\s)$/,
        undoable: false,
        handler: ({ state, range, match }) => {
          state.tr.insertText(match[0], range.from, range.to);
          return undefined;
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    const menuKey = (key: SuggestionKey) => () => this.storage.controller?.handleKey(key) ?? false;
    return {
      ArrowDown: menuKey("ArrowDown"),
      ArrowUp: menuKey("ArrowUp"),
      Escape: menuKey("Escape"),
      Enter: ({ editor }) => {
        if (this.storage.controller?.handleKey("Enter")) return true;
        if (this.options.markdownShortcuts === false || !editor.isEditable) return false;
        const line = caretAtEndOfParagraph(editor);
        if (!line) return false;
        if (DIVIDER_LINE.test(line.text)) {
          return editor
            .chain()
            .deleteRange({ from: line.start, to: line.end })
            .setHorizontalRule()
            .run();
        }
        const fence = FENCE_LINE.exec(line.text);
        if (fence) {
          return editor
            .chain()
            .deleteRange({ from: line.start, to: line.end })
            .setCodeBlock(fence[1] ? { language: fence[1] } : undefined)
            .run();
        }
        return false;
      },
      // Backspace at the very start of a heading gives the paragraph back instead of merging.
      Backspace: ({ editor }) => {
        if (this.options.markdownShortcuts === false) return false;
        const { selection } = editor.state;
        if (!selection.empty || selection.$from.parentOffset !== 0) return false;
        return (
          selection.$from.parent.type.name === "heading" && editor.commands.setNode("paragraph")
        );
      },
    };
  },
});
