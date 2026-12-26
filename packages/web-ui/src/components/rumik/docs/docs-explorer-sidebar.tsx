import * as stylex from "@stylexjs/stylex";
import {
  ArrowLeft,
  CircleHelp,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Search,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { DocsSort } from "@rumik/domain/docs";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useSidebarWidth } from "../../../lib/sidebar-width-preferences";
import { Button } from "../../ui/button";
import { SidebarResizeHandle } from "../sidebar-resize-handle";
import { DocsExplorerHeader } from "./docs-explorer-header";
import {
  arrangeExplorerSections,
  emptyScopesLine,
  type ExplorerGroup,
} from "./docs-explorer-model";
import { docMenuEntries, docPlaceIn, folderMenuEntries, type DocsRowActions } from "./doc-menus";
import { NewFolderDialog } from "./new-folder-dialog";
import { RenameField } from "./rename-field";
import { RowContextMenu, RowMenuButton, type MenuEntry } from "../row-menu";
import { useUiCopy } from "../../../lib/copy/context";
import { DOCS_COPY } from "../../../lib/copy/docs";
import type { Localized } from "../../../lib/copy/messages";

const styles = stylex.create({
  nav: {
    backgroundColor: v5.side,
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 auto",
    flexDirection: "column",
    gap: "10px",
    minWidth: 0,
    overflow: "hidden",
    paddingBlock: "10px",
    paddingInline: "8px",
    position: "relative",
  },
  // Inside the shared panel: the panel owns the width and the resize edge, the explorer fills it.
  inPanel: { flex: "1 1 auto", minHeight: 0, width: "100%" },
  back: {
    alignSelf: "flex-start",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    color: v5.ink2,
    fontSize: typeScale.label,
    paddingBlock: "5px",
    paddingInline: "8px",
    textDecoration: "none",
  },
  backIcon: { marginRight: "4px", verticalAlign: "-1px" },
  search: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink3,
    cursor: "pointer",
    display: "flex",
    flex: "0 0 auto",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    gap: "8px",
    height: "32px",
    marginInline: "4px",
    paddingBlock: 0,
    paddingLeft: "10px",
    paddingRight: "8px",
    textAlign: "left",
  },
  searchLabel: {
    flex: "1 1 auto",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  keys: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    flex: "0 0 auto",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    paddingInline: "5px",
  },
  badges: { display: "flex", flex: "0 0 auto", gap: "4px", paddingInline: "4px" },
  badge: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    paddingBlock: "1px",
    paddingInline: "7px",
  },
  body: {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    gap: "14px",
    minHeight: 0,
    overflowY: "auto",
    paddingBlock: "2px",
  },
  // `--reveal` shows the quiet actions: on hover, while the keyboard is in them, and on touch.
  section: {
    "--reveal": { "@media (hover: none)": "1", ":hover": "1", default: "0" },
    display: "flex",
    flex: "0 0 auto",
    flexDirection: "column",
    gap: "1px",
  },
  sectionHead: {
    "--reveal": { ":focus-within": "1", default: null },
    alignItems: "center",
    display: "flex",
    gap: "6px",
    minHeight: "26px",
    paddingLeft: "8px",
    paddingRight: "4px",
  },
  caption: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    textTransform: "uppercase",
    whiteSpace: "nowrap",
  },
  captionPrivate: { color: v5.dink },
  spacer: { flex: "1 1 0" },
  // Hidden actions take no room, so a narrow panel keeps the caption and the titles whole. They
  // stay in the tab order. The padding leaves room for the focus ring inside the clip.
  actions: {
    alignItems: "center",
    display: "flex",
    flex: "0 0 auto",
    margin: "-3px",
    maxWidth: "calc(var(--reveal) * 90px)",
    opacity: "var(--reveal)",
    overflow: "clip",
    padding: "3px",
  },
  row: {
    "--reveal": {
      "@media (hover: none)": "1",
      ":focus-within": "1",
      ":hover": "1",
      default: "0",
    },
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    display: "flex",
    flex: "0 0 auto",
    gap: "4px",
    paddingRight: "4px",
  },
  item: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    flex: "0 0 auto",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "8px",
    minHeight: "30px",
    paddingBlock: 0,
    paddingRight: "8px",
    textAlign: "left",
    width: "100%",
  },
  docItem: {
    backgroundColor: "transparent",
    flex: "1 1 auto",
    minWidth: 0,
    paddingRight: "4px",
  },
  renaming: { backgroundColor: "transparent", cursor: "default", paddingBlock: "2px" },
  folderItem: {
    backgroundColor: "transparent",
    flex: "1 1 auto",
    minWidth: 0,
    paddingRight: "4px",
  },
  itemSelected: { backgroundColor: v5.hov, color: v5.ink, fontWeight: 500 },
  revealed: { "--reveal": "1" },
  docSelected: { color: v5.ink, fontWeight: 500 },
  indent: (px: number) => ({ paddingLeft: `${px}px` }),
  icon: { color: v5.ink3, flex: "none" },
  privateIcon: { color: v5.dink, display: "flex", flex: "none" },
  key: { color: v5.ink3, flex: "none", fontFamily: v5.fontMono, fontSize: typeScale.caption },
  label: {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  untitled: { color: v5.ink3 },
  meta: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    maxWidth: "45%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  count: { color: v5.ink3, flex: "none", fontFamily: v5.fontMono, fontSize: typeScale.caption },
  quietAction: { color: { ":hover": v5.ink, default: v5.ink2 } },
  tableLink: {
    color: { ":hover": v5.ink, default: v5.ink2 },
    fontSize: typeScale.small,
    fontWeight: 400,
  },
  empty: {
    color: v5.ink3,
    fontSize: typeScale.label,
    lineHeight: 1.5,
    margin: 0,
    paddingBlock: "3px 0",
    paddingInline: "8px",
  },
  quiet: {
    color: v5.ink3,
    fontSize: typeScale.small,
    lineHeight: 1.5,
    margin: 0,
    paddingInline: "8px",
  },
  quietName: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: { ":hover": v5.ink, default: v5.ink2 },
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "inherit",
    padding: 0,
    textDecoration: "underline",
    textDecorationStyle: "dotted",
    textUnderlineOffset: "3px",
  },
  footer: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flex: "0 0 auto",
    justifyContent: "flex-end",
    paddingTop: "8px",
  },
});

