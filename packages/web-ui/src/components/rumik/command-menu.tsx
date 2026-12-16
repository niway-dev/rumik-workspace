import * as stylex from "@stylexjs/stylex";
import { useRef, useState, type ReactNode } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Combobox, ComboboxEmpty, ComboboxInput, ComboboxItem, ComboboxList } from "../ui/combobox";
import { Dialog, DialogContent, DialogTitle } from "../ui/dialog";

// Inline (the vendored item forwards `style` as is): it keeps room on the right for a check mark
// that a command never shows.
const ROW_STYLE = { paddingInlineEnd: "0.5rem" } as const;

const styles = stylex.create({
  content: {
    gap: 0,
    maxWidth: { default: "calc(100% - 2rem)", "@media (min-width: 640px)": "560px" },
    overflow: "hidden",
    padding: 0,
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
  search: {
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    borderLeftWidth: 0,
    borderRadius: 0,
    borderRightWidth: 0,
    borderTopWidth: 0,
    boxShadow: "none",
    fontSize: "14px",
    height: "44px",
    paddingInline: "14px",
  },
  // A fixed height, not a max: the dialog is centred, so a list that shrinks while filtering would
  // move the search field under the user's eyes.
  body: { height: "min(380px, 60vh)", overflowY: "auto", paddingBlock: "6px" },
  list: { paddingInline: "6px" },
  item: { alignItems: "center", display: "flex", gap: "10px", width: "100%" },
  icon: { color: v5.ink3, display: "inline-flex", flexShrink: 0 },
  label: { flex: "1 1 auto", minWidth: 0 },
  section: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    margin: 0,
    paddingBlock: "8px 4px",
    paddingInline: "14px",
    textTransform: "uppercase",
  },
  shortcuts: {
    display: "grid",
    gap: "2px 16px",
    gridTemplateColumns: "1fr auto",
    margin: 0,
    paddingBlock: "0 8px",
    paddingInline: "14px",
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

/** One row of the shortcuts list at the bottom of the menu. */
export type MenuShortcut = { label: string; keys: string[] };

export type CommandMenuProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The actions, in order: the first is highlighted when the menu opens. */
  commands: MenuCommand[];
  /** Every keyboard shortcut the app handles, listed under the actions while the search is empty. */
  shortcuts: MenuShortcut[];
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

/**
 * The Cmd/Ctrl+K menu: a search field over the actions, then the shortcuts list. Arrows move,
 * Enter runs the highlighted action and closes the menu, Esc closes it. The apps own the key
 * binding and the list; this component only renders and runs.
 */
export function CommandMenu({ open, onOpenChange, commands, shortcuts }: CommandMenuProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <CommandMenuContent
          commands={commands}
          shortcuts={shortcuts}
          onClose={() => onOpenChange(false)}
        />
      ) : null}
    </Dialog>
  );
}

function CommandMenuContent({
  commands,
  shortcuts,
  onClose,
}: {
  commands: MenuCommand[];
  shortcuts: MenuShortcut[];
  onClose(): void;
}) {
  const [query, setQuery] = useState("");
  // Base UI highlights only while filtering; with an empty search, Enter runs the first action.
  const highlighted = useRef<string | undefined>(undefined);
  const byId = new Map(commands.map((command) => [command.id, command]));
  const run = (command: MenuCommand) => {
    // Close first: the command may open another dialog, which must not stack under this one.
    onClose();
    command.run();
  };
  return (
    <DialogContent showCloseButton={false} style={styles.content} data-command-menu="">
      <DialogTitle style={styles.srOnly}>Command menu</DialogTitle>
      <Combobox
        inline
        autoHighlight
        items={commands.map((command) => command.id)}
        itemToStringLabel={(id: string) => byId.get(id)?.label ?? id}
        inputValue={query}
        onInputValueChange={setQuery}
        onItemHighlighted={(id) => {
          highlighted.current = id;
        }}
        onValueChange={(id) => {
          const command = typeof id === "string" ? byId.get(id) : undefined;
          if (command !== undefined) run(command);
        }}
      >
        <ComboboxInput
          showTrigger={false}
          autoFocus
          placeholder="Type a command or search…"
          aria-label="Command"
          style={styles.search}
          onKeyDown={(event) => {
            const first = commands[0];
            if (event.key !== "Enter" || highlighted.current !== undefined) return;
            if (query.trim() !== "" || first === undefined) return;
            event.preventDefault();
            run(first);
          }}
        />
        <div {...stylex.props(styles.body)}>
          <p {...stylex.props(styles.section)}>Actions</p>
          <ComboboxEmpty>No matching action</ComboboxEmpty>
          <ComboboxList className={stylex.props(styles.list).className ?? ""}>
            {(id: string) => {
              const command = byId.get(id);
              if (command === undefined) return null;
              return (
                <ComboboxItem key={id} value={id} style={ROW_STYLE}>
                  <span {...stylex.props(styles.item)}>
                    {command.icon === undefined ? null : (
                      <span aria-hidden {...stylex.props(styles.icon)}>
                        {command.icon}
                      </span>
                    )}
                    <span {...stylex.props(styles.label)}>{command.label}</span>
                    {command.keys === undefined ? null : <Keys keys={command.keys} />}
                  </span>
                </ComboboxItem>
              );
            }}
          </ComboboxList>
          {query.trim() === "" && shortcuts.length > 0 ? (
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
      </Combobox>
    </DialogContent>
  );
}
