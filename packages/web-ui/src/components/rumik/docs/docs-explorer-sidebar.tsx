import * as stylex from "@stylexjs/stylex";
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  ListCollapse,
  Lock,
  Search,
  CircleHelp,
} from "lucide-react";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { useSidebarWidth } from "../../../lib/sidebar-width-preferences";
import { Button } from "../../ui/button";
import { SidebarResizeHandle } from "../sidebar-resize-handle";
import { NewFolderDialog } from "./new-folder-dialog";

const styles = stylex.create({
  nav: {
    backgroundColor: v5.side,
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 auto",
    flexDirection: "column",
    gap: "6px",
    minWidth: 0,
    overflow: "hidden",
    paddingBlock: "10px",
    paddingInline: "8px",
    position: "relative",
  },
  // Inside the shared panel: the panel owns the width and the resize edge, the explorer fills it.
  inPanel: { flex: "1 1 auto", minHeight: 0, width: "100%" },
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
  searchRow: { alignItems: "center", display: "flex", gap: "4px" },
  searchField: {
    alignItems: "center",
    backgroundColor: v5.bg,
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink3,
    display: "flex",
    flex: "1 1 auto",
    gap: "7px",
    minHeight: "30px",
    minWidth: 0,
    paddingInline: "8px",
  },
  filter: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    flex: "1 1 auto",
    fontFamily: "inherit",
    fontSize: "12.5px",
    minWidth: 0,
    outline: "none",
    padding: 0,
  },
  iconButton: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    height: "30px",
    justifyContent: "center",
    padding: 0,
    width: "30px",
  },
  headline: { alignItems: "baseline", display: "flex", gap: "8px", paddingInline: "8px" },
  headlineTitle: { color: v5.ink, fontSize: "15px", fontWeight: 600, letterSpacing: "-0.01em" },
  pills: { display: "flex", flexWrap: "wrap", gap: "1px", paddingTop: "2px" },
  pill: {
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "11px",
    paddingBlock: "3px",
    paddingInline: "6px",
  },
  pillOn: { backgroundColor: v5.hov, color: v5.ink, fontWeight: 500 },
  pillCount: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "10px", marginLeft: "5px" },
  tools: { alignItems: "center", display: "flex", gap: "4px" },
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
  sectionTag: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "10.5px" },
  key: { color: v5.ink3, flex: "none", fontFamily: v5.fontMono, fontSize: "10.5px" },
  icon: { color: v5.ink3, flex: "none" },
  privateBadge: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "inline-flex",
    flex: "none",
    fontSize: "10.5px",
    gap: "3px",
    paddingBlock: "0px",
    paddingInline: "6px",
  },
  count: { color: v5.ink3, flex: "none", fontFamily: v5.fontMono, fontSize: "11px" },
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
  /** The uppercase label: `WORKSPACE`, a team key, `SHARED WITH <KEY>`, `PRIVATE`. */
  title: string;
  scopeKey: string;
  /** The team's name, on a team section and on a shared section (the grantee team). */
  teamName?: string;
  nodes: DocTreeNodeView[];
};

