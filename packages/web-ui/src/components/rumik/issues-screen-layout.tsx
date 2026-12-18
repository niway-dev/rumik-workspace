import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { TeamMark } from "./team-mark";

const styles = stylex.create({
  root: {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
  },
  header: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    gap: "10px",
    minHeight: "44px",
    minWidth: 0,
    paddingInline: "12px",
  },
  crumb: {
    alignItems: "center",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: "12.5px",
    gap: "6px",
    margin: 0,
    whiteSpace: "nowrap",
  },
  crumbTeam: { color: v5.ink2, fontSize: "12.5px", fontWeight: 400, margin: 0 },
  crumbName: { color: v5.ink, fontWeight: 500 },
  divider: { backgroundColor: v5.line, flexShrink: 0, height: "16px", width: "1px" },
  tabs: { display: "flex", flex: "1 1 auto", minWidth: 0, overflow: "hidden" },
  actions: { alignItems: "center", display: "flex", flexShrink: 0, gap: "8px" },
  toolbar: {
    alignItems: "center",
    backgroundColor: v5.col,
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    // Many filters wrap the row onto a second line; nothing in it is ever clipped or squeezed.
    flexWrap: "wrap",
    flexShrink: 0,
    gap: "6px 8px",
    minHeight: "38px",
    minWidth: 0,
    paddingBlock: "5px",
    paddingInline: "12px",
  },
  toolbarStart: {
    alignItems: "center",
    display: "flex",
    flex: "1 1 320px",
    flexWrap: "wrap",
    gap: "6px 8px",
    minWidth: 0,
  },
  toolbarEnd: {
    alignItems: "center",
    display: "flex",
    flex: "0 0 auto",
    gap: "8px",
    justifyContent: "flex-end",
    marginInlineStart: "auto",
  },
  // The peek floats over this row, so the row is its positioning box and clips the peek's slide.
  content: {
    display: "flex",
    flex: "1 1 0",
    minHeight: 0,
    minWidth: 0,
    overflow: "hidden",
    position: "relative",
  },
  main: {
    display: "flex",
    flex: "1 1 0",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
  },
  // Over the board or list, anchored right, full height of the row: opening it never moves or
  // squeezes what is under it. 480px like the design, never wider than the row.
  peek: {
    bottom: 0,
    display: "flex",
    maxWidth: "100%",
    minHeight: 0,
    // Peek pointer contract: see "The peek floats over the board" in docs/features/issues.md.
    pointerEvents: "none",
    position: "absolute",
    right: 0,
    top: 0,
    width: "480px",
    zIndex: 2,
  },
});

export type IssuesScreenHeaderProps = {
  teamName: string;
  teamKey: string;
  /** The saved-view tabs (`ViewTabs`). */
  tabs?: ReactNode;
  /** Right side of row 1: the drafts toggle and the new-issue button. */
  actions?: ReactNode;
};

/** Row 1: team mark, `Team / Issues`, a divider, the view tabs, and the row's actions. */
function Header({ teamName, teamKey, tabs, actions }: IssuesScreenHeaderProps) {
  return (
    <header {...stylex.props(styles.header)}>
      <nav aria-label="Breadcrumb" {...stylex.props(styles.crumb)}>
        <TeamMark teamKey={teamKey} open />
        <h1 {...stylex.props(styles.crumbTeam)}>{teamName}</h1>
        <span aria-hidden>/</span>
        <span {...stylex.props(styles.crumbName)}>Issues</span>
      </nav>
      {tabs === undefined ? null : (
        <>
          <span aria-hidden {...stylex.props(styles.divider)} />
          <div {...stylex.props(styles.tabs)}>{tabs}</div>
        </>
      )}
      {actions === undefined ? null : <div {...stylex.props(styles.actions)}>{actions}</div>}
    </header>
  );
}

export type IssuesScreenToolbarProps = {
  /** Left side of row 2: the Filter button and the active filter chips. */
  start: ReactNode;
  /** Right side of row 2: scope, layout, display, search. */
  end?: ReactNode;
};

/** Row 2: the toolbar of the current view, full width under row 1. */
function Toolbar({ start, end }: IssuesScreenToolbarProps) {
  return (
    <div role="toolbar" aria-label="Issue filters" {...stylex.props(styles.toolbar)}>
      <div {...stylex.props(styles.toolbarStart)}>{start}</div>
      {end === undefined ? null : <div {...stylex.props(styles.toolbarEnd)}>{end}</div>}
    </div>
  );
}

export type IssuesScreenContentProps = {
  children: ReactNode;
  /**
   * The issue peek, or nothing (`null`, `undefined` or `false`: no peek, and no space kept for
   * one). It floats over the right side of the board or list, below both header rows, and scrolls
   * by itself.
   */
  peek?: ReactNode;
};

/** The content row: the board or list (min width 0, scrolls) and, when open, the peek over it. */
function Content({ children, peek }: IssuesScreenContentProps) {
  return (
    <div {...stylex.props(styles.content)}>
      <div {...stylex.props(styles.main)}>{children}</div>
      {peek === undefined || peek === null || peek === false ? null : (
        <div {...stylex.props(styles.peek)}>{peek}</div>
      )}
    </div>
  );
}

function IssuesScreenLayoutRoot({ children }: { children: ReactNode }) {
  return <div {...stylex.props(styles.root)}>{children}</div>;
}

/**
 * The issues screen frame, shared by the web and the desktop: row 1 (`Header`), row 2 (`Toolbar`)
 * spanning full width, then `Content` with the board or list and the peek over its right side. The peek
 * never draws over the header rows.
 */
export const IssuesScreenLayout = Object.assign(IssuesScreenLayoutRoot, {
  Header,
  Toolbar,
  Content,
});
