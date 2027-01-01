import * as stylex from "@stylexjs/stylex";
import { Plus } from "lucide-react";
import { useState, type ReactNode } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useUiCopy } from "../../lib/copy/context";
import { currentOs } from "../../lib/shortcuts/registry";
import { Dialog } from "../ui/dialog";
import {
  Keys,
  PaletteContent,
  paletteStyles,
  type PaletteRow,
  type PaletteSection,
} from "./command-palette";

const styles = stylex.create({
  shortcuts: {
    display: "grid",
    gap: "2px 16px",
    gridTemplateColumns: "1fr auto",
    margin: 0,
    paddingBlock: "0 8px",
    paddingInline: "16px",
  },
  shortcutLabel: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
});

/** One action of the command menu. */
export type MenuCommand = {
  id: string;
  label: string;
  icon?: ReactNode;
  /** Key caps shown at the right, e.g. `["C"]` or `["⌘", "N"]`. */
  keys?: string[];
  /** Shown but cannot run, e.g. creating a doc offline or an issue with no team. */
  disabled?: boolean;
  /** The reason shown at the right of a disabled action. */
  path?: string;
  run(): void;
};

/** One search result: an issue or a doc the app found for the typed text, or a recent one. */
export type MenuResult = {
  id: string;
  /** The title; the typed text is marked in it. */
  label: string;
  /** The label is a stand-in (an untitled doc), drawn muted. */
  muted?: boolean;
  /** The identifier, in mono before the title: `RMK-12`, `DOC-3`. */
  code?: string;
  /** The status glyph of an issue, the file icon of a doc. */
  icon?: ReactNode;
  /** The doc is private: its icon is amber. */
  private?: boolean;
  /** Where a doc lives: `Engineering / Specs`. */
  path?: string;
  run(): void;
};

/** A captioned group of results; the menu shows the groups in the order given, above Actions. */
export type MenuResultGroup = {
  id: string;
  label: string;
  rows: MenuResult[];
  /** The answer for the typed text has not arrived: the menu does not yet say there is none. */
  pending?: boolean;
};

/** One row of the shortcuts list at the bottom of the menu. */
export type MenuShortcut = { label: string; keys: string[] };

export type CommandMenuProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The actions, in order. */
  commands: MenuCommand[];
  /** Every keyboard shortcut the app handles, listed under the actions while the search is empty. */
  shortcuts: MenuShortcut[];
  /**
   * Makes a private doc with this title and opens it: the last action of a typed search, also on
   * `Cmd/Ctrl+Enter`. Without it there is no such row.
   */
  onCreatePrivateDoc?(title: string): void;
  /** Creating needs a connection: the create row says so and does nothing while offline. */
  online?: boolean;
  /**
   * A hook that answers the typed text (trimmed; blank when the field is empty) with Issues, Docs…
   * groups from what the app holds (recent ones when blank). It runs inside the open menu, so the reads behind it exist only
   * while the menu is open. It must call the same hooks on every render, like any hook.
   */
  useResults?(query: string): MenuResultGroup[];
};

export { Keys };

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

/**
 * The Cmd/Ctrl+K menu: one search field over Issues, Docs and Actions, with recents while it is
 * empty. Arrows move the highlight, Enter runs the highlighted row and closes the menu, Esc
 * closes it. The apps own the key binding, the actions and the search; this component owns the
 * highlight, so Enter runs the row the user sees, whatever way they reached it.
 */
export function CommandMenu({
  open,
  onOpenChange,
  commands,
  shortcuts,
  useResults = noResults,
  onCreatePrivateDoc,
  online = true,
}: CommandMenuProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <CommandMenuContent
          commands={commands}
          shortcuts={shortcuts}
          useResults={useResults}
          onCreatePrivateDoc={onCreatePrivateDoc}
          online={online}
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
  onCreatePrivateDoc,
  online,
  onClose,
}: {
  commands: MenuCommand[];
  shortcuts: MenuShortcut[];
  useResults(query: string): MenuResultGroup[];
  onCreatePrivateDoc: CommandMenuProps["onCreatePrivateDoc"];
  online: boolean;
  onClose(): void;
}) {
  const copy = useUiCopy().nav.commandMenu;
  const [query, setQuery] = useState("");
  const needle = query.trim();

  const results = useResults(needle);

  // A row under a group that has not answered is passive: rows may still arrive above it, so a
  // fast Enter must not run it. Arrows and the pointer still reach it.
  let pending = false;
  const found: PaletteSection[] = [];
  for (const group of results) {
    const passive = pending;
    if (group.rows.length > 0) {
      found.push({
        id: group.id,
        label: group.label,
        rows: group.rows.map((row) => ({
          ...row,
          key: `${group.id}:${row.id}`,
          highlight: needle,
          passive,
        })),
      });
    }
    pending = pending || group.pending === true;
  }
  const actions = commands
    .filter((command) => needle === "" || matchesWords(command.label, needle))
    .map((command): PaletteRow => ({
      ...command,
      key: `actions:${command.id}`,
      highlight: needle,
      passive: pending,
    }));
  const noMatch = needle !== "" && !pending && found.length === 0 && actions.length === 0;

  const create: PaletteRow | undefined =
    needle === "" || onCreatePrivateDoc === undefined
      ? undefined
      : {
          key: "create-private-doc",
          label: copy.createPrivateDoc({ name: needle }),
          icon: <Plus size={15} />,
          private: true,
          keys: [currentOs() === "mac" ? "⌘↵" : "Ctrl+↵"],
          ...(online ? {} : { path: copy.createNeedsConnection, disabled: true }),
          // Last of the actions, so it is the default only when nothing else is listed.
          passive: pending,
          run: () => onCreatePrivateDoc(needle),
        };
  const actionRows = create === undefined ? actions : [...actions, create];
  const sections: PaletteSection[] =
    actionRows.length === 0
      ? found
      : [...found, { id: "actions", label: copy.actions, rows: actionRows }];

  return (
    <PaletteContent
      commandMenu
      title={copy.title}
      inputLabel={copy.search}
      placeholder={copy.search}
      query={query}
      onQueryChange={setQuery}
      sections={sections}
      notice={
        noMatch ? (
          <p role="status" {...stylex.props(paletteStyles.empty)}>
            {copy.noMatch({ query: needle })}
          </p>
        ) : null
      }
      footer={
        needle === "" && shortcuts.length > 0 ? (
          <section aria-label={copy.shortcutsRegion}>
            <p {...stylex.props(paletteStyles.section)}>{copy.shortcuts}</p>
            <dl {...stylex.props(styles.shortcuts)}>
              {shortcuts.map((shortcut) => (
                <div key={shortcut.label} style={{ display: "contents" }}>
                  <dt {...stylex.props(styles.shortcutLabel)}>{shortcut.label}</dt>
                  <dd {...stylex.props(paletteStyles.keys)}>
                    <Keys keys={shortcut.keys} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        ) : null
      }
      hints={
        <>
          <span>
            <Keys keys={["↑↓"]} /> {copy.move}
          </span>
          <span>
            <Keys keys={["↵"]} /> {copy.open}
          </span>
          <span>
            <Keys keys={["esc"]} /> {copy.close}
          </span>
        </>
      }
      {...(create === undefined
        ? {}
        : {
            onModEnter: () => {
              if (create.disabled) return;
              onClose();
              create.run();
            },
          })}
      onClose={onClose}
    />
  );
}
