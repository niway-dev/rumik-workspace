import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { StatusGlyph, type StatusCategory } from "./status-glyph";

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: "4px" },
  title: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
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
    fontSize: "13px",
    gap: "8px",
    minHeight: "26px",
    outline: "none",
    paddingInline: "6px",
    textAlign: "start",
    width: "100%",
  },
  done: { color: v5.ink3 },
  doneText: { textDecoration: "line-through" },
  key: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px", flexShrink: 0 },
  text: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
});

export type SubIssue = {
  id: string;
  /** What opens it (`?peek=`): the key, or the id while the issue has no number. */
  token: string | null;
  /** The shown key; `DRAFT` while the issue has no number. */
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
 * The sub-issues of an issue (children by `parentIssueId`): the count of completed ones over the total (`2/4`) in the heading, then one
 * row per child with its status glyph. A completed or canceled child is dimmed and struck through,
 * as in v7. Renders nothing when there are none.
 */
export function IssueSubIssues({ issues, onOpen }: IssueSubIssuesProps) {
  if (issues.length === 0) return null;
  const done = issues.filter((issue) => issue.statusCategory === "completed").length;
  return (
    <section aria-label="Sub-issues" {...stylex.props(styles.section)}>
      <h2 {...stylex.props(styles.title)}>
        Sub-issues · {done}/{issues.length}
      </h2>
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
                <span {...stylex.props(styles.key)}>{issue.key}</span>
                <span {...stylex.props(styles.text, closed && styles.doneText)}>{issue.title}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
