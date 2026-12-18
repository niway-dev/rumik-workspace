import * as stylex from "@stylexjs/stylex";
import { Search } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";

const styles = stylex.create({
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
  shortcuts: {
    display: "grid",
    gap: "2px 16px",
    gridTemplateColumns: "1fr auto",
    margin: 0,
    paddingBlock: "0 8px",
    paddingInline: "8px",
  },
  shortcutLabel: { color: v5.ink2, fontSize: "12.5px", margin: 0 },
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
});

/** One action of the command menu. */
export type MenuCommand = {
  id: string;
  label: string;
  icon?: ReactNode;
  /** Key caps shown at the right, e.g. `["C"]` or `["⌘", "N"]`. */
  keys?: string[];
  run(): void;
};

/** One search result: an issue or a doc the app found for the typed text. */
export type MenuResult = {
  id: string;
  /** The title. */
  label: string;
  /** The identifier, in mono before the title: `RMK-12`, `DOC-3`. */
  code?: string;
  /** The status glyph of an issue, the file icon of a doc. */
  icon?: ReactNode;
  /** The project (or team) at the right, in mono. */
  meta?: string;
  run(): void;
};

/** A captioned group of results; the menu shows the groups in the order given, above Actions. */
export type MenuResultGroup = { id: string; label: string; rows: MenuResult[] };

/** One row of the shortcuts list at the bottom of the menu. */
export type MenuShortcut = { label: string; keys: string[] };

export type CommandMenuProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The actions, in order: the first is highlighted when the menu opens. */
  commands: MenuCommand[];
  /** Every keyboard shortcut the app handles, listed under the actions while the search is empty. */
  shortcuts: MenuShortcut[];
  /**
   * A hook that answers the typed text (trimmed; blank when the field is empty) with Issues, Docs…
   * groups from what the app holds. It runs inside the open menu, so the reads behind it exist only
   * while the menu is open. It must call the same hooks on every render, like any hook.
   */
  useResults?(query: string): MenuResultGroup[];
};

export function Keys({ keys }: { keys: string[] }) {
  return (
    <span {...stylex.props(styles.keys)}>
      {keys.map((key, index) => (
        <kbd key={`${key}:${index}`} {...stylex.props(styles.kbd)}>
          {key}
        </kbd>
      ))}
    </span>
  );
}

/** Every word of `query` is somewhere in `label`, case-insensitive: `new iss` finds "Create new issue". */
function matchesWords(label: string, query: string): boolean {
  const text = label.toLowerCase();
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "")
    .every((word) => text.includes(word));
}

const noResults = (): MenuResultGroup[] => [];

type Row = {
  key: string;
  label: string;
  code?: string;
  icon?: ReactNode;
  meta?: string;
  keys?: string[];
  run(): void;
};
type Section = { id: string; label: string; rows: Row[] };

/**
 * The Cmd/Ctrl+K menu: one search field over Issues, Docs and Actions (v7 Components > Command
 * palette). Arrows move the highlight, Enter runs the highlighted row and closes the menu, Esc
 * closes it. The apps own the key binding, the actions and the search; this component owns the
 * highlight, so Enter runs the row the user sees, whatever way they reached it.
 */
export function CommandMenu({
  open,
  onOpenChange,
  commands,
  shortcuts,
  useResults = noResults,
}: CommandMenuProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <CommandMenuContent
          commands={commands}
          shortcuts={shortcuts}
          useResults={useResults}
          onClose={() => onOpenChange(false)}
        />
      ) : null}
    </Dialog>
  );
}

function CommandMenuContent({
  commands,
  shortcuts,
  useResults,
  onClose,
}: {
  commands: MenuCommand[];
  shortcuts: MenuShortcut[];
  useResults(query: string): MenuResultGroup[];
  onClose(): void;
}) {
  const [query, setQuery] = useState("");
  const [activeKey, setActiveKey] = useState<string | undefined>(undefined);
  const listId = useId();
  const needle = query.trim();

  const results = useResults(needle);

  const sections = useMemo<Section[]>(() => {
    const found: Section[] =
      needle === ""
        ? []
        : results
            .filter((group) => group.rows.length > 0)
            .map((group) => ({
              id: group.id,
              label: group.label,
              rows: group.rows.map((row) => ({ ...row, key: `${group.id}:${row.id}` })),
            }));
    const actions = commands
      .filter((command) => needle === "" || matchesWords(command.label, needle))
      .map((command): Row => ({ ...command, key: `actions:${command.id}` }));
    return actions.length === 0
      ? found
      : [...found, { id: "actions", label: "Actions", rows: actions }];
  }, [needle, results, commands]);

  const rows = useMemo(() => sections.flatMap((section) => section.rows), [sections]);
  // The highlight follows a row by key while results arrive; when its row is gone, the first row.
  const activeIndex = Math.max(
    0,
    rows.findIndex((row) => row.key === activeKey),
  );
  const active = rows[activeIndex];
  const optionId = (row: Row) => `${listId}-${row.key.replace(/[^A-Za-z0-9_-]/g, "_")}`;

  const run = (row: Row) => {
    // Close first: the row may open another dialog, which must not stack under this one.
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
    <DialogContent showCloseButton={false} style={styles.content} data-command-menu="">
      <DialogTitle style={styles.srOnly}>Command menu</DialogTitle>
      <div {...stylex.props(styles.searchRow)}>
        <span aria-hidden {...stylex.props(styles.searchIcon)}>
          <Search size={14} />
        </span>
        <input
          autoFocus
          role="combobox"
          aria-label="Command"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={active === undefined ? undefined : optionId(active)}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          placeholder="Type a command or search…"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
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
              if (active !== undefined) run(active);
            }
          }}
          {...stylex.props(styles.input)}
        />
        <kbd {...stylex.props(styles.esc)}>esc</kbd>
      </div>
      <div {...stylex.props(styles.body)}>
        {rows.length === 0 ? <p {...stylex.props(styles.empty)}>No results</p> : null}
        <div id={listId} role="listbox" aria-label="Results">
          {sections.map((section) => (
            <div key={section.id} role="group" aria-label={section.label}>
              <p aria-hidden {...stylex.props(styles.section)}>
                {section.label}
              </p>
              <ul role="presentation" {...stylex.props(styles.list)}>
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
                      {...stylex.props(styles.row, isActive && styles.rowActive)}
                    >
                      {row.icon === undefined ? null : (
                        <span aria-hidden {...stylex.props(styles.icon)}>
                          {row.icon}
                        </span>
                      )}
                      {row.code === undefined ? null : (
                        <span {...stylex.props(styles.code)}>{row.code}</span>
                      )}
                      <span {...stylex.props(styles.label)}>{row.label}</span>
                      {row.keys !== undefined ? <Keys keys={row.keys} /> : null}
                      {row.meta === undefined ? null : (
                        <span {...stylex.props(styles.meta)}>{row.meta}</span>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
        {needle === "" && shortcuts.length > 0 ? (
          <section aria-label="Keyboard shortcuts">
            <p {...stylex.props(styles.section)}>Shortcuts</p>
            <dl {...stylex.props(styles.shortcuts)}>
              {shortcuts.map((shortcut) => (
                <div key={shortcut.label} style={{ display: "contents" }}>
                  <dt {...stylex.props(styles.shortcutLabel)}>{shortcut.label}</dt>
                  <dd {...stylex.props(styles.keys)}>
                    <Keys keys={shortcut.keys} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ) : null}
      </div>
    </DialogContent>
  );
}
