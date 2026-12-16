import * as stylex from "@stylexjs/stylex";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";

const styles = stylex.create({
  nav: {
    backgroundColor: v5.side,
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 256px",
    flexDirection: "column",
    gap: "6px",
    maxWidth: "256px",
    minWidth: 0,
    overflow: "hidden",
    paddingBlock: "10px",
    paddingInline: "8px",
    width: "256px",
  },
  top: { alignItems: "center", display: "flex", gap: "6px", justifyContent: "space-between" },
  back: {
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12.5px",
    paddingBlock: "5px",
    paddingInline: "8px",
    textDecoration: "none",
  },
  untitled: { color: v5.ink3 },
  badges: { alignItems: "center", display: "flex", gap: "4px" },
  badge: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    paddingBlock: "1px",
    paddingInline: "7px",
  },
  searchButton: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink3,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: "12.5px",
    justifyContent: "space-between",
    minHeight: "28px",
    paddingInline: "8px",
    textAlign: "left",
    width: "100%",
  },
  filter: {
    backgroundColor: "transparent",
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    flex: "1 1 auto",
    fontFamily: "inherit",
    fontSize: "12.5px",
    minHeight: "28px",
    minWidth: 0,
    paddingInline: "8px",
  },
  tools: { alignItems: "center", display: "flex", gap: "4px" },
  toggle: {
    backgroundColor: "transparent",
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    minHeight: "28px",
    paddingInline: "7px",
  },
  toggleOn: { backgroundColor: v5.hov, color: v5.ink },
  body: {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    gap: "10px",
    overflowY: "auto",
  },
  sectionHead: {
    alignItems: "center",
    display: "flex",
    justifyContent: "space-between",
    paddingBlock: "4px",
    paddingInline: "8px",
  },
  sectionTitle: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
  },
  row: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: "13px",
    gap: "6px",
    minHeight: "26px",
    paddingBlock: 0,
    paddingRight: "8px",
    textAlign: "left",
    width: "100%",
  },
  rowSelected: { backgroundColor: v5.hov, color: v5.ink, fontWeight: 500 },
  label: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  meta: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "10.5px" },
  empty: { color: v5.ink3, fontSize: "12px", paddingBlock: "2px", paddingInline: "10px" },
  accent: { color: v5Accent.acc },
});

/** A doc row of a tree. Structural: the domain's `TreeNode` is assignable to it. */
export type DocTreeNodeView =
  | { kind: "folder"; id: string; label: string; children: DocTreeNodeView[] }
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

export type DocsExplorerSectionView = {
  kind: "workspace" | "team" | "shared" | "drafts";
  /** The uppercase label: `WORKSPACE`, a team key, `SHARED WITH <KEY>`, `MY DRAFTS`. */
  title: string;
  scopeKey: string;
  nodes: DocTreeNodeView[];
};

export type DocsExplorerSidebarProps = {
  sections: DocsExplorerSectionView[];
  selectedDocId?: string | null;
  filter: string;
  onFilterChange(value: string): void;
  /** `a/b`: folders with one folder child shown as one row. */
  compact: boolean;
  onCompactChange(value: boolean): void;
  /** Where `← Workspace` goes. */
  backHref: string;
  onBack?(): void;
  /** Discrete activity counts; hidden at zero. */
  inboxCount?: number;
  agentsCount?: number;
  onOpenInbox?(): void;
  onOpenAgents?(): void;
  /** The Search docs button: the host opens its doc search. ⌘K belongs to the command menu. */
  onOpenSearch?(): void;
  onSelectDoc(docId: string): void;
  /**
   * The scope the top `+ Doc` button files into (the header's `New doc` and `C` use the same one).
   * Absent, it is the open team's section, else the member's drafts, else the workspace.
   */
  newDocScopeKey?: string;
  /** `+ Doc` in a section (`folderId` absent) or on a folder row. */
  onNewDoc(target: { scopeKey: string; folderId?: string }): void;
  /** `+ Folder` in a section or inside a folder. */
  onNewFolder(target: { scopeKey: string; parentFolderId?: string }): void;
  /** Opens the `.md` import. Optional: without it the `Import` button is not drawn. */
  onImport?(): void;
  /** Extra rows above the trees (the host's own). */
  children?: ReactNode;
};