/** A doc row of a tree. Structural: the domain's `TreeNode` is assignable to it. */
export type DocTreeNodeView =
  | {
      kind: "folder";
      id: string;
      label: string;
      children: DocTreeNodeView[];
      /** On a row that joins folders as `a/b`: each of them, the outermost first. */
      chain?: { id: string; name: string }[];
    }
  | { kind: "doc"; id: string; label: string; key: string; status: string; icon?: string }
  | {
      kind: "shared";
      id: string;
      label: string;
      key: string;
      status: string;
      role: "view" | "edit";
      sourceLabel: string;
      icon?: string;
    };

/** The ids of the folders that hold `docId`, outermost first (empty for a root doc or a stranger). */
export function folderIdsAbove(nodes: DocTreeNodeView[], docId: string): string[] {
  for (const node of nodes) {
    if (node.kind !== "folder") continue;
    if (node.children.some((child) => child.kind !== "folder" && child.id === docId)) {
      return [node.id];
    }
    const deeper = folderIdsAbove(node.children, docId);
    if (deeper.length > 0) return [node.id, ...deeper];
  }
  return [];
}

export type DocFolderRef = { id: string; name: string; parentFolderId?: string };

export type DocsExplorerSectionView = {
  kind: "workspace" | "team" | "shared" | "drafts";
  /** The uppercase label: `WORKSPACE`, a team key, `SHARED WITH <KEY>`, `PRIVATE`. */
  title: string;
  scopeKey: string;
  /** The team's name, on a team section and on a shared section (the grantee team). */
  teamName?: string;
  /** The scope's live folders as rows, so menus do not read the rendered (possibly compact) tree. */
  folders?: DocFolderRef[];
  nodes: DocTreeNodeView[];
};

