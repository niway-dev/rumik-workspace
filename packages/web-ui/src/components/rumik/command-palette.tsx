import * as stylex from "@stylexjs/stylex";
import { Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { DialogContent, DialogTitle } from "../ui/dialog";
import { useUiCopy } from "../../lib/copy/context";
import { isComposingKey } from "../../hooks/use-keyboard-layer";

export const paletteStyles = stylex.create({
  content: {
    backgroundColor: v5.surf,
    borderRadius: radii.dialog,
    boxShadow: `0 0 0 1px ${v5.line2}, ${v5.shadow}`,
    gap: 0,
    maxWidth: { default: "calc(100% - 2rem)", "@media (min-width: 640px)": "680px" },
    overflow: "hidden",
    padding: 0,
    // Anchored by its top edge, so the search field stays put while the list grows and shrinks
    // (the dialog's own transform centres it vertically).
    top: "min(132px, 12vh)",
    transform: "translateX(-50%)",
  },
  srOnly: {
    clip: "rect(0, 0, 0, 0)",
    height: "1px",
    overflow: "hidden",
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
  searchRow: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "10px",
    height: "46px",
    paddingInline: "14px",
  },
  searchIcon: { color: v5.ink3, display: "inline-flex", flexShrink: 0 },
  input: {
    backgroundColor: "transparent",
    borderWidth: 0,
    color: v5.ink,
    flex: "1 1 auto",
    fontFamily: "inherit",
    // iOS zooms the page when a focused field has text under 16px.
    fontSize: { default: typeScale.body, "@media (pointer: coarse)": "16px" },
    height: "100%",
    minWidth: 0,
    outline: "none",
    padding: 0,
    "::placeholder": { color: v5.ink3 },
  },
  body: { maxHeight: "min(440px, calc(100vh - 240px))", overflowY: "auto", paddingBlock: "6px" },
  list: {
    display: "flex",
    flexDirection: "column",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  row: {
    alignItems: "center",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontSize: typeScale.ui,
    gap: "12px",
    minHeight: "34px",
    paddingBlock: "6px",
    paddingInline: "14px",
    width: "100%",
  },
  rowActive: { backgroundColor: v5.hov },
  rowDisabled: { cursor: "default", opacity: 0.55 },
  icon: {
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    justifyContent: "center",
    width: "15px",
  },
  iconPrivate: { color: v5.dink },
  code: {
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: typeScale.mono,
    minWidth: "48px",
  },
  label: {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  mark: { backgroundColor: "transparent", color: v5Accent.acc, fontWeight: 600 },
  path: {
    color: v5.ink3,
    fontSize: typeScale.small,
    maxWidth: "55%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  empty: {
    color: v5.ink2,
    fontSize: typeScale.ui,
    margin: 0,
    paddingBlock: "14px 6px",
    paddingInline: "16px",
  },
  section: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    margin: 0,
    paddingBlock: "8px 4px",
    paddingInline: "16px",
    textTransform: "uppercase",
  },
  hints: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    color: v5.ink3,
    display: "flex",
    fontSize: typeScale.small,
    gap: "16px",
    height: "36px",
    paddingInline: "16px",
  },
  keys: { display: "inline-flex", gap: "3px", justifySelf: "end", margin: 0 },
  kbd: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    lineHeight: "16px",
    minWidth: "16px",
    paddingInline: "4px",
    textAlign: "center",
  },
  untitled: { color: v5.ink3 },
});

export function Keys({ keys }: { keys: string[] }) {
  return (
    <span {...stylex.props(paletteStyles.keys)}>
      {keys.map((key, index) => (
        <kbd key={`${key}:${index}`} {...stylex.props(paletteStyles.kbd)}>
          {key}
        </kbd>
      ))}
    </span>
  );
}

/** `text` with the first occurrence of `mark` (whatever its case) marked. */
function Marked({ text, mark }: { text: string; mark: string | undefined }) {
  const at = mark ? text.toLowerCase().indexOf(mark.toLowerCase()) : -1;
  if (mark === undefined || at < 0) return text;
  return (
    <>
      {text.slice(0, at)}
      <mark {...stylex.props(paletteStyles.mark)}>{text.slice(at, at + mark.length)}</mark>
      {text.slice(at + mark.length)}
    </>
  );
}

export type PaletteRow = {
  key: string;
  label: string;
  /** The label is a stand-in (an untitled doc), drawn muted. */
  muted?: boolean;
  /** The identifier, in mono before the label. */
  code?: string;
  icon?: ReactNode;
  /** The icon is amber: a private doc, or an action that makes one. */
  private?: boolean;
  /** Where it lives, in plain text at the right. */
  path?: string;
  /** The text to mark in the label: its first occurrence, whatever its case. */
  highlight?: string;
  keys?: string[];
  /** Never takes the default highlight; arrows and the pointer still reach it. */
  passive?: boolean;
  /** Shown and announced as unavailable: choosing it does nothing. */
  disabled?: boolean;
  run(): void;
};

export type PaletteSection = { id: string; label: string; rows: PaletteRow[] };

export type PaletteContentProps = {
  /** The dialog's accessible name. */
  title: string;
  /** The search field's accessible name. */
  inputLabel: string;
  placeholder: string;
  query: string;
  onQueryChange(query: string): void;
  sections: PaletteSection[];
  /** Said above the groups, which may still have rows of their own (the create row). */
  notice?: ReactNode;
  /** Drawn under the list, scrolling with it. */
  footer?: ReactNode;
  /** A fixed bar of key hints under the scrolling body. */
  hints?: ReactNode;
  /** What `Cmd/Ctrl+Enter` does, whatever row is highlighted. Without it, it is a plain Enter. */
  onModEnter?(): void;
  /** Runs before the chosen row, which may open another dialog that must not stack under this one. */
  onClose(): void;
  /** The Cmd/Ctrl+K menu: the apps' key bindings tell it apart from other dialogs. */
  commandMenu?: boolean;
};

