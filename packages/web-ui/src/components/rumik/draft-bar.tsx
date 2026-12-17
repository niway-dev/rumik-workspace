import * as stylex from "@stylexjs/stylex";
import { Lock } from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  // The dock sits in the content column under the board or list, centered, and takes its own height
  // so it never covers a card (design Main.dc.html: a bottom-centered card, 10 px radius).
  dock: {
    alignItems: "center",
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 auto",
    flexDirection: "column",
    gap: "6px",
    padding: "0 16px 16px",
  },
  card: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.dline,
    borderRadius: "10px",
    borderStyle: "dashed",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    boxSizing: "border-box",
    color: v5.ink2,
    display: "flex",
    flexWrap: "wrap",
    fontSize: "12.5px",
    gap: "10px",
    maxWidth: "100%",
    padding: "8px 8px 8px 12px",
  },
  // The "Private draft" pill: amber, a lock and the design's 19 px height.
  badge: {
    alignItems: "center",
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "999px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.dink,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: "10.5px",
    fontWeight: 600,
    gap: "4px",
    height: "19px",
    letterSpacing: ".01em",
    paddingLeft: "6px",
    paddingRight: "8px",
    whiteSpace: "nowrap",
  },
  name: { color: v5.ink, fontWeight: 500, whiteSpace: "nowrap" },
  summary: { color: v5.ink2, fontFamily: v5.fontMono, fontSize: "11px", whiteSpace: "nowrap" },
  divider: { backgroundColor: v5.line2, flexShrink: 0, height: "16px", width: "1px" },
  actions: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "6px" },
  // Review diff and Discard are text buttons: no border, the hover tint of the other ghost controls.
  text: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink,
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: "13px",
    height: "28px",
    paddingLeft: "8px",
    paddingRight: "8px",
    whiteSpace: "nowrap",
    opacity: { ":disabled": 0.5, default: 1 },
    cursor: { ":disabled": "not-allowed", default: "pointer" },
  },
  publish: {
    alignItems: "center",
    backgroundColor: v5.pub,
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.pubInk,
    cursor: { ":disabled": "not-allowed", default: "pointer" },
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: "13px",
    fontWeight: 600,
    height: "28px",
    opacity: { ":disabled": 0.5, default: 1 },
    paddingLeft: "12px",
    paddingRight: "12px",
    whiteSpace: "nowrap",
  },
  message: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    color: v5.ink2,
    fontSize: "12.5px",
    margin: 0,
    padding: "6px 10px",
    pointerEvents: "auto",
  },
  messageError: { color: v5.danger },
});

type Props = {
  /** The draft's name (its changeset name), shown beside the badge. Omitted or empty, only the badge shows. */
  name?: string | null;
  /** `null` hides the bar: no open changeset has ops. */
  summary: { text: string; total: number } | null;
  busy: boolean;
  /** Opens the draft's diff. Omitted, the bar has no "Review diff" button. */
  onReview?(): void;
  onDiscard(): void;
  onPublish(): void;
  /**
   * Why Publish and Discard cannot run right now (offline, or the draft is still syncing); both
   * are disabled and show it as their tooltip. Publish and Discard are live mutations.
   */
  disabledReason?: string | null;
  /** The last result of Publish or Discard, shown above the bar. */
  message?: { text: string; kind: "info" | "error" } | null;
};

/**
 * Bottom bar for the private draft, one row (design List.dc.html): a "Private draft" pill, the draft's
 * name and change summary, a divider, then the text buttons Review diff (when a handler is passed),
 * Discard and the green Publish with the change count. It wraps onto two rows only when the column is
 * narrow. The `Draft mode` switch lives in the page header (`DraftsToggle`), so the bar does not repeat
 * it. Nothing is drawn without open ops.
 */
export function DraftBar({
  name = null,
  summary,
  busy,
  onReview,
  onDiscard,
  onPublish,
  disabledReason = null,
  message = null,
}: Props) {
  if (message === null && summary === null) return null;
  return (
    <div {...stylex.props(styles.dock)}>
      {message === null ? null : (
        <p
          role={message.kind === "error" ? "alert" : "status"}
          {...stylex.props(styles.message, message.kind === "error" && styles.messageError)}
        >
          {message.text}
        </p>
      )}
      {summary === null ? null : (
        <div role="group" aria-label="Private draft" {...stylex.props(styles.card)}>
          <span {...stylex.props(styles.badge)}>
            <Lock size={10} aria-hidden />
            Private draft
          </span>
          {name === null || name === "" ? null : <span {...stylex.props(styles.name)}>{name}</span>}
          <span {...stylex.props(styles.summary)}>{summary.text}</span>
          <span aria-hidden {...stylex.props(styles.divider)} />
          <div {...stylex.props(styles.actions)}>
            {onReview === undefined ? null : (
              <button
                type="button"
                disabled={busy}
                onClick={onReview}
                {...stylex.props(styles.text)}
              >
                Review diff
              </button>
            )}
            {/* A disabled button takes no pointer events, so the reason rides on a wrapper. */}
            <span title={disabledReason ?? undefined}>
              <button
                type="button"
                disabled={busy || disabledReason !== null}
                onClick={onDiscard}
                {...stylex.props(styles.text)}
              >
                Discard
              </button>
            </span>
            <span title={disabledReason ?? undefined}>
              <button
                type="button"
                disabled={busy || summary.total === 0 || disabledReason !== null}
                onClick={onPublish}
                {...stylex.props(styles.publish)}
              >
                Publish {summary.total}
              </button>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