type TreeProps = {
  nodes: DocTreeNodeView[];
  scopeKey: string;
  level: number;
  selectedDocId: string | null | undefined;
  collapsed: ReadonlySet<string>;
  toggle(id: string): void;
  onSelectDoc(docId: string): void;
  onNewDoc: DocsExplorerSidebarProps["onNewDoc"];
  onNewFolder: DocsExplorerSidebarProps["onNewFolder"];
  /** Rows are read-only (shared docs have no folders to create in). */
  writable: boolean;
};

function Tree(props: TreeProps) {
  const { nodes, scopeKey, level, selectedDocId, collapsed, toggle, onSelectDoc } = props;
  return (
    <>
      {nodes.map((node) => {
        const indent = { paddingLeft: `${10 + level * 14}px` };
        if (node.kind === "folder") {
          const open = !collapsed.has(node.id);
          return (
            <div key={`folder:${node.id}`}>
              <div {...stylex.props(styles.tools)}>
                <button
                  type="button"
                  aria-expanded={open}
                  {...stylex.props(styles.row)}
                  style={indent}
                  onClick={() => toggle(node.id)}
                >
                  <span aria-hidden>{open ? "▾" : "▸"}</span>
                  <span {...stylex.props(styles.label)}>{node.label}</span>
                </button>
                {props.writable ? (
                  <>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`New doc in ${node.label}`}
                      onClick={() => props.onNewDoc({ scopeKey, folderId: node.id })}
                    >
                      +
                    </Button>
                  </>
                ) : null}
              </div>
              {open ? <Tree {...props} nodes={node.children} level={level + 1} /> : null}
            </div>
          );
        }
        const selected = node.id === selectedDocId;
        return (
          <button
            key={`${node.kind}:${node.id}`}
            type="button"
            aria-current={selected ? "page" : undefined}
            {...stylex.props(styles.row, selected && styles.rowSelected)}
            style={indent}
            onClick={() => onSelectDoc(node.id)}
          >
            <span aria-hidden>{node.icon ?? "▫"}</span>
            <span {...stylex.props(styles.label, node.label === "" && styles.untitled)}>
              {node.label === "" ? "Untitled" : node.label}
            </span>
            {node.kind === "shared" ? (
              <span {...stylex.props(styles.meta)}>
                {node.sourceLabel} · {node.role}
              </span>
            ) : (
              <span {...stylex.props(styles.meta)}>{node.key}</span>
            )}
          </button>
        );
      })}
    </>
  );
}

/**
 * The single 256 px Docs Explorer that replaces the global sidebar inside Docs: `← Workspace`,
 * Inbox and Agents badges, Search docs, a filter, the `a/b` toggle, `+ Folder`, `+ Doc` and the four
 * trees (`WORKSPACE`, one per team, `SHARED WITH <TEAM>`, `MY DRAFTS`). It does no I/O: the host
 * passes the trees and handles every action.
 */
