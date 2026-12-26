/**
 * "Paste as Markdown" as an explicit `/` command.
 *
 * Pasting stays the browser's: Ctrl/Cmd+V keeps what the clipboard holds and Ctrl/Cmd+Shift+V keeps
 * its plain-text meaning, because the editor never intercepts either key. Interpreting the
 * clipboard as Markdown is a choice the writer makes from the `/` menu.
 *
 * A page can only read the clipboard from a real paste event (no permission prompt, no
 * `navigator.clipboard.readText()`), so the command opens a small paste target and moves focus
 * into it. The writer presses the paste key there (or uses the context menu), the browser fires an
 * ordinary paste event on the target, and the view hands its text to `pasteMarkdown`.
 *
 * Two parts live here and both are independent of the editor menus module:
 *
 * - {@link withPasteMarkdownCommand} wraps the `command` provider (it does not edit it) and adds
 *   one entry that calls `onChoose` instead of changing the document.
 * - {@link MarkdownPasteTarget} is the presentational target. The view owns when it exists.
 */
import * as stylex from "@stylexjs/stylex";
import { ClipboardPaste } from "lucide-react";
import { createElement, useId } from "react";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useKeyboardLayer } from "../../../hooks/use-keyboard-layer";
import { Button } from "../../ui/button";
import type { SuggestionProvider, SuggestionSelection } from "./editor-suggestions";
import { useUiCopy } from "../../../lib/copy/context";
import { EDITOR_COPY } from "../../../lib/copy/editor";

/** Id of the command entry. */
export const PASTE_MARKDOWN_COMMAND_ID = "paste-markdown";

/** What the entry is matched against, besides its name. */
const PASTE_MARKDOWN_TERMS = ["paste as markdown", "paste", "markdown", "md", "clipboard"] as const;

/** The one synthetic item this wrapper adds; every other item belongs to the wrapped provider. */
const PASTE_ITEM = Object.freeze({ id: PASTE_MARKDOWN_COMMAND_ID });

type Wrapped = typeof PASTE_ITEM | { readonly wrapped: unknown };

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .trim();

/** Whether the typed query (every word of it) finds the entry. An empty query finds it. */
function matches(query: string): boolean {
  const words = fold(query).split(/\s+/u).filter(Boolean);
  return words.every((word) => PASTE_MARKDOWN_TERMS.some((term) => term.includes(word)));
}

/**
 * Adds "Paste as Markdown" to a `command` provider. Hidden while the editor is read-only; found by
 * `paste`, `markdown`, `md` or `clipboard`. Choosing it calls `onChoose` with the trigger range,
 * which the caller removes before it opens the paste target.
 */
export function withPasteMarkdownCommand(
  base: SuggestionProvider,
  onChoose: (selection: SuggestionSelection) => void,
  words: { pasteLabel: string; pasteDescription: string } = EDITOR_COPY.menu,
): SuggestionProvider {
  const provider: SuggestionProvider<Wrapped> = {
    triggers: base.triggers,
    label: base.label,
    groupLabels: base.groupLabels,
    getItems: (query, context) => {
      const own: Wrapped[] =
        context.editor.isEditable && matches(query) && base.triggers.includes("command")
          ? [PASTE_ITEM]
          : [];
      const inner = base.getItems(query, context);
      const wrap = (items: unknown[]): Wrapped[] => [
        ...items.map((wrapped) => ({ wrapped })),
        ...own,
      ];
      return Array.isArray(inner) ? wrap(inner) : inner.then(wrap);
    },
    toOption: (item) =>
      item === PASTE_ITEM
        ? {
            id: PASTE_MARKDOWN_COMMAND_ID,
            label: words.pasteLabel,
            description: words.pasteDescription,
            group: "insert",
            icon: createElement(ClipboardPaste, { size: 16 }),
          }
        : base.toOption((item as { wrapped: unknown }).wrapped),
    onSelect: (item, selection) => {
      if (item === PASTE_ITEM) onChoose(selection);
      else base.onSelect((item as { wrapped: unknown }).wrapped, selection);
    },
  };
  return provider as unknown as SuggestionProvider;
}

const styles = stylex.create({
  target: {
    backgroundColor: v5.chrome,
    borderColor: v5.line2,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    bottom: "8px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "10px 12px",
    position: "sticky",
  },
  title: { color: v5.ink, fontWeight: 600, margin: 0 },
  help: { color: v5.ink2, margin: 0 },
  field: {
    backgroundColor: v5.bg,
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    font: "inherit",
    minHeight: "56px",
    padding: "8px",
    resize: "none",
    width: "100%",
  },
  status: { color: v5.ink2, margin: 0, minHeight: "1em" },
  actions: { display: "flex", justifyContent: "flex-end" },
});

export type MarkdownPasteTargetProps = {
  /** The paste key in this platform's words (`Ctrl+V`, `⌘V`). */
  shortcut: string;
  /** Why the last paste did not finish (an empty clipboard); announced politely. */
  message: string | null;
  /** The text of a real paste event on the target. */
  onPaste: (text: string) => void;
  /** Escape or Cancel. */
  onCancel: () => void;
};

/**
 * The accessible target that receives the paste. It takes focus when it appears, tells the writer
 * what to press, ignores typing, and reads the clipboard only from the paste event itself.
 */
export function MarkdownPasteTarget({
  shortcut,
  message,
  onPaste,
  onCancel,
}: MarkdownPasteTargetProps) {
  const id = useId();
  const copy = useUiCopy().editor.paste;
  const layer = useKeyboardLayer<HTMLDivElement>({ open: true, onEscape: onCancel });
  return (
    <div role="group" aria-labelledby={`${id}-title`} {...layer} {...stylex.props(styles.target)}>
      <p id={`${id}-title`} {...stylex.props(styles.title)}>
        {copy.title}
      </p>
      <textarea
        aria-label={copy.textarea}
        aria-describedby={`${id}-help`}
        placeholder={copy.placeholder({ shortcut })}
        rows={2}
        value=""
        onChange={() => {}}
        onPaste={(event) => {
          // Taking the text ourselves keeps the textarea empty and never changes the page.
          event.preventDefault();
          onPaste(event.clipboardData.getData("text/plain"));
        }}
        {...stylex.props(styles.field)}
      />
      <p id={`${id}-help`} {...stylex.props(styles.help)}>
        {copy.help({ shortcut })}
      </p>
      <p role="status" {...stylex.props(styles.status)}>
        {message}
      </p>
      <div {...stylex.props(styles.actions)}>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          {copy.cancel}
        </Button>
      </div>
    </div>
  );
}