export type DocsExplorerSidebarProps = {
  sections: DocsExplorerSectionView[];
  selectedDocId?: string | null;
  /** `Docs` in the header goes to the Docs home (no doc selected). */
  onGoHome?(): void;
  /** Folders whose only child is a folder shown as one `a/b` row. */
  compact: boolean;
  /** The tree has such a chain to join; without one the option is not offered. */
  canCompact: boolean;
  onCompactChange(value: boolean): void;
  /** The order of the docs inside each folder; the host builds the trees with it. */
  sort: DocsSort;
  onSortChange(value: DocsSort): void;
  /**
   * The explorer is the content of the shared navigation panel: it fills the panel instead of
   * owning a width and a resize edge, and drops `← Workspace` (the rail is the way out).
   */
  inPanel?: boolean;
  /** Where `← Workspace` goes (not drawn in the panel). */
  backHref?: string;
  onBack?(): void;
  /** Discrete activity counts; hidden at zero. */
  inboxCount?: number;
  agentsCount?: number;
  onOpenInbox?(): void;
  onOpenAgents?(): void;
  /** The Search docs button: the host opens its doc search. ⌘K belongs to the command menu. */
  onOpenSearch?(): void;
  /** The palette's keys as this device writes them, shown on the Search docs button. */
  searchKeys?: string | null;
  /** `All docs as a table` at the foot. Optional: without it there is no foot. */
  onOpenTable?(): void;
  onSelectDoc(docId: string): void;
  /**
   * The scope `New → Doc` files into (the header's `New doc` and `C` use the same one). Absent,
   * the host does not know it yet and `Doc` is off.
   */
  newDocScopeKey?: string;
  /** `New → Doc`, a section's `+` (`folderId` absent) or a folder row's. */
  onNewDoc(target: { scopeKey: string; folderId?: string }): void;
  /**
   * A folder was named in the in-app dialog (Enter confirms, Esc cancels). `parentFolderId` is set
   * for a folder created inside a folder.
   */
  onCreateFolder(target: { scopeKey: string; parentFolderId?: string }, name: string): void;
  /**
   * What the doc and folder rows offer in their "…" and right-click menus (rename, move, delete).
   * Without it the rows have no menus.
   */
  rowActions?: DocsRowActions;
  /** Opens the `.md` import. Optional: without it `New` has no `Import Markdown…`. */
  onImport?(): void;
  /**
   * The `(?)` beside each section title: it opens the page that explains where docs live
   * (the Workspace page, at "Where things live"). Without it no `(?)` is drawn.
   */
  onExplainScopes?(): void;
  /** Extra rows above the trees (the host's own). */
  children?: ReactNode;
};

type FolderTarget = { scopeKey: string; parentFolderId?: string };

/** How many docs sit under a folder, however deep. */
export function countDocs(nodes: DocTreeNodeView[]): number {
  let total = 0;
  for (const node of nodes) total += node.kind === "folder" ? countDocs(node.children) : 1;
  return total;
}

/** Where `New → Doc` files, in words: the scope of the section that lists `scopeKey`. */
function docHintFor(
  sections: DocsExplorerSectionView[],
  scopeKey: string,
  words: Localized<typeof DOCS_COPY.explorer>,
): string {
  const section = sections.find((entry) => entry.scopeKey === scopeKey && entry.kind !== "shared");
  if (section?.kind === "team") return section.teamName ?? section.title;
  if (section?.kind === "workspace") return words.workspace;
  return words.privateDraft;
}

