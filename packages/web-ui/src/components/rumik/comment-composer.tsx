import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { useUiCopy } from "../../lib/copy/context";
import { Button } from "../ui/button";
import {
  filterSuggestions,
  findTrigger,
  insertSuggestion,
  type CommentSuggestion,
  type SuggestKind,
} from "./comment-suggest";
import { isComposingKey } from "../../hooks/use-keyboard-layer";

const POPOVER_GAP = 4;

const styles = stylex.create({
  frame: {
    backgroundColor: v5.surf,
    borderColor: { ":focus-within": v5Accent.acc, ":hover": v5.line2, default: v5.line },
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: { ":focus-within": `0 0 0 1px ${v5Accent.accSoft}`, default: "none" },
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    position: "relative",
  },
  toolbar: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "2px",
    padding: "3px 6px",
  },
  tool: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderWidth: 0,
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    height: "22px",
    justifyContent: "center",
    minWidth: "24px",
    outlineColor: v5Accent.acc,
    outlineOffset: "1px",
    outlineStyle: { ":focus-visible": "solid", default: "none" },
    outlineWidth: "2px",
    padding: 0,
  },
  textarea: {
    backgroundColor: "transparent",
    borderWidth: 0,
    boxSizing: "border-box",
    color: v5.ink,
    fieldSizing: "content",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    lineHeight: 1.5,
    maxHeight: "240px",
    minHeight: "64px",
    outlineStyle: "none",
    padding: "8px 10px",
    resize: "none",
    width: "100%",
  },
  footer: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
    justifyContent: "flex-end",
    padding: "4px 6px 6px",
  },
  hint: { color: v5.ink3, fontSize: typeScale.small, marginRight: "auto", paddingLeft: "4px" },
  reason: { color: v5.ink3, fontSize: typeScale.small, margin: "6px 0 0" },
  anchor: { position: "relative" },
  popover: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: radii.menu,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    boxSizing: "border-box",
    left: 0,
    listStyle: "none",
    margin: "4px 0 0",
    maxWidth: "320px",
    minWidth: "200px",
    padding: "4px",
    position: "absolute",
    top: "100%",
    zIndex: layers.chrome,
  },
  popoverAbove: { bottom: "100%", margin: "0 0 4px", top: "auto" },
  option: {
    backgroundColor: "transparent",
    borderRadius: radii.chip,
    color: v5.ink,
    cursor: "pointer",
    fontSize: typeScale.ui,
    overflow: "hidden",
    padding: "5px 8px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  optionActive: { backgroundColor: v5.hov },
  username: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.small,
    marginInlineStart: "4px",
  },
});

export type CommentComposerLabels = {
  formatting: string;
  bold: string;
  italic: string;
  code: string;
  list: string;
  cancel: string;
  people: string;
  documents: string;
  tags: string;
};

/** What `@`, `[[` and `#` can insert. A missing list turns its trigger off. */
export type CommentSuggestions = Partial<Record<SuggestKind, readonly CommentSuggestion[]>>;

export type CommentComposerProps = {
  value: string;
  onChange(value: string): void;
  /** Called by the submit button and by Ctrl/⌘ + Enter. */
  onSubmit(): void;
  /** When set, Esc and the Cancel button call it (editing a comment); otherwise Esc blurs the box. */
  onCancel?: () => void;
  ariaLabel: string;
  placeholder?: string;
  hint?: string;
  submitLabel: string;
  /** Submit is off (empty text, a send in flight, offline). The box stays editable. */
  submitDisabled: boolean;
  /** Why submit is off when the cause is not obvious; announced politely under the box. */
  reason?: string | null;
  autoFocus?: boolean;
  suggestions?: CommentSuggestions;
  labels?: Partial<CommentComposerLabels>;
};

function visibleSpan(element: HTMLElement): { top: number; bottom: number } {
  let top = 0;
  let bottom = window.innerHeight;
  const page = document.body;
  for (
    let node = element.parentElement;
    node !== null && node !== page;
    node = node.parentElement
  ) {
    if (!/auto|scroll|hidden|clip/.test(getComputedStyle(node).overflowY)) continue;
    const rect = node.getBoundingClientRect();
    top = Math.max(top, rect.top);
    bottom = Math.min(bottom, rect.bottom);
  }
  return { top, bottom };
}

