import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { StatusGlyph, type StatusCategory } from "./status-glyph";
import { useUiCopy } from "../../lib/copy/context";

const styles = stylex.create({
  // Divided from the block above, as the design's sections are: a rule and 16px of space.
  section: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingTop: "16px",
  },
  title: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    margin: 0,
    paddingBottom: "2px",
    textTransform: "uppercase",
  },
  list: { display: "flex", flexDirection: "column", listStyle: "none", margin: 0, padding: 0 },
  row: {
    alignItems: "center",
    backgroundColor: { ":focus-visible": v5.hov, ":hover": v5.hov, default: "transparent" },
    borderColor: "transparent",
    borderRadius: radii.chip,
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "8px",
    minHeight: "22px",
    outline: { default: "none", ":focus-visible": `2px solid ${v5Accent.acc}` },
    outlineOffset: "-2px",
    paddingInline: 0,
    textAlign: "start",
    width: "100%",
  },
  done: { color: v5.ink3 },
  doneText: { textDecoration: "line-through" },
  text: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
});

export type SubIssue = {
  id: string;
  /** What opens it (`?peek=`): the key, or the id while the issue has no number. */
  token: string | null;
  /** The key, for the caller's own use: the design does not show it on the row. */
  key: string;
  title: string;
  statusName: string;
  statusCategory: StatusCategory;
  specReview?: boolean;
};

export type IssueSubIssuesProps = {
  issues: SubIssue[];
  /** Opens a sub-issue in the peek. */
  onOpen(token: string): void;
};

/**
 * The sub-issues of an issue (children by `parentIssueId`): the heading reads `Sub-issues · 2 of 4`
 * (completed over total, uppercased by the style), then one row per child with its status glyph and
 * title, as in the v5 design. A completed or canceled child is dimmed and struck through. Renders
 * nothing when there are none.
 */
export function IssueSubIssues({ issues, onOpen }: IssueSubIssuesProps) {
  const copy = useUiCopy().issues.peekUi;
  if (issues.length === 0) return null;
  const done = issues.filter((issue) => issue.statusCategory === "completed").length;
  return (
    <section aria-label={copy.subIssues} {...stylex.props(styles.section)}>
      <h2 {...stylex.props(styles.title)}>{copy.subIssuesCount({ done, total: issues.length })}</h2>
      <ul {...stylex.props(styles.list)}>
        {issues.map((issue) => {
          const closed =
            issue.statusCategory === "completed" || issue.statusCategory === "canceled";
          return (
            <li key={issue.id}>
              <button
                type="button"
                disabled={issue.token === null}
                onClick={() => issue.token !== null && onOpen(issue.token)}
                {...stylex.props(styles.row, closed && styles.done)}
              >
                <StatusGlyph
                  category={issue.statusCategory}
                  label={issue.statusName}
                  specReview={issue.specReview ?? false}
                />
                <span {...stylex.props(styles.text, closed && styles.doneText)}>{issue.title}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
