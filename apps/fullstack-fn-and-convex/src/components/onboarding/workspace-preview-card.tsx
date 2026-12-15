import * as stylex from "@stylexjs/stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "12px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    padding: "16px",
  },
  caption: {
    color: v5.ink3,
    fontSize: "11px",
    letterSpacing: "0.06em",
    textTransform: "uppercase",
  },
  workspace: {
    alignItems: "center",
    display: "flex",
    gap: "10px",
    minWidth: 0,
  },
  avatar: {
    alignItems: "center",
    backgroundColor: v5Accent.accSoft,
    borderRadius: "999px",
    color: v5Accent.acc,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: "12px",
    fontWeight: 600,
    height: "28px",
    justifyContent: "center",
    width: "28px",
  },
  textBlock: {
    minWidth: 0,
  },
  name: {
    color: v5.ink,
    fontSize: "14px",
    fontWeight: 600,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  mono: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "12px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  row: {
    alignItems: "center",
    borderColor: v5.line,
    borderStyle: "solid",
    borderWidth: "1px 0 0",
    color: v5.ink2,
    display: "flex",
    fontSize: "13px",
    gap: "8px",
    paddingBlockStart: "12px",
  },
  dot: {
    backgroundColor: v5Accent.acc,
    borderRadius: "999px",
    flexShrink: 0,
    height: "6px",
    width: "6px",
  },
  issue: {
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: "13px",
  },
});

export type WorkspacePreviewCardProps = {
  workspaceName: string;
  slug: string;
  issuePrefix: string;
  teamName: string;
  teamKey: string;
  /** Initials of the signed-in person, already computed. */
  initials: string;
};

/** A live sketch of what the wizard will create. Placeholders show until a field has a value. */
export function WorkspacePreviewCard({
  workspaceName,
  slug,
  issuePrefix,
  teamName,
  teamKey,
  initials,
}: WorkspacePreviewCardProps) {
  return (
    <aside aria-label="Preview" {...stylex.props(styles.card)}>
      <span {...stylex.props(styles.caption)}>Preview</span>
      <div {...stylex.props(styles.workspace)}>
        <span {...stylex.props(styles.avatar)} aria-hidden="true">
          {initials || "?"}
        </span>
        <div {...stylex.props(styles.textBlock)}>
          <div {...stylex.props(styles.name)}>{workspaceName || "Your workspace"}</div>
          <div {...stylex.props(styles.mono)}>/w/{slug || "your-slug"}</div>
        </div>
      </div>
      <div {...stylex.props(styles.row)}>
        <span {...stylex.props(styles.dot)} aria-hidden="true" />
        <span>{teamName || "Team"}</span>
        <span {...stylex.props(styles.mono)}>· {teamKey || "KEY"}</span>
      </div>
      <div {...stylex.props(styles.issue)}>
        {issuePrefix || "PREFIX"}-1 <span>Your first issue</span>
      </div>
    </aside>
  );
}