type Edit = { value: string; start: number; end: number };

/** Wraps the selection in `mark` (or inserts an empty pair), and keeps the caret inside it. */
function wrap(value: string, start: number, end: number, mark: string): Edit {
  const selected = value.slice(start, end);
  return {
    value: `${value.slice(0, start)}${mark}${selected}${mark}${value.slice(end)}`,
    start: start + mark.length,
    end: end + mark.length,
  };
}

/** Prefixes every line the selection touches with a list marker. */
function list(value: string, start: number, end: number): Edit {
  const lineStart = start === 0 ? 0 : value.lastIndexOf("\n", start - 1) + 1;
  const block = value.slice(lineStart, end);
  const next = block
    .split("\n")
    .map((line) => `- ${line}`)
    .join("\n");
  return {
    value: `${value.slice(0, lineStart)}${next}${value.slice(end)}`,
    start: start + 2,
    end: end + (next.length - block.length),
  };
}

/**
 * The framed Markdown box of a comment: radius 8, the toolbar only while it has focus, autosize,
 * Ctrl/⌘ + Enter submits, Esc leaves. The box stays editable when submit is off, so offline text is
 * never lost. It is controlled; the caller owns the text and the send.
 */
export function CommentComposer({
  value,
  onChange,
  onSubmit,
  onCancel,
  ariaLabel,
  placeholder,
  hint,
  submitLabel,
  submitDisabled,
  reason = null,
  autoFocus = false,
  suggestions,
  labels,
}: CommentComposerProps) {
  const copy = useUiCopy().issues.composer;
  const text: CommentComposerLabels = { ...copy, ...labels };
  const reasonId = useId();
  const box = useRef<HTMLTextAreaElement | null>(null);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLUListElement | null>(null);
  const [above, setAbove] = useState(false);
  const listId = useId();
  const [focused, setFocused] = useState(false);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  // The trigger Esc closed: it stays closed until the trigger text changes.
  const [dismissed, setDismissed] = useState<string | null>(null);
  // The selection to restore after a toolbar edit re-renders the controlled box.
  const pendingSelection = useRef<{ start: number; end: number } | null>(null);

  // `field-sizing: content` grows the box where the engine has it; elsewhere (older WebKit) grow it
  // by hand so the box still follows its text up to the style's max height.
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    if (typeof CSS !== "undefined" && CSS.supports?.("field-sizing", "content")) return;
    element.style.height = "auto";
    if (element.scrollHeight > 0) element.style.height = `${element.scrollHeight}px`;
  }, [value]);

  useLayoutEffect(() => {
    const selection = pendingSelection.current;
    if (selection === null || box.current === null) return;
    pendingSelection.current = null;
    box.current.setSelectionRange(selection.start, selection.end);
  }, [value]);

  const trigger = focused ? findTrigger(value, caret) : null;
  const source = trigger === null ? undefined : suggestions?.[trigger.kind];
  const items =
    trigger === null || source === undefined ? [] : filterSuggestions(source, trigger.query);
  const triggerKey = trigger === null ? null : `${trigger.kind}:${trigger.start}`;
  const open = trigger !== null && items.length > 0 && dismissed !== triggerKey;
  const current = open ? Math.min(active, items.length - 1) : 0;

  // See docs/features/issues.md
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const popover = popoverRef.current;
    if (!open || anchor === null || popover === null) return;
    const rect = anchor.getBoundingClientRect();
    const span = visibleSpan(anchor);
    const below = span.bottom - rect.bottom;
    setAbove(below < popover.offsetHeight + POPOVER_GAP && rect.top - span.top > below);
  }, [open, items.length, value]);

  const pick = (item: CommentSuggestion) => {
    const element = box.current;
    if (trigger === null || element === null) return;
    const result = insertSuggestion(value, element.selectionStart, trigger, item);
    pendingSelection.current = { start: result.caret, end: result.caret };
    onChange(result.value);
    setCaret(result.caret);
    element.focus();
  };

  const track = (event: SyntheticEvent<HTMLTextAreaElement>) => {
    setCaret(event.currentTarget.selectionStart);
  };

  const apply = (edit: (current: string, start: number, end: number) => Edit) => {
    const element = box.current;
    if (element === null) return;
    const result = edit(value, element.selectionStart, element.selectionEnd);
    pendingSelection.current = { start: result.start, end: result.end };
    onChange(result.value);
    element.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // An IME or dead key confirming a character must not pick a suggestion or submit.
    if (isComposingKey(event)) return;
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      if (!submitDisabled) onSubmit();
      return;
    }
    if (open) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const step = event.key === "ArrowDown" ? 1 : items.length - 1;
        setActive((current + step) % items.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        event.preventDefault();
        const item = items[current];
        if (item !== undefined) pick(item);
        return;
      }
      if (event.key === "Escape") {
        // Esc closes the popover and keeps the typed text and the focus.
        event.preventDefault();
        setDismissed(triggerKey);
        return;
      }
    }
    if (event.key !== "Escape") return;
    // The box owns this Esc: it must not also close the peek over an unsent comment.
    event.preventDefault();
    if (onCancel !== undefined) onCancel();
    else event.currentTarget.blur();
  };

  const tool = (label: string, glyph: string, edit: Parameters<typeof apply>[0]) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      // Keep the caret in the box: a click on the toolbar must not blur it first.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => apply(edit)}
      {...stylex.props(styles.tool)}
    >
      {glyph}
    </button>
  );

  const heading =
    trigger === null
      ? ""
      : trigger.kind === "person"
        ? text.people
        : trigger.kind === "document"
          ? text.documents
          : text.tags;

  return (
    <div ref={anchorRef} {...stylex.props(styles.anchor)}>
      <div
        {...stylex.props(styles.frame)}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFocused(false);
        }}
      >
        {focused ? (
          <div role="toolbar" aria-label={text.formatting} {...stylex.props(styles.toolbar)}>
            {tool(text.bold, "B", (v, s, e) => wrap(v, s, e, "**"))}
            {tool(text.italic, "I", (v, s, e) => wrap(v, s, e, "_"))}
            {tool(text.code, "</>", (v, s, e) => wrap(v, s, e, "`"))}
            {tool(text.list, "•", list)}
          </div>
        ) : null}
        <textarea
          ref={box}
          aria-label={ariaLabel}
          aria-describedby={reason === null ? undefined : reasonId}
          placeholder={placeholder}
          autoFocus={autoFocus}
          rows={3}
          value={value}
          aria-haspopup={suggestions === undefined ? undefined : "listbox"}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={open ? `${listId}-option-${current}` : undefined}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>) => {
            setCaret(event.target.selectionStart);
            setActive(0);
            // Typing again reopens a popover that Esc closed.
            setDismissed(null);
            onChange(event.target.value);
          }}
          onSelect={track}
          onKeyDown={onKeyDown}
          {...stylex.props(styles.textarea)}
        />
        <div {...stylex.props(styles.footer)}>
          {hint === undefined ? null : <span {...stylex.props(styles.hint)}>{hint}</span>}
          {onCancel === undefined ? null : (
            <Button size="sm" variant="ghost" onClick={onCancel}>
              {text.cancel}
            </Button>
          )}
          <Button size="sm" disabled={submitDisabled} onClick={onSubmit}>
            {submitLabel}
          </Button>
        </div>
      </div>
      {open ? (
        <ul
          ref={popoverRef}
          id={listId}
          role="listbox"
          aria-label={heading}
          data-placement={above ? "above" : "below"}
          {...stylex.props(styles.popover, above && styles.popoverAbove)}
        >
          {items.map((item, index) => (
            // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the text box drives the list.
            <li
              key={item.id}
              id={`${listId}-option-${index}`}
              role="option"
              aria-selected={index === current}
              // Keep the caret in the box so the pick can read the selection.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => pick(item)}
              {...stylex.props(styles.option, index === current && styles.optionActive)}
            >
              {item.label}
              {item.username === undefined ? null : (
                <>
                  {" "}
                  <span {...stylex.props(styles.username)}>@{item.username}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {/* Always mounted, so a reason that appears (the connection drops) is announced. */}
      <p id={reasonId} aria-live="polite" {...stylex.props(reason === null ? null : styles.reason)}>
        {reason}
      </p>
    </div>
  );
}
