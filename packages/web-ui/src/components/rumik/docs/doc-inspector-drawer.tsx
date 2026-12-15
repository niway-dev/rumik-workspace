import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  drawer: {
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 280px",
    flexDirection: "column",
    gap: "16px",
    overflowY: "auto",
    paddingBlock: "14px",
    paddingInline: "14px",
    width: "280px",
  },
  heading: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    listStyle: "none",
    margin: 0,
    padding: 0,
  },
  outline1: { paddingLeft: "0px" },
  outline2: { paddingLeft: "12px" },
  outline3: { paddingLeft: "24px" },
  item: { color: v5.ink2, fontSize: "12.5px", overflow: "hidden", textOverflow: "ellipsis" },
  empty: { color: v5.ink3, fontSize: "12px", margin: 0 },
  meta: { display: "grid", gap: "4px 10px", gridTemplateColumns: "auto 1fr", margin: 0 },
  metaName: { color: v5.ink3, fontSize: "12px" },
  metaValue: { color: v5.ink, fontSize: "12px", margin: 0 },
  outlineBtn: {
    display: "block",
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    width: "100%",
  },
  linkBtn: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12.5px",
    padding: 0,
    textAlign: "left",
  },
});

const OUTLINE_INDENT = [styles.outline1, styles.outline2, styles.outline3] as const;

/** One outline row. `index` is set for a heading of the live editor, which can be revealed. */
export type DocInspectorOutlineEntry = { level: number; text: string; index?: number };

export type DocInspectorDrawerProps = {
  outline: DocInspectorOutlineEntry[];
  /** Optional. A row with an `index` becomes a button; this reveals that heading in the editor. */
  onSelectHeading?(entry: DocInspectorOutlineEntry): void;
  revision: number;
  /** `Synced`, `Saving…`, `Offline`, …: the host knows. */
  syncLabel: string;
  /** Who else is in the doc; Layer 7.2 saves solo (`Solo`). */
  presenceLabel?: string;
  /** The `.md` mirror state; `Off` until the mirror ships. */
  mirrorLabel?: string;
  linkedIssues: { id: string; key: string; title: string }[];
  onOpenIssue?(issueId: string): void;
};

/** Right panel with only `Outline`, the technical metadata and `Linked Issues`. */
export function DocInspectorDrawer({
  outline,
  onSelectHeading,
  revision,
  syncLabel,
  presenceLabel = "Solo",
  mirrorLabel = "Off",
  linkedIssues,
  onOpenIssue,
}: DocInspectorDrawerProps) {
  return (
    <aside aria-label="Inspector" {...stylex.props(styles.drawer)}>
      <section>
        <h2 {...stylex.props(styles.heading)}>Outline</h2>
        {outline.length === 0 ? (
          <p {...stylex.props(styles.empty)}>No headings yet.</p>
        ) : (
          <ul {...stylex.props(styles.list)}>
            {outline.map((entry, index) => (
              <li
                key={`${entry.text}:${index}`}
                {...stylex.props(styles.item, OUTLINE_INDENT[Math.min(entry.level, 3) - 1])}
              >
                {onSelectHeading !== undefined && entry.index !== undefined ? (
                  <button
                    type="button"
                    {...stylex.props(styles.linkBtn, styles.outlineBtn)}
                    onClick={() => onSelectHeading(entry)}
                  >
                    {entry.text}
                  </button>
                ) : (
                  entry.text
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h2 {...stylex.props(styles.heading)}>Technical</h2>
        <dl {...stylex.props(styles.meta)}>
          <dt {...stylex.props(styles.metaName)}>Revision</dt>
          <dd {...stylex.props(styles.metaValue)}>{revision}</dd>
          <dt {...stylex.props(styles.metaName)}>Sync</dt>
          <dd {...stylex.props(styles.metaValue)}>{syncLabel}</dd>
          <dt {...stylex.props(styles.metaName)}>Presence</dt>
          <dd {...stylex.props(styles.metaValue)}>{presenceLabel}</dd>
          <dt {...stylex.props(styles.metaName)}>.md mirror</dt>
          <dd {...stylex.props(styles.metaValue)}>{mirrorLabel}</dd>
        </dl>
      </section>
      <section>
        <h2 {...stylex.props(styles.heading)}>Linked Issues</h2>
        {linkedIssues.length === 0 ? (
          <p {...stylex.props(styles.empty)}>No issue uses this doc as its spec.</p>
        ) : (
          <ul {...stylex.props(styles.list)}>
            {linkedIssues.map((issue) => (
              <li key={issue.id}>
                <button
                  type="button"
                  {...stylex.props(styles.linkBtn)}
                  onClick={() => onOpenIssue?.(issue.id)}
                >
                  {issue.key} · {issue.title}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}
