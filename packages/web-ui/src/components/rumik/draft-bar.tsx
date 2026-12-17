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
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.dline,
    borderRadius: "10px",
    borderStyle: "dashed",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    boxSizing: "border-box",
    color: v5.ink2,
    display: "flex",
    flexDirection: "column",
    fontSize: "12.5px",
    gap: "8px",
    maxWidth: "calc(100vw - 32px)",
    padding: "8px 8px 8px 12px",
    pointerEvents: "auto",
  },
  top: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  label: {
    alignItems: "center",
    color: v5.dink,
    display: "inline-flex",
    fontWeight: 600,
    gap: "6px",
  },
  name: { color: v5.ink, fontWeight: 500, whiteSpace: "nowrap" },
  summary: { color: v5.ink2, fontFamily: v5.fontMono, fontSize: "11px", whiteSpace: "nowrap" },
  actions: { alignItems: "center", display: "flex", gap: "6px", justifyContent: "flex-end" },
  discard: { borderColor: v5.line2, borderStyle: "solid", borderWidth: "1px", color: v5.ink },
  publish: { backgroundColor: v5.pub, color: v5.pubInk, fontWeight: 600, whiteSpace: "nowrap" },
  column: { alignItems: "center", display: "flex", flexDirection: "column", gap: "6px" },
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
  /** The draft's name (its changeset name), shown beside the label. Omitted, only the label shows. */
  name?: string | null;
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

/**
 * Bottom bar for the private draft: a two-row card (the draft's name and change summary on top,
 * Discard and Publish with the change count below). The `Draft mode` switch lives in the page
 * header (`DraftsToggle`), so the bar does not repeat it. Nothing is drawn without open ops.
 */
export function DraftBar({
  name = null,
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
      {summary === null ? null : (
        <div role="group" aria-label="Private draft" {...stylex.props(styles.card)}>
          <div {...stylex.props(styles.top)}>
            <span {...stylex.props(styles.label)}>
              <Lock size={11} aria-hidden /> Private draft
            </span>
            {name === null || name === "" ? null : (
              <span {...stylex.props(styles.name)}>{name}</span>
            )}
            <span {...stylex.props(styles.summary)}>{summary.text}</span>
          </div>
          <div {...stylex.props(styles.actions)}>
            {/* A disabled button takes no pointer events, so the reason rides on a wrapper. */}
            <span title={disabledReason ?? undefined}>
              <Button
                variant="ghost"
                size="sm"
                disabled={busy || disabledReason !== null}
                onClick={onDiscard}
                {...stylex.props(styles.discard)}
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
                Publish {summary.total}
              </Button>
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