export type DocsExplorerSidebarProps = {
  sections: DocsExplorerSectionView[];
  selectedDocId?: string | null;
  /** The heading line: `Docs`, with the workspace name and doc count beside it when known. */
  headline?: { title?: string; detail?: string };
  filter: string;
  onFilterChange(value: string): void;
  /** Folders whose only child is a folder shown as one `a/b` row. */
  compact: boolean;
  /** The tree has such a chain to join; without one the toggle is not drawn. */
  canCompact: boolean;
  onCompactChange(value: boolean): void;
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
  onSelectDoc(docId: string): void;
  /**
   * The scope the top `+ Doc` button files into (the header's `New doc` and `C` use the same one).
   * Absent, it is the open team's section, else the member's drafts, else the workspace.
   */
  newDocScopeKey?: string;
  /** `+ Doc` in a section (`folderId` absent) or on a folder row. */
  onNewDoc(target: { scopeKey: string; folderId?: string }): void;
  /**
   * A folder was named in the in-app dialog (Enter confirms, Esc cancels). `parentFolderId` is set
   * for a folder created inside a folder.
   */
  onCreateFolder(target: { scopeKey: string; parentFolderId?: string }, name: string): void;
  /** Opens the `.md` import. Optional: without it the `Import` button is not drawn. */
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

const SCOPE_TAGS: Record<DocsExplorerSectionView["kind"], string> = {
  workspace: "workspace",
  team: "team",
  shared: "grants",
  drafts: "private",
};

/** Who can see the docs of a section: the tooltip of its chip and of its header. */
function scopeTip(section: DocsExplorerSectionView): string {
  const team = section.teamName ?? section.title;
  if (section.kind === "workspace") return "Visible to everyone in the workspace";
  if (section.kind === "team") return `Visible to team ${team}`;
  if (section.kind === "shared") return `Shared with ${team} by other teams`;
  return "Only you";
}

/** `A`, `A and B`, `A, B and C`. */
function listNames(names: string[]): string {
  if (names.length <= 1) return names.join("");
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}

type ScopePill = { id: string; label: string; count: number; tip?: string };

/**
 * The scope chips, in section order. Each shows the docs it reveals; the shared sections are one
 * chip (its tip names every team that shares into this one).
 */
function scopePills(sections: DocsExplorerSectionView[]): ScopePill[] {
  const pills: ScopePill[] = [
    {
      id: "all",
      label: "All",
      count: sections.reduce((total, section) => total + countDocs(section.nodes), 0),
    },
  ];
  for (const section of sections) {
    if (section.kind === "shared") {
      if (pills.some((pill) => pill.id === "shared")) continue;
      const shared = sections.filter((entry) => entry.kind === "shared");
      pills.push({
        id: "shared",
        label: "Shared",
        count: shared.reduce((total, entry) => total + countDocs(entry.nodes), 0),
        tip: `Shared with ${listNames(shared.map((entry) => entry.teamName ?? entry.title))} by other teams`,
      });
      continue;
    }
    const label =
      section.kind === "workspace"
        ? "Workspace"
        : section.kind === "team"
          ? section.title
          : "Private";
    pills.push({
      id: sectionId(section),
      label,
      count: countDocs(section.nodes),
      tip: scopeTip(section),
    });
  }
  return pills;
}

function sectionId(section: DocsExplorerSectionView): string {
  return section.kind === "team" || section.kind === "workspace"
    ? `${section.kind}:${section.scopeKey}`
    : section.kind;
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
  /** Doc rows of the member's drafts carry a Private badge. */
  drafts: boolean;
};

function Tree(props: TreeProps) {
  const { nodes, scopeKey, level, selectedDocId, collapsed, toggle, onSelectDoc } = props;
  return (
    <>
      {nodes.map((node) => {
        const indent = { paddingLeft: `${8 + level * 14}px` };
        if (node.kind === "folder") {
          const open = !collapsed.has(node.id);
          const FolderIcon = open ? FolderOpen : Folder;
          const Chevron = open ? ChevronDown : ChevronRight;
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
                  <Chevron size={11} aria-hidden {...stylex.props(styles.icon)} />
                  <FolderIcon size={14} aria-hidden {...stylex.props(styles.icon)} />
                  <span {...stylex.props(styles.label)}>{node.label}</span>
                  <span
                    aria-label={`${countDocs(node.children)} docs`}
                    {...stylex.props(styles.count)}
                  >
                    {countDocs(node.children)}
                  </span>
                </button>
                {props.writable ? (
                  <>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`New folder in ${node.label}`}
                      onClick={() => props.onNewFolder({ scopeKey, parentFolderId: node.id })}
                    >
                      <FolderPlus size={13} aria-hidden />
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`New doc in ${node.label}`}
                      onClick={() => props.onNewDoc({ scopeKey, folderId: node.id })}
                    >
                      <FilePlus size={13} aria-hidden />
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
            style={{ ...indent, paddingLeft: `${8 + level * 14 + 11}px` }}
            onClick={() => onSelectDoc(node.id)}
          >
            <FileText size={14} aria-hidden {...stylex.props(styles.icon)} />
            <span {...stylex.props(styles.key)}>{node.key}</span>
            <span {...stylex.props(styles.label, node.label === "" && styles.untitled)}>
              {node.label === "" ? "Untitled" : node.label}
            </span>
            {props.drafts ? (
              <span {...stylex.props(styles.privateBadge)}>
                <Lock size={10} aria-hidden />
                Private
              </span>
            ) : null}
            {node.kind === "shared" ? (
              <span {...stylex.props(styles.meta)}>
                {node.sourceLabel} · {node.role}
              </span>
            ) : null}
          </button>
        );
      })}
    </>
  );
}

/**
 * The single 256 px Docs Explorer that replaces the global sidebar inside Docs: `← Workspace`,
 * Inbox and Agents badges, a search field, the toggle that joins single-folder paths, `Folder` and `Doc` buttons, scope
 * pills and the trees (`WORKSPACE`, one per team, `SHARED WITH <TEAM>`, `PRIVATE`), each with its
 * scope tag. It does no I/O: the host passes the trees and handles every action. A new folder is
 * named in an in-app dialog.
 */
export function DocsExplorerSidebar({
  sections,
  selectedDocId,
  headline,
  filter,
  onFilterChange,
  compact,
  canCompact,
  onCompactChange,
  inPanel = false,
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
  onCreateFolder,
  onImport,
  onExplainScopes,
  children,
}: DocsExplorerSidebarProps) {
  const ownWidth = useSidebarWidth("docs");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [scope, setScope] = useState("all");
  const [folderTarget, setFolderTarget] = useState<FolderTarget | null>(null);
  const toggle = (id: string) =>
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const filtering = filter.trim() !== "";
  const pills = useMemo(() => scopePills(sections), [sections]);
  // A pill whose section is gone (another team) falls back to All.
  const activeScope = pills.some((pill) => pill.id === scope) ? scope : "all";
  const visible = sections.filter(
    (section) =>
      activeScope === "all" || sectionId(section) === activeScope || activeScope === section.kind,
  );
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
    <nav
      aria-label="Docs explorer"
      {...stylex.props(styles.nav, inPanel && styles.inPanel)}
      style={inPanel ? undefined : { width: ownWidth }}
    >
      <div {...stylex.props(styles.top)}>
        {inPanel ? (
          <span />
        ) : (
          <a
            href={backHref ?? "/"}
            {...stylex.props(styles.back)}
            onClick={(event) => {
              if (onBack === undefined) return;
              event.preventDefault();
              onBack();
            }}
          >
            <ArrowLeft size={12} aria-hidden style={{ marginRight: 4, verticalAlign: "-1px" }} />
            Workspace
          </a>
        )}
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
      {/* In the panel the area title already says "Docs": only the scope and count remain. */}
      {inPanel && headline?.detail === undefined ? null : (
        <div {...stylex.props(styles.headline)}>
          {inPanel ? null : (
            <span {...stylex.props(styles.headlineTitle)}>{headline?.title ?? "Docs"}</span>
          )}
          {headline?.detail === undefined ? null : (
            <span {...stylex.props(styles.meta)}>{headline.detail}</span>
          )}
        </div>
      )}
      <div {...stylex.props(styles.searchRow)}>
        <label {...stylex.props(styles.searchField)}>
          <Search size={13} aria-hidden />
          <input
            type="search"
            aria-label="Filter docs"
            placeholder="Filter docs…"
            value={filter}
            onChange={(event) => onFilterChange(event.target.value)}
            {...stylex.props(styles.filter)}
          />
        </label>
        {onOpenSearch === undefined ? null : (
          <button
            type="button"
            aria-label="Search docs"
            title="Search docs"
            {...stylex.props(styles.iconButton)}
            onClick={onOpenSearch}
          >
            <Search size={13} aria-hidden />
          </button>
        )}
        {canCompact ? (
          <button
            type="button"
            aria-pressed={compact}
            aria-label={compact ? "Show every folder" : "Join single-folder paths"}
            title={compact ? "Show every folder" : "Join single-folder paths"}
            {...stylex.props(styles.iconButton, compact && styles.toggleOn)}
            onClick={() => onCompactChange(!compact)}
          >
            <ListCollapse size={13} aria-hidden />
          </button>
        ) : null}
      </div>
      <div {...stylex.props(styles.tools)}>
        <Button
          size="xs"
          variant="outline"
          disabled={firstWritable === undefined}
          onClick={() => firstWritable && setFolderTarget({ scopeKey: firstWritable.scopeKey })}
        >
          <FolderPlus size={12} aria-hidden />
          Folder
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
          <FilePlus size={12} aria-hidden />
          Doc
        </Button>
        {onImport === undefined ? null : (
          <Button size="xs" variant="outline" onClick={onImport}>
            Import
          </Button>
        )}
      </div>
      {pills.length > 2 ? (
        <div role="tablist" aria-label="Scope" {...stylex.props(styles.pills)}>
          {pills.map((pill) => (
            <button
              key={pill.id}
              type="button"
              role="tab"
              aria-selected={activeScope === pill.id}
              title={pill.tip}
              {...stylex.props(styles.pill, activeScope === pill.id && styles.pillOn)}
              onClick={() => setScope(pill.id)}
            >
              {pill.label}
              <span aria-hidden {...stylex.props(styles.pillCount)}>
                {pill.count}
              </span>
            </button>
          ))}
        </div>
      ) : null}
      {children}
      <div {...stylex.props(styles.body)}>
        {visible.map((section) => {
          const writable = section.kind !== "shared";
          const tip = scopeTip(section);
          return (
            <section key={`${section.kind}:${section.scopeKey}`} aria-label={section.title}>
              <div {...stylex.props(styles.sectionHead)}>
                <span title={tip} {...stylex.props(styles.sectionTitle)}>
                  {section.title}
                  {onExplainScopes === undefined ? null : (
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      title={tip}
                      aria-label={`What is ${section.title}?`}
                      onClick={onExplainScopes}
                    >
                      <CircleHelp size={12} aria-hidden />
                    </Button>
                  )}
                </span>
                <span {...stylex.props(styles.tools)}>
                  {writable ? (
                    <>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`New folder in ${section.title}`}
                        onClick={() => setFolderTarget({ scopeKey: section.scopeKey })}
                      >
                        <FolderPlus size={13} aria-hidden />
                      </Button>
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={`New doc in ${section.title}`}
                        onClick={() => onNewDoc({ scopeKey: section.scopeKey })}
                      >
                        <FilePlus size={13} aria-hidden />
                      </Button>
                    </>
                  ) : null}
                  <span title={tip} {...stylex.props(styles.sectionTag)}>
                    {SCOPE_TAGS[section.kind]}
                  </span>
                </span>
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
                  onNewFolder={setFolderTarget}
                  writable={writable}
                  drafts={section.kind === "drafts"}
                />
              )}
            </section>
          );
        })}
      </div>
      <NewFolderDialog
        open={folderTarget !== null}
        onOpenChange={(open) => {
          if (!open) setFolderTarget(null);
        }}
        onCreate={(name) => {
          if (folderTarget !== null) onCreateFolder(folderTarget, name);
        }}
      />
      {inPanel ? null : <SidebarResizeHandle id="docs" label="Resize docs explorer" />}
    </nav>
  );
}