type TreeProps = {
  nodes: DocTreeNodeView[];
  scopeKey: string;
  level: number;
  selectedDocId: string | null | undefined;
  collapsed: ReadonlySet<string>;
  toggle(id: string): void;
  onSelectDoc(docId: string): void;
  onNewDoc: DocsExplorerSidebarProps["onNewDoc"];
  onNewFolder(target: FolderTarget): void;
  /** Rows are read-only (shared docs have no folders to create in). */
  writable: boolean;
  /** Doc rows of the member's drafts are marked private. */
  drafts: boolean;
  rowActions: DocsRowActions | undefined;
  sections: DocsExplorerSectionView[];
  folders: DocFolderRef[];
  renaming: string | null;
  setRenaming(rowKey: string | null): void;
};

/** The section's raw folders; a rendered compact chain still maps back to its real rows. */
function rawFoldersOf(nodes: DocTreeNodeView[], parentId?: string): DocFolderRef[] {
  const out: DocFolderRef[] = [];
  for (const node of nodes) {
    if (node.kind !== "folder") continue;
    const chain = node.chain ?? [{ id: node.id, name: node.label }];
    let parent = parentId;
    for (const link of chain) {
      out.push({
        id: link.id,
        name: link.name,
        ...(parent === undefined ? {} : { parentFolderId: parent }),
      });
      parent = link.id;
    }
    out.push(...rawFoldersOf(node.children, node.id));
  }
  return out;
}

function useRowFocus(renaming: string | null) {
  const rows = useRef(new Map<string, HTMLElement>());
  const wanted = useRef<string | null>(null);
  useEffect(() => {
    if (wanted.current === null || renaming !== null) return;
    rows.current.get(wanted.current)?.focus();
    wanted.current = null;
  }, [renaming]);
  return {
    ref: (rowKey: string) => (element: HTMLElement | null) => {
      if (element === null) rows.current.delete(rowKey);
      else rows.current.set(rowKey, element);
    },
    refocus(rowKey: string) {
      wanted.current = rowKey;
    },
  };
}

