import * as stylex from "@stylexjs/stylex";
import { Lock } from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";

const styles = stylex.create({
  bar: {
    alignItems: "center",
    bottom: "16px",
    display: "flex",
    gap: "10px",
    left: "50%",
    pointerEvents: "none",
    position: "fixed",
    transform: "translateX(-50%)",
    zIndex: 20,
  },
  panel: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    color: v5.ink2,
    display: "flex",
    fontSize: "12.5px",
    gap: "10px",
    padding: "6px 8px 6px 12px",
    pointerEvents: "auto",
  },
  group: { borderColor: v5.dline, borderStyle: "dashed" },
  label: {
    alignItems: "center",
    color: v5.dink,
    display: "inline-flex",
    fontWeight: 600,
    gap: "6px",
  },
  switchRow: { alignItems: "center", display: "inline-flex", gap: "8px" },
  track: {
    backgroundColor: "transparent",
    borderColor: v5.line2,
    borderRadius: "7px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    cursor: "pointer",
    height: "14px",
    padding: 0,
    position: "relative",
    width: "26px",
  },
  trackOn: { backgroundColor: v5.dbadge, borderColor: v5.dline, borderStyle: "dashed" },
  knob: {
    backgroundColor: v5.ink3,
    borderRadius: "50%",
    height: "8px",
    left: "2px",
    position: "absolute",
    top: "2px",
    width: "8px",
  },
  knobOn: { backgroundColor: v5.dink, left: "14px" },
  publish: { backgroundColor: v5.pub, color: v5.pubInk, fontWeight: 600 },
  column: { alignItems: "center", display: "flex", flexDirection: "column", gap: "6px" },
  row: { alignItems: "center", display: "flex", gap: "10px" },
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
  draftMode: boolean;
  onDraftModeChange(on: boolean): void;
  /** `null` hides the group: no open changeset has ops. */
  summary: { text: string; total: number } | null;
  busy: boolean;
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

/** Bottom bar: the page's `Draft mode` switch always, and the private-draft group when ops exist. */
export function DraftBar({
  draftMode,
  onDraftModeChange,
  summary,
  busy,
  onDiscard,
  onPublish,
  disabledReason = null,
  message = null,
}: Props) {
  return (
    <div {...stylex.props(styles.bar, styles.column)}>
      {message === null ? null : (
        <p
          role={message.kind === "error" ? "alert" : "status"}
          {...stylex.props(styles.message, message.kind === "error" && styles.messageError)}
        >
          {message.text}
        </p>
      )}
      <div {...stylex.props(styles.row)}>
        {summary === null ? null : (
          <div
            role="group"
            aria-label="Private draft"
            {...stylex.props(styles.panel, styles.group)}
          >
            <span {...stylex.props(styles.label)}>
              <Lock size={11} aria-hidden /> Private draft
            </span>
            <span>{summary.text}</span>
            {/* A disabled button takes no pointer events, so the reason rides on a wrapper. */}
            <span title={disabledReason ?? undefined}>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy || disabledReason !== null}
                onClick={onDiscard}
              >
                Discard
              </Button>
            </span>
            <span title={disabledReason ?? undefined}>
              <Button
                size="sm"
                disabled={busy || summary.total === 0 || disabledReason !== null}
                onClick={onPublish}
                {...stylex.props(styles.publish)}
              >
                Publish
              </Button>
            </span>
          </div>
        )}
        <label {...stylex.props(styles.panel, styles.switchRow)}>
          <span>Draft mode</span>
          <button
            type="button"
            role="switch"
            aria-checked={draftMode}
            aria-label="Draft mode"
            onClick={() => onDraftModeChange(!draftMode)}
            {...stylex.props(styles.track, draftMode && styles.trackOn)}
          >
            <span {...stylex.props(styles.knob, draftMode && styles.knobOn)} />
          </button>
        </label>
      </div>
    </div>
  );
}
