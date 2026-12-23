import * as stylex from "@stylexjs/stylex";
import { Plus, Search, Upload } from "lucide-react";
import { useId } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { docKey, recentDocs, type DocRow, type ExplorerSection } from "@rumik/domain/docs";
import { Button } from "../../ui/button";
import { formatLastSynced } from "../sync-footer";
import { docsInScopes } from "./use-docs-editor-menus";

const styles = stylex.create({
  scroller: { height: "100%", overflowY: "auto" },
  page: {
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    marginInline: "auto",
    maxWidth: "600px",
    paddingBlock: "clamp(24px, 8vh, 72px) 32px",
    paddingInline: "20px",
  },
  loading: { color: v5.ink3, fontSize: "13px", margin: 0, padding: "20px" },
  title: { color: v5.ink, fontSize: "20px", fontWeight: 600, margin: 0 },
  text: { color: v5.ink2, fontSize: "13px", lineHeight: "20px", margin: 0 },
  quiet: { color: v5.ink3, fontSize: "12px", margin: 0 },
  actions: { display: "flex", flexWrap: "wrap", gap: "8px" },
  recent: { display: "flex", flexDirection: "column", gap: "4px", marginBlockStart: "14px" },
  heading: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    fontWeight: 500,
    letterSpacing: "0.08em",
    margin: 0,
    paddingInline: "8px",
    textTransform: "uppercase",
  },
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
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: "6px",
    borderWidth: 0,
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexWrap: "wrap",
    fontFamily: "inherit",
    fontSize: "13px",
    columnGap: "10px",
    minHeight: "34px",
    outlineColor: v5.ink3,
    outlineOffset: "-2px",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "2px",
    paddingBlock: "4px",
    paddingInline: "8px",
    textAlign: "start",
    width: "100%",
  },
  label: {
    flex: "1 1 180px",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  untitled: { color: v5.ink3 },
  // One group, so a narrow row moves the key, scope and time to the next line together.
  meta: {
    color: v5.ink3,
    columnGap: "10px",
    display: "flex",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "11px",
    whiteSpace: "nowrap",
  },
});

/** The slice of `useDocsExplorer` (`@rumik/sync-react`) the view reads. */
export type DocsLandingExplorer =
  | { state: "syncing" }
  | {
      state: "ready";
      sections: ExplorerSection[];
      docs: DocRow[];
      teams: readonly { id: string; name: string }[];
    };

export type DocsLandingProps = {
  explorer: DocsLandingExplorer;
  offline: boolean;
  onNewDoc(): void;
  onImport(): void;
  onSearch(): void;
  onOpen(docId: string): void;
  /** How the host writes the New menu's shortcut (`N`, `⌘N`); `null` when it has none. */
  newMenuKeys?: string | null;
  /** How the host writes Cmd+K. */
  commandMenuKeys?: string | null;
  /** Test seam for the relative times. */
  now?: number;
};

function scopeLabel(scopeKey: string, teams: readonly { id: string; name: string }[]): string {
  if (scopeKey === "ws") return "Workspace";
  if (scopeKey.startsWith("user:")) return "Private";
  return teams.find((team) => `team:${team.id}` === scopeKey)?.name ?? "Team";
}

/**
 * What Docs shows while no doc is open: the actions and the latest docs, or what Docs is for while
 * there is none. Every action is the host's own, the one its explorer already runs.
 */
export function DocsLanding(props: DocsLandingProps) {
  const { explorer, offline, newMenuKeys, commandMenuKeys, now = Date.now() } = props;
  const reasonId = useId();
  const recentId = useId();

  if (explorer.state !== "ready") {
    return (
      <p role="status" {...stylex.props(styles.loading)}>
        Loading docs…
      </p>
    );
  }

  // A doc shared with a team has no row of its own here: the trees say whether anything exists.
  const first = explorer.sections.every((section) => section.nodes.length === 0);
  const recent = recentDocs(docsInScopes(explorer.docs, explorer.sections));
  const describedBy = offline ? reasonId : undefined;
  const reason = offline ? (
    <p id={reasonId} {...stylex.props(styles.quiet)}>
      You are offline. Creating and importing docs needs a connection.
    </p>
  ) : null;
  const importButton = (
    <Button
      variant="outline"
      disabled={offline}
      aria-describedby={describedBy}
      onClick={props.onImport}
    >
      <Upload size={14} aria-hidden />
      Import .md
    </Button>
  );

  if (first) {
    return (
      <div {...stylex.props(styles.scroller)}>
        <div {...stylex.props(styles.page)}>
          <h1 {...stylex.props(styles.title)}>Write your first doc</h1>
          <p {...stylex.props(styles.text)}>
            Docs is where specs, decisions and notes live, next to the issues that build them. Write
            in the workspace, in a team or in private, and link a doc from an issue or another doc.
          </p>
          <div {...stylex.props(styles.actions)}>
            <Button disabled={offline} aria-describedby={describedBy} onClick={props.onNewDoc}>
              <Plus size={14} aria-hidden />
              Create your first doc
            </Button>
            {importButton}
          </div>
          {reason}
        </div>
      </div>
    );
  }

  const hint = [
    newMenuKeys ? `${newMenuKeys} opens the New menu` : null,
    commandMenuKeys ? `${commandMenuKeys} finds any doc` : null,
  ].filter((part) => part !== null);

  return (
    <div {...stylex.props(styles.scroller)}>
      <div {...stylex.props(styles.page)}>
        <h1 {...stylex.props(styles.title)}>Docs</h1>
        <p {...stylex.props(styles.text)}>Open a doc from the explorer, or start here.</p>
        <div {...stylex.props(styles.actions)}>
          <Button disabled={offline} aria-describedby={describedBy} onClick={props.onNewDoc}>
            <Plus size={14} aria-hidden />
            New doc
          </Button>
          {importButton}
          <Button variant="outline" onClick={props.onSearch}>
            <Search size={14} aria-hidden />
            Search docs
          </Button>
        </div>
        {reason}
        {hint.length === 0 ? null : <p {...stylex.props(styles.quiet)}>{hint.join(" · ")}</p>}
        {recent.length === 0 ? null : (
          <section {...stylex.props(styles.recent)}>
            <h2 id={recentId} {...stylex.props(styles.heading)}>
              Recently updated
            </h2>
            <ul aria-labelledby={recentId} {...stylex.props(styles.list)}>
              {recent.map((doc) => (
                <li key={doc.id}>
                  <button
                    type="button"
                    onClick={() => props.onOpen(doc.id)}
                    {...stylex.props(styles.row)}
                  >
                    <span {...stylex.props(styles.label, doc.title === "" && styles.untitled)}>
                      {doc.title || "Untitled"}
                    </span>
                    <span {...stylex.props(styles.meta)}>
                      <span>{docKey(doc.number)}</span>
                      <span>{scopeLabel(doc.scopeKey, explorer.teams)}</span>
                      {doc.updatedAt === undefined ? null : (
                        <span>{formatLastSynced(doc.updatedAt, now)}</span>
                      )}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