function Tree(props: TreeProps) {
  const copy = useUiCopy().docs.explorer;
  const words = useUiCopy().docs.rows;
  const { nodes, scopeKey, folders, level, selectedDocId, collapsed, toggle, onSelectDoc } = props;
  const { rowActions, renaming, setRenaming } = props;
  const rowFocus = useRowFocus(renaming);
  const [menuRow, setMenuRow] = useState<string | null>(null);
  const menuOpen = (rowKey: string) => (open: boolean) =>
    setMenuRow((current) => (open ? rowKey : current === rowKey ? null : current));
  const indent = 8 + level * 18;
  const renameDone = (rowKey: string) => (refocus: boolean) => {
    if (refocus) rowFocus.refocus(rowKey);
    setRenaming(null);
  };
  return (
    <>
      {nodes.map((node) => {
        if (node.kind === "folder") {
          const rowKey = `folder:${node.id}`;
          const open = !collapsed.has(node.id);
          const FolderIcon = open ? FolderOpen : Folder;
          // See docs/features/docs-bank.md
          const name = node.chain?.at(-1)?.name ?? node.label;
          const entries =
            rowActions === undefined || !props.writable
              ? null
              : () =>
                  folderMenuEntries({
                    folder: node,
                    folders,
                    scopeKey,
                    actions: rowActions,
                    words,
                    onNewDoc: () => props.onNewDoc({ scopeKey, folderId: node.id }),
                    onNewFolder: () => props.onNewFolder({ scopeKey, parentFolderId: node.id }),
                    onRename: () => setRenaming(rowKey),
                  });
          const row =
            renaming === rowKey && rowActions !== undefined ? (
              <div {...stylex.props(styles.row)}>
                <div
                  {...stylex.props(
                    styles.item,
                    styles.folderItem,
                    styles.renaming,
                    styles.indent(indent),
                  )}
                >
                  <FolderIcon size={14} aria-hidden {...stylex.props(styles.icon)} />
                  <RenameField
                    initial={name}
                    label={words.renameField({ name })}
                    onRename={(next) => rowActions.onRenameFolder(node.id, next)}
                    onDone={renameDone(rowKey)}
                  />
                </div>
              </div>
            ) : (
              <div {...stylex.props(styles.row, menuRow === rowKey && styles.revealed)}>
                <button
                  ref={rowFocus.ref(rowKey)}
                  type="button"
                  aria-expanded={open}
                  {...stylex.props(styles.item, styles.folderItem, styles.indent(indent))}
                  onClick={() => toggle(node.id)}
                >
                  <FolderIcon size={14} aria-hidden {...stylex.props(styles.icon)} />
                  <span {...stylex.props(styles.label)}>{node.label}</span>
                  <span
                    aria-label={copy.folderCount({ count: countDocs(node.children) })}
                    {...stylex.props(styles.count)}
                  >
                    {countDocs(node.children)}
                  </span>
                </button>
                {props.writable ? (
                  <span {...stylex.props(styles.actions)}>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      style={styles.quietAction}
                      aria-label={copy.newFolderIn({ name: node.label })}
                      title={copy.newFolderIn({ name: node.label })}
                      onClick={() => props.onNewFolder({ scopeKey, parentFolderId: node.id })}
                    >
                      <FolderPlus size={13} aria-hidden />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      style={styles.quietAction}
                      aria-label={copy.newDocIn({ name: node.label })}
                      title={copy.newDocIn({ name: node.label })}
                      onClick={() => props.onNewDoc({ scopeKey, folderId: node.id })}
                    >
                      <FilePlus size={13} aria-hidden />
                    </Button>
                    {entries === null ? null : (
                      <RowMenuButton
                        size="icon-xs"
                        label={words.actionsFor({ name: node.label })}
                        entries={entries}
                        onOpenChange={menuOpen(rowKey)}
                      />
                    )}
                  </span>
                ) : null}
              </div>
            );
          return (
            <div key={rowKey}>
              {entries === null || renaming === rowKey ? (
                row
              ) : (
                <RowContextMenu label={words.actionsFor({ name: node.label })} entries={entries}>
                  {row}
                </RowContextMenu>
              )}
              {open ? <Tree {...props} nodes={node.children} level={level + 1} /> : null}
            </div>
          );
        }
        const rowKey = `${node.kind}:${node.id}`;
        const selected = node.id === selectedDocId;
        const title = node.label === "" ? copy.untitled : node.label;
        const icon = props.drafts ? (
          <span
            role="img"
            aria-label={copy.privateLabel}
            title={copy.privateLabel}
            {...stylex.props(styles.privateIcon)}
          >
            <FileText size={14} aria-hidden />
          </span>
        ) : (
          <FileText size={14} aria-hidden {...stylex.props(styles.icon)} />
        );
        if (renaming === rowKey && rowActions !== undefined) {
          return (
            <div key={rowKey} {...stylex.props(styles.row)}>
              <div
                {...stylex.props(
                  styles.item,
                  styles.docItem,
                  styles.renaming,
                  styles.indent(indent),
                )}
              >
                {icon}
                <span {...stylex.props(styles.key)}>{node.key}</span>
                <RenameField
                  initial={node.label}
                  label={words.renameField({ name: title })}
                  onRename={(next) => rowActions.onRenameDoc(node.id, next)}
                  onDone={renameDone(rowKey)}
                />
              </div>
            </div>
          );
        }
        const button = (
          <button
            key={rowKey}
            ref={rowFocus.ref(rowKey)}
            type="button"
            aria-current={selected ? "page" : undefined}
            {...stylex.props(
              styles.item,
              rowActions !== undefined && styles.docItem,
              selected && rowActions === undefined && styles.itemSelected,
              selected && rowActions !== undefined && styles.docSelected,
              styles.indent(indent),
            )}
            onClick={() => onSelectDoc(node.id)}
          >
            {icon}
            <span {...stylex.props(styles.key)}>{node.key}</span>
            <span {...stylex.props(styles.label, node.label === "" && styles.untitled)}>
              {title}
            </span>
            {node.kind === "shared" ? (
              <span {...stylex.props(styles.meta)}>
                {node.sourceLabel} · {node.role}
              </span>
            ) : null}
          </button>
        );
        if (rowActions === undefined) return button;
        const entries = (): MenuEntry[] => {
          const place = docPlaceIn(props.sections, node.id);
          if (place === null) return [];
          return docMenuEntries({
            docId: node.id,
            place,
            actions: rowActions,
            words,
            onOpen: () => onSelectDoc(node.id),
            onRename: () => setRenaming(rowKey),
          });
        };
        const label = words.actionsFor({ name: title });
        return (
          <RowContextMenu key={rowKey} label={label} entries={entries}>
            <div
              {...stylex.props(
                styles.row,
                selected && styles.itemSelected,
                menuRow === rowKey && styles.revealed,
              )}
            >
              {button}
              <span {...stylex.props(styles.actions)}>
                <RowMenuButton
                  size="icon-xs"
                  label={label}
                  entries={entries}
                  onOpenChange={menuOpen(rowKey)}
                />
              </span>
            </div>
          </RowContextMenu>
        );
      })}
    </>
  );
}

