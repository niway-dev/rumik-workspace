import * as stylex from "@stylexjs/stylex";
import { Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { DialogContent, DialogTitle } from "../ui/dialog";

export const paletteStyles = stylex.create({
  content: {
    gap: 0,
    maxWidth: { default: "calc(100% - 2rem)", "@media (min-width: 640px)": "600px" },
    overflow: "hidden",
    padding: 0,
    // v7 Components > Command palette: a 12px overlay.
    borderRadius: "12px",
    // The dialog's open animation pins `translate(-50%, -50%)`: move the centre, not the transform.
    top: "38%",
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
    fontSize: "14px",
    height: "100%",
    minWidth: 0,
    outline: "none",
    padding: 0,
    "::placeholder": { color: v5.ink3 },
  },
  esc: {
    borderColor: v5.line,
    borderRadius: "4px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "11px",
    paddingInline: "5px",
  },
  // A fixed height, not a max: the dialog is centred, so a list that shrinks while filtering would
  // move the search field under the user's eyes.
  body: { height: "min(380px, 60vh)", overflowY: "auto", padding: "6px" },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  row: {
    alignItems: "center",
    borderRadius: "6px",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontSize: "13px",
    gap: "10px",
    minHeight: "34px",
    paddingInline: "8px",
    width: "100%",
  },
  rowActive: { backgroundColor: v5.hov },
  icon: { color: v5.ink3, display: "inline-flex", flexShrink: 0 },
  code: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px", flexShrink: 0 },
  label: {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  meta: {
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "11px",
    whiteSpace: "nowrap",
  },
  empty: { color: v5.ink2, fontSize: "13px", margin: 0, padding: "20px 8px" },
  section: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    margin: 0,
    paddingBlock: "8px 4px",
    paddingInline: "8px",
    textTransform: "uppercase",
  },
  keys: { display: "inline-flex", gap: "3px", justifySelf: "end", margin: 0 },
  kbd: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: "4px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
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

export type PaletteRow = {
  key: string;
  label: string;
  /** The label is a stand-in (an untitled doc), drawn muted. */
  muted?: boolean;
  /** The identifier, in mono before the label. */
  code?: string;
  icon?: ReactNode;
  meta?: string;
  keys?: string[];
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
  /** The rows answer an earlier query: Enter runs none of them (a click names its row). */
  pending?: boolean;
  /** Said in place of the list when no section has a row. */
  empty?: ReactNode;
  /** Drawn under the list. */
  footer?: ReactNode;
  /** Runs before the chosen row, which may open another dialog that must not stack under this one. */
  onClose(): void;
  /** The Cmd/Ctrl+K menu: the apps' key bindings tell it apart from other dialogs. */
  commandMenu?: boolean;
};

/**
 * The content of a palette dialog: a search field over captioned rows. Arrows (or Ctrl+N/P) move
 * the highlight, Enter runs the highlighted row, and the pointer moves the highlight. The command
 * menu and the doc search share it, so they look and behave the same.
 */
export function PaletteContent({
  title,
  inputLabel,
  placeholder,
  query,
  onQueryChange,
  sections,
  pending = false,
  empty,
  footer,
  onClose,
  commandMenu = false,
}: PaletteContentProps) {
  const [activeKey, setActiveKey] = useState<string | undefined>(undefined);
  const listId = useId();
  const rows = useMemo(() => sections.flatMap((section) => section.rows), [sections]);
  // The highlight follows a row by key while results arrive; when its row is gone, the first row.
  const activeIndex = Math.max(
    0,
    rows.findIndex((row) => row.key === activeKey),
  );
  const active = rows[activeIndex];
  const optionId = (row: PaletteRow) => `${listId}-${row.key.replace(/[^A-Za-z0-9_-]/g, "_")}`;

  const run = (row: PaletteRow) => {
    onClose();
    row.run();
  };
  const move = (delta: number) => {
    if (rows.length === 0) return;
    const next = rows[(activeIndex + delta + rows.length) % rows.length];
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
          <Search size={14} />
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
            if (event.nativeEvent.isComposing) return;
            if (event.key === "ArrowDown" || (event.ctrlKey && event.key === "n")) {
              event.preventDefault();
              move(1);
            } else if (event.key === "ArrowUp" || (event.ctrlKey && event.key === "p")) {
              event.preventDefault();
              move(-1);
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (!pending && active !== undefined) run(active);
            }
          }}
          {...stylex.props(paletteStyles.input)}
        />
        <kbd {...stylex.props(paletteStyles.esc)}>esc</kbd>
      </div>
      <div {...stylex.props(paletteStyles.body)}>
        {rows.length === 0 ? empty : null}
        <div id={listId} role="listbox" aria-label="Results">
          {sections.map((section) => (
            <div key={section.id} role="group" aria-label={section.label}>
              <p aria-hidden {...stylex.props(paletteStyles.section)}>
                {section.label}
              </p>
              <ul role="presentation" {...stylex.props(paletteStyles.list)}>
                {section.rows.map((row) => {
                  const isActive = row.key === active?.key;
                  return (
                    <li
                      key={row.key}
                      id={optionId(row)}
                      ref={isActive ? activeNode : undefined}
                      role="option"
                      aria-selected={isActive}
                      onMouseMove={() => {
                        if (!isActive) setActiveKey(row.key);
                      }}
                      onClick={() => run(row)}
                      {...stylex.props(paletteStyles.row, isActive && paletteStyles.rowActive)}
                    >
                      {row.icon === undefined ? null : (
                        <span aria-hidden {...stylex.props(paletteStyles.icon)}>
                          {row.icon}
                        </span>
                      )}
                      {row.code === undefined ? null : (
                        <span {...stylex.props(paletteStyles.code)}>{row.code}</span>
                      )}
                      <span
                        {...stylex.props(paletteStyles.label, row.muted && paletteStyles.untitled)}
                      >
                        {row.label}
                      </span>
                      {row.keys !== undefined ? <Keys keys={row.keys} /> : null}
                      {row.meta === undefined ? null : (
                        <span {...stylex.props(paletteStyles.meta)}>{row.meta}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
        {footer}
      </div>
    </DialogContent>
  );
}
