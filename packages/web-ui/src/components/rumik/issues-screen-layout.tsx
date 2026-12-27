import * as stylex from "@stylexjs/stylex";
import { layers } from "@rumik/tokens/layers.stylex";
import { useEffect, useLayoutEffect, useRef, type FocusEvent, type ReactNode } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { usePeekLayout } from "../../lib/peek-layout-preference";
import { TeamMark } from "./team-mark";
import { useUiCopy } from "../../lib/copy/context";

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
    fontSize: typeScale.label,
    gap: "6px",
    margin: 0,
    whiteSpace: "nowrap",
  },
  crumbTeam: { color: v5.ink2, fontSize: typeScale.label, fontWeight: 400, margin: 0 },
  crumbName: { color: v5.ink, fontWeight: 500 },
  divider: { backgroundColor: v5.line, flexShrink: 0, height: "16px", width: "1px" },
  tabs: { display: "flex", flex: "1 1 auto", minWidth: 0 },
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
  // See the toolbar decision in docs/features/web-ui-and-tokens.md.
  toolbarStart: {
    alignItems: "center",
    display: "flex",
    flex: "1 1 auto",
    flexWrap: "wrap",
    gap: "6px 8px",
  },
  toolbarEnd: {
    alignItems: "center",
    display: "flex",
    flex: "0 1 auto",
    flexWrap: "wrap",
    gap: "8px",
    justifyContent: "flex-end",
    marginInlineStart: "auto",
    minWidth: 0,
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
    zIndex: layers.raised,
  },
  // Centered over a dimmed board (v7 `Main` modal): 720px wide, 40px from the top, and it grows
  // with its content until it would pass 40px from the bottom, then scrolls inside.
  peekModal: {
    bottom: "auto",
    left: "50%",
    maxHeight: "calc(100% - 80px)",
    maxWidth: "calc(100% - 32px)",
    right: "auto",
    top: "40px",
    transform: "translateX(-50%)",
    width: "720px",
    zIndex: layers.sticky,
  },
  // The whole content row, under the header rows.
  peekFull: { left: 0, width: "100%", zIndex: layers.sticky },
  backdrop: {
    backgroundColor: v5.scrimPeek,
    borderStyle: "none",
    cursor: "default",
    inset: 0,
    padding: 0,
    position: "absolute",
    zIndex: layers.raised,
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
  const copy = useUiCopy().issues;
  return (
    <header {...stylex.props(styles.header)}>
      <nav aria-label={copy.screen.breadcrumb} {...stylex.props(styles.crumb)}>
        <TeamMark teamKey={teamKey} open />
        <h1 {...stylex.props(styles.crumbTeam)}>{teamName}</h1>
        <span aria-hidden>/</span>
        <span {...stylex.props(styles.crumbName)}>{copy.title}</span>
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
  const copy = useUiCopy().issues;
  return (
    <div role="toolbar" aria-label={copy.screen.filtersToolbar} {...stylex.props(styles.toolbar)}>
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
  /**
   * Closes the peek from a click on the dimmed board behind the modal layout. Without it the
   * backdrop still dims, and the peek closes from its own Close button or Escape.
   */
  onDismissPeek?(): void;
  /**
   * The issue the peek is open for, `null` once it closes (also while it slides out). When a peek
   * that held focus closes, focus returns to that issue's card, row or calendar chip.
   */
  peekIssueId?: string | null;
  /**
   * An issue to move focus to, e.g. one just created. Its card, row or calendar chip takes focus as
   * soon as it is on screen; an issue the view does not show gives focus to its peek instead.
   */
  focusIssueId?: string | null;
  /** Focus moved (or the member did something else first): clear `focusIssueId`. */
  onIssueFocused?(): void;
};

/** How long a new issue has to show up in the view before its peek takes the focus. */
const FOCUS_ISSUE_TIMEOUT_MS = 1000;

/** The card, row title or calendar chip of an issue. */
export function issueElement(root: HTMLElement | null, issueId: string): HTMLElement | null {
  // The id can be the raw `?peek=` of the URL: quoted, so it cannot break the selector.
  const id = JSON.stringify(issueId);
  return (
    root?.querySelector<HTMLElement>(
      `[data-board-card=${id}], [data-calendar-card=${id}], [data-issue-row=${id}] [data-issue-title]`,
    ) ?? null
  );
}

/**
 * The content row: the board or list (min width 0, scrolls) and, when open, the peek, placed by the
 * device's peek layout (`usePeekLayout`): over the right side, centered as a modal, or over the
 * whole row.
 */
function Content({
  children,
  peek,
  onDismissPeek,
  peekIssueId = null,
  focusIssueId = null,
  onIssueFocused,
}: IssuesScreenContentProps) {
  const copy = useUiCopy().issues;
  const [layout] = usePeekLayout();
  const open = !(peek === undefined || peek === null || peek === false);
  const content = useRef<HTMLDivElement>(null);
  const peekBox = useRef<HTMLDivElement>(null);
  const shownIssue = useRef<string | null>(null);
  // Not `activeElement` at close time: a peek that unmounted has already dropped focus on the page.
  const peekHadFocus = useRef(false);
  const onPeekBlur = (event: FocusEvent<HTMLElement>) => {
    const next = event.relatedTarget;
    if (!(next instanceof Element) || event.currentTarget.contains(next)) return;
    // A click on the modal's backdrop is a way of closing, not of leaving.
    if (!next.hasAttribute("data-peek-backdrop")) peekHadFocus.current = false;
  };

  useLayoutEffect(() => {
    const closed = shownIssue.current;
    shownIssue.current = peekIssueId;
    if (peekIssueId !== null || closed === null || !peekHadFocus.current) return;
    peekHadFocus.current = false;
    const active = document.activeElement;
    // Focus that went somewhere else on purpose stays there.
    if (active !== null && active !== document.body && !peekBox.current?.contains(active)) return;
    issueElement(content.current, closed)?.focus();
  }, [peekIssueId]);

  const issueFocused = useRef(onIssueFocused);
  issueFocused.current = onIssueFocused;
  // The replica shows a new row a moment after its write, and the dialog that created it gives focus
  // back to its opener as it closes: so this looks once per frame, never in the commit itself.
  useEffect(() => {
    if (focusIssueId === null) return;
    const deadline = performance.now() + FOCUS_ISSUE_TIMEOUT_MS;
    let frame = 0;
    const stop = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointerdown", finish, true);
      window.removeEventListener("keydown", onKey, true);
    };
    const finish = () => {
      stop();
      issueFocused.current?.();
    };
    // Holding the keys that created the issue is not a new choice.
    const onKey = (event: KeyboardEvent) => {
      if (!event.repeat) finish();
    };
    const look = () => {
      const target =
        issueElement(content.current, focusIssueId) ??
        (performance.now() < deadline
          ? null
          : peekBox.current?.querySelector<HTMLElement>("button:not(:disabled)"));
      if (target != null) target.focus();
      if (target != null || performance.now() >= deadline) finish();
      else frame = requestAnimationFrame(look);
    };
    frame = requestAnimationFrame(look);
    // A member who clicks or types first has chosen where focus goes.
    window.addEventListener("pointerdown", finish, true);
    window.addEventListener("keydown", onKey, true);
    return stop;
  }, [focusIssueId]);

  return (
    <div ref={content} {...stylex.props(styles.content)}>
      <div {...stylex.props(styles.main)}>{children}</div>
      {open && layout === "modal" ? (
        <button
          type="button"
          aria-label={copy.screen.closePeek}
          tabIndex={-1}
          data-peek-backdrop
          onClick={onDismissPeek}
          {...stylex.props(styles.backdrop)}
        />
      ) : null}
      {open ? (
        <div
          ref={peekBox}
          onFocus={() => {
            peekHadFocus.current = true;
          }}
          onBlur={onPeekBlur}
          data-peek-layout={layout}
          {...stylex.props(
            styles.peek,
            layout === "modal" && styles.peekModal,
            layout === "full" && styles.peekFull,
          )}
        >
          {peek}
        </div>
      ) : null}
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