type SectionProps = {
  group: ExplorerGroup;
  /** The member just asked to see this empty scope: the keyboard goes to its `+`. */
  takeFocus: boolean;
  /** The keyboard is there: a section that mounts again must not take it a second time. */
  onFocusTaken(): void;
  onExplainScopes: (() => void) | undefined;
  tree: Omit<TreeProps, "nodes" | "scopeKey" | "level" | "writable" | "drafts" | "folders">;
};

function Section({ group, takeFocus, onFocusTaken, onExplainScopes, tree }: SectionProps) {
  const copy = useUiCopy().docs.explorer;
  const ref = useRef<HTMLElement>(null);
  const writable = group.kind !== "shared";
  const drafts = group.kind === "drafts";
  const count = countDocs(group.nodes);
  useEffect(() => {
    if (!takeFocus) return;
    const section = ref.current;
    const target =
      section?.querySelector<HTMLElement>("[data-section-add]") ??
      section?.querySelector<HTMLElement>("button") ??
      section;
    target?.focus();
    onFocusTaken();
  }, [takeFocus]);
  return (
    <section ref={ref} tabIndex={-1} aria-label={group.caption} {...stylex.props(styles.section)}>
      <div {...stylex.props(styles.sectionHead)}>
        <span title={group.tip} {...stylex.props(styles.caption, drafts && styles.captionPrivate)}>
          {group.caption}
        </span>
        {count > 0 ? <span {...stylex.props(styles.count)}>{count}</span> : null}
        <span {...stylex.props(styles.spacer)} />
        <span {...stylex.props(styles.actions)}>
          {onExplainScopes === undefined ? null : (
            <Button
              size="icon-xs"
              variant="ghost"
              style={styles.quietAction}
              title={group.tip}
              aria-label={copy.whatIs({ name: group.name })}
              onClick={onExplainScopes}
            >
              <CircleHelp size={12} aria-hidden />
            </Button>
          )}
          {writable ? (
            <>
              <Button
                size="icon-xs"
                variant="ghost"
                style={styles.quietAction}
                aria-label={copy.newFolderIn({ name: group.name })}
                title={copy.newFolderIn({ name: group.name })}
                onClick={() => tree.onNewFolder({ scopeKey: group.scopeKey })}
              >
                <FolderPlus size={13} aria-hidden />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                style={styles.quietAction}
                data-section-add=""
                aria-label={copy.newDocIn({ name: group.name })}
                title={copy.newDocIn({ name: group.name })}
                onClick={() => tree.onNewDoc({ scopeKey: group.scopeKey })}
              >
                <FilePlus size={13} aria-hidden />
              </Button>
            </>
          ) : null}
        </span>
      </div>
      {group.nodes.length === 0 ? (
        <p {...stylex.props(styles.empty)}>
          {drafts ? copy.draftsEmpty : writable ? copy.noDocs : copy.nothingShared}
        </p>
      ) : (
        <Tree
          {...tree}
          nodes={group.nodes}
          folders={group.folders ?? rawFoldersOf(group.nodes)}
          scopeKey={group.scopeKey}
          level={0}
          writable={writable}
          drafts={drafts}
        />
      )}
    </section>
  );
}