/**
 * The content of a palette dialog: a search field over captioned rows. Arrows (or Ctrl+N/P) move
 * the highlight, Enter runs the highlighted row, and the pointer moves the highlight.
 */
export function PaletteContent({
  title,
  inputLabel,
  placeholder,
  query,
  onQueryChange,
  sections,
  notice,
  footer,
  hints,
  onModEnter,
  onClose,
  commandMenu = false,
}: PaletteContentProps) {
  const [activeKey, setActiveKey] = useState<string | undefined>(undefined);
  const listId = useId();
  const copy = useUiCopy().nav.commandMenu;
  const rows = useMemo(() => sections.flatMap((section) => section.rows), [sections]);
  // The highlight follows a row by key while results arrive; when its row is gone, the first row
  // that may take it (none when every row is passive).
  const chosen = rows.findIndex((row) => row.key === activeKey);
  const activeIndex = chosen >= 0 ? chosen : rows.findIndex((row) => !row.passive && !row.disabled);
  const active = rows[activeIndex];
  const optionId = (row: PaletteRow) => `${listId}-${row.key.replace(/[^A-Za-z0-9_-]/g, "_")}`;

  const run = (row: PaletteRow) => {
    if (row.disabled) return;
    onClose();
    row.run();
  };
  const move = (delta: number) => {
    if (rows.length === 0) return;
    const from = activeIndex >= 0 ? activeIndex : delta > 0 ? -1 : 0;
    const next = rows[(from + delta + rows.length) % rows.length];
    setActiveKey(next?.key);
  };

  const activeNode = useRef<HTMLLIElement | null>(null);
  useEffect(() => {
    activeNode.current?.scrollIntoView?.({ block: "nearest" });
  }, [active?.key]);

  return (
    <DialogContent
      showCloseButton={false}
      style={paletteStyles.content}
      {...(commandMenu ? { "data-command-menu": "" } : {})}
    >
      <DialogTitle style={paletteStyles.srOnly}>{title}</DialogTitle>
      <div {...stylex.props(paletteStyles.searchRow)}>
        <span aria-hidden {...stylex.props(paletteStyles.searchIcon)}>
          <Search size={16} />
        </span>
        <input
          autoFocus
          role="combobox"
          aria-label={inputLabel}
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={active === undefined ? undefined : optionId(active)}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          placeholder={placeholder}
          value={query}
          onChange={(event) => {
            onQueryChange(event.target.value);
            setActiveKey(undefined);
          }}
          onKeyDown={(event) => {
            if (isComposingKey(event)) return;
            if (onModEnter && event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              if (!event.repeat) onModEnter();
            } else if (event.key === "ArrowDown" || (event.ctrlKey && event.key === "n")) {
              event.preventDefault();
              move(1);
            } else if (event.key === "ArrowUp" || (event.ctrlKey && event.key === "p")) {
              event.preventDefault();
              move(-1);
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (active !== undefined) run(active);
            }
          }}
          {...stylex.props(paletteStyles.input)}
        />
      </div>
      <div {...stylex.props(paletteStyles.body)}>
        {notice}
        <div id={listId} role="listbox" aria-label={copy.results}>
          {sections.map((section) => (
            <div key={section.id} role="group" aria-label={section.label}>
              <p aria-hidden {...stylex.props(paletteStyles.section)}>
                {section.label}
              </p>
              <ul role="presentation" {...stylex.props(paletteStyles.list)}>
                {section.rows.map((row) => {
                  const isActive = row.key === active?.key;
                  return (
                    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events -- the search field drives the list.
                    <li
                      key={row.key}
                      id={optionId(row)}
                      ref={isActive ? activeNode : undefined}
                      role="option"
                      aria-selected={isActive}
                      aria-disabled={row.disabled || undefined}
                      onMouseMove={() => {
                        if (!isActive && !row.disabled) setActiveKey(row.key);
                      }}
                      onClick={() => run(row)}
                      {...stylex.props(
                        paletteStyles.row,
                        isActive && paletteStyles.rowActive,
                        row.disabled && paletteStyles.rowDisabled,
                      )}
                    >
                      {row.icon === undefined ? null : (
                        <span
                          aria-hidden
                          data-private={row.private || undefined}
                          {...stylex.props(
                            paletteStyles.icon,
                            row.private && paletteStyles.iconPrivate,
                          )}
                        >
                          {row.icon}
                        </span>
                      )}
                      {row.code === undefined ? null : (
                        <span {...stylex.props(paletteStyles.code)}>{row.code}</span>
                      )}
                      <span
                        {...stylex.props(paletteStyles.label, row.muted && paletteStyles.untitled)}
                      >
                        <Marked text={row.label} mark={row.highlight} />
                      </span>
                      {row.path === undefined ? null : (
                        <span {...stylex.props(paletteStyles.path)}>{row.path}</span>
                      )}
                      {row.keys !== undefined ? <Keys keys={row.keys} /> : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
        {footer}
      </div>
      {hints === undefined ? null : (
        <footer aria-label={copy.keys} {...stylex.props(paletteStyles.hints)}>
          {hints}
        </footer>
      )}
    </DialogContent>
  );
}