export function DocsExplorerSidebar({
  sections,
  selectedDocId,
  filter,
  onFilterChange,
  compact,
  onCompactChange,
  backHref,
  onBack,
  inboxCount = 0,
  agentsCount = 0,
  onOpenInbox,
  onOpenAgents,
  onOpenSearch,
  onSelectDoc,
  newDocScopeKey,
  onNewDoc,
  onNewFolder,
  onImport,
  children,
}: DocsExplorerSidebarProps) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const filtering = filter.trim() !== "";
  // The top buttons create in a team (the open team's, on a team's Docs), else in the member's own
  // drafts: only an admin may create in `WORKSPACE`, which has its own buttons.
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
    <nav aria-label="Docs explorer" {...stylex.props(styles.nav)}>
      <div {...stylex.props(styles.top)}>
        <a
          href={backHref}
          {...stylex.props(styles.back)}
          onClick={(event) => {
            if (onBack === undefined) return;
            event.preventDefault();
            onBack();
          }}
        >
          ← Workspace
        </a>
        <div {...stylex.props(styles.badges)}>
          {inboxCount > 0 ? (
            <button
              type="button"
              aria-label={`Inbox, ${inboxCount} unread`}
              {...stylex.props(styles.badge)}
              onClick={onOpenInbox}
            >
              Inbox {inboxCount}
            </button>
          ) : null}
          {agentsCount > 0 ? (
            <button
              type="button"
              aria-label={`Agents, ${agentsCount} active`}
              {...stylex.props(styles.badge)}
              onClick={onOpenAgents}
            >
              Agents {agentsCount}
            </button>
          ) : null}
        </div>
      </div>
      <button
        type="button"
        aria-label="Search docs"
        {...stylex.props(styles.searchButton)}
        onClick={onOpenSearch}
      >
        <span>Search docs</span>
      </button>
      <div {...stylex.props(styles.tools)}>
        <input
          type="search"
          aria-label="Filter docs"
          placeholder="Filter"
          value={filter}
          onChange={(event) => onFilterChange(event.target.value)}
          {...stylex.props(styles.filter)}
        />
        <button
          type="button"
          aria-pressed={compact}
          aria-label="Compact single-child folders"
          title="Compact single-child folders (a/b)"
          {...stylex.props(styles.toggle, compact && styles.toggleOn)}
          onClick={() => onCompactChange(!compact)}
        >
          a/b
        </button>
      </div>
      <div {...stylex.props(styles.tools)}>
        <Button
          size="xs"
          variant="outline"
          disabled={firstWritable === undefined}
          onClick={() => firstWritable && onNewFolder({ scopeKey: firstWritable.scopeKey })}
        >
          + Folder
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={newDocScopeKey === undefined && firstWritable === undefined}
          onClick={() => {
            const scopeKey = newDocScopeKey ?? firstWritable?.scopeKey;
            if (scopeKey !== undefined) onNewDoc({ scopeKey });
          }}
        >
          + Doc
        </Button>
        {onImport === undefined ? null : (
          <Button size="xs" variant="outline" onClick={onImport}>
            Import
          </Button>
        )}
      </div>
      {children}
      <div {...stylex.props(styles.body)}>
        {sections.map((section) => {
          const writable = section.kind !== "shared";
          return (
            <section key={`${section.kind}:${section.scopeKey}`} aria-label={section.title}>
              <div {...stylex.props(styles.sectionHead)}>
                <span {...stylex.props(styles.sectionTitle)}>{section.title}</span>
                {writable ? (
                  <span {...stylex.props(styles.tools)}>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`New folder in ${section.title}`}
                      onClick={() => onNewFolder({ scopeKey: section.scopeKey })}
                    >
                      ▤
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`New doc in ${section.title}`}
                      onClick={() => onNewDoc({ scopeKey: section.scopeKey })}
                    >
                      +
                    </Button>
                  </span>
                ) : null}
              </div>
              {section.nodes.length === 0 ? (
                <p {...stylex.props(styles.empty)}>
                  {filtering
                    ? "No matches."
                    : section.kind === "shared"
                      ? "Nothing shared."
                      : "No docs yet."}
                </p>
              ) : (
                <Tree
                  nodes={section.nodes}
                  scopeKey={section.scopeKey}
                  level={0}
                  selectedDocId={selectedDocId}
                  collapsed={collapsed}
                  toggle={toggle}
                  onSelectDoc={onSelectDoc}
                  onNewDoc={onNewDoc}
                  onNewFolder={onNewFolder}
                  writable={writable}
                />
              )}
            </section>
          );
        })}
      </div>
    </nav>
  );
}