/**
 * The Docs Explorer that replaces the global sidebar inside Docs: one header (`Docs`, sort and
 * view options, `New`), a button that opens the palette, and the trees (`Private`, one per team,
 * `Workspace`, `Shared with me`). Empty scopes fold into one quiet line. It does no I/O: the host
 * passes the trees and handles every action. A new folder is named in an in-app dialog.
 */
export function DocsExplorerSidebar({
  sections,
  selectedDocId,
  onGoHome,
  compact,
  canCompact,
  onCompactChange,
  sort,
  onSortChange,
  inPanel = false,
  backHref,
  onBack,
  inboxCount = 0,
  agentsCount = 0,
  onOpenInbox,
  onOpenAgents,
  onOpenSearch,
  searchKeys,
  onOpenTable,
  onSelectDoc,
  newDocScopeKey,
  onNewDoc,
  onCreateFolder,
  rowActions,
  onImport,
  onExplainScopes,
  children,
}: DocsExplorerSidebarProps) {
  const copy = useUiCopy().docs.explorer;
  const ownWidth = useSidebarWidth("docs");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  // Empty scopes the member asked to see, for this session.
  const [revealed, setRevealed] = useState<ReadonlySet<string>>(new Set());
  const [justRevealed, setJustRevealed] = useState<string | null>(null);
  const [folderTarget, setFolderTarget] = useState<FolderTarget | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const groups = useMemo(() => arrangeExplorerSections(sections, copy), [sections, copy]);
  const shown = groups.filter(
    (group) => group.kind === "drafts" || group.nodes.length > 0 || revealed.has(group.id),
  );
  const hidden = groups.filter((group) => !shown.includes(group));
  const line = emptyScopesLine(
    hidden.map((group) => group.name),
    copy,
  );
  // `New → Folder` files in a team (the open team's, on a team's Docs), else in the member's own
  // drafts: only an admin may create in `Workspace`, which has its own button.
  const firstWritable =
    sections.find((section) => section.kind === "team") ??
    sections.find((section) => section.kind === "drafts") ??
    sections.find((section) => section.kind === "workspace");
  // A doc the member opens or just created is never hidden in a folder they had collapsed.
  const openedPath = useMemo(
    () =>
      selectedDocId == null
        ? ""
        : sections
            .flatMap((section) => folderIdsAbove(section.nodes, selectedDocId))
            .join("\u0000"),
    [sections, selectedDocId],
  );
  useEffect(() => {
    if (openedPath === "") return;
    const ids = openedPath.split("\u0000");
    setCollapsed((current) => {
      if (!ids.some((id) => current.has(id))) return current;
      const next = new Set(current);
      for (const id of ids) next.delete(id);
      return next;
    });
  }, [openedPath]);

  return (
    <nav
      aria-label={copy.explorer}
      {...stylex.props(styles.nav, inPanel && styles.inPanel)}
      style={inPanel ? undefined : { width: ownWidth }}
    >
      {inPanel ? null : (
        <a
          href={backHref ?? "/"}
          {...stylex.props(styles.back)}
          onClick={(event) => {
            if (onBack === undefined) return;
            event.preventDefault();
            onBack();
          }}
        >
          <ArrowLeft size={12} aria-hidden {...stylex.props(styles.backIcon)} />
          {copy.workspaceBack}
        </a>
      )}
      <DocsExplorerHeader
        {...(onGoHome === undefined ? {} : { onGoHome })}
        sort={sort}
        onSortChange={onSortChange}
        compact={compact}
        canCompact={canCompact}
        onCompactChange={onCompactChange}
        {...(newDocScopeKey === undefined
          ? {}
          : { docHint: docHintFor(sections, newDocScopeKey, copy) })}
        onNewDoc={() => {
          if (newDocScopeKey !== undefined) onNewDoc({ scopeKey: newDocScopeKey });
        }}
        {...(firstWritable === undefined
          ? {}
          : { onNewFolder: () => setFolderTarget({ scopeKey: firstWritable.scopeKey }) })}
        {...(onImport === undefined ? {} : { onImport })}
      />
      {onOpenSearch === undefined ? null : (
        <button
          type="button"
          aria-label={copy.searchDocs}
          {...stylex.props(styles.search)}
          onClick={onOpenSearch}
        >
          <Search size={13} aria-hidden />
          <span {...stylex.props(styles.searchLabel)}>{copy.searchDocs}</span>
          {searchKeys === undefined || searchKeys === null ? null : (
            <kbd {...stylex.props(styles.keys)}>{searchKeys}</kbd>
          )}
        </button>
      )}
      {inboxCount > 0 || agentsCount > 0 ? (
        <div {...stylex.props(styles.badges)}>
          {inboxCount > 0 ? (
            <button
              type="button"
              aria-label={copy.inboxAria({ count: inboxCount })}
              {...stylex.props(styles.badge)}
              onClick={onOpenInbox}
            >
              {copy.inbox({ count: inboxCount })}
            </button>
          ) : null}
          {agentsCount > 0 ? (
            <button
              type="button"
              aria-label={copy.agentsAria({ count: agentsCount })}
              {...stylex.props(styles.badge)}
              onClick={onOpenAgents}
            >
              {copy.agents({ count: agentsCount })}
            </button>
          ) : null}
        </div>
      ) : null}
      {children}
      <div {...stylex.props(styles.body)}>
        {shown.map((group) => (
          <Section
            key={group.id}
            group={group}
            takeFocus={justRevealed === group.id}
            onFocusTaken={() => setJustRevealed(null)}
            onExplainScopes={onExplainScopes}
            tree={{
              selectedDocId,
              collapsed,
              toggle,
              onSelectDoc,
              onNewDoc,
              onNewFolder: setFolderTarget,
              rowActions,
              sections,
              renaming,
              setRenaming,
            }}
          />
        ))}
        {hidden.length === 0 ? null : (
          <p data-testid="empty-scopes" {...stylex.props(styles.quiet)}>
            {hidden.map((group, index) => (
              <span key={group.id}>
                {line.join[index]}
                <button
                  type="button"
                  aria-label={copy.show({ name: group.name })}
                  {...stylex.props(styles.quietName)}
                  onClick={() => {
                    setRevealed((current) => new Set(current).add(group.id));
                    setJustRevealed(group.id);
                  }}
                >
                  {group.name}
                </button>
              </span>
            ))}
            {line.tail}
          </p>
        )}
      </div>
      {onOpenTable === undefined ? null : (
        <div {...stylex.props(styles.footer)}>
          <Button size="xs" variant="ghost" style={styles.tableLink} onClick={onOpenTable}>
            {copy.allAsTable}
          </Button>
        </div>
      )}
      <NewFolderDialog
        open={folderTarget !== null}
        onOpenChange={(open) => {
          if (!open) setFolderTarget(null);
        }}
        onCreate={(name) => {
          if (folderTarget !== null) onCreateFolder(folderTarget, name);
        }}
      />
      {inPanel ? null : <SidebarResizeHandle id="docs" label={copy.resize} />}
    </nav>
  );
}
