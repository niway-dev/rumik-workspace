import * as stylex from "@stylexjs/stylex";
import { BODY_LIMIT_BYTES, bodySizePercent, type BodySize } from "@rumik/domain/docs";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";

/** Exact copy for the document size warning, refusal and oversized alert (shared by web and desktop). */
export const DOC_SIZE_COPY = {
  nearLimit: (percent: number) =>
    `This document is at ${percent}% of its size limit. Consider splitting it into smaller documents.`,
  full: "This document is full. Delete something or move part of it to another document.",
  oversized:
    "This document is over its size limit. Recent changes are visible here but not saved yet. Make it smaller to save them.",
} as const;

const styles = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    marginBlock: "8px",
  },
  warning: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.dink,
    fontSize: "13px",
    lineHeight: 1.45,
    margin: 0,
    padding: "8px 10px",
  },
  danger: {
    backgroundColor: `color-mix(in oklab, ${v5.danger} 10%, transparent)`,
    borderColor: v5.danger,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.danger,
    fontSize: "13px",
    lineHeight: 1.45,
    margin: 0,
    padding: "8px 10px",
  },
  refusal: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
    justifyContent: "space-between",
  },
});

export type DocSizeNoticeProps = {
  /** Measured body size from the editor; `null` before first measurement. */
  size: BodySize | null;
  /** True when the server's live OT session is flagged `oversized` (recent edits not yet saved to `bodies`). */
  serverOversized?: boolean;
  /** True when the growth guard just refused a local edit or paste. */
  refused?: boolean;
  /** Dismisses the refusal notice. */
  onDismissRefusal?: () => void;
  /** Cap used to compute the displayed percentage (defaults to 512 KiB). */
  limitBytes?: number;
};

/**
 * Displays the document size warning (from 90%), growth refusal (at 100%) and oversized alert
 * (>100% or `otSession.oversized`). Shared by web and desktop via `DocsPageEditor`.
 */
export function DocSizeNotice({
  size,
  serverOversized = false,
  refused = false,
  onDismissRefusal,
  limitBytes = BODY_LIMIT_BYTES,
}: DocSizeNoticeProps) {
  const isOversized = serverOversized || size?.overLimit === true;
  const showWarning = !isOversized && !refused && size?.nearLimit === true;
  if (!isOversized && !refused && !showWarning) return null;

  const percent = size === null ? 90 : Math.min(100, bodySizePercent(size.bodyBytes, limitBytes));

  return (
    <div {...stylex.props(styles.stack)}>
      {isOversized ? (
        <p role="alert" data-testid="doc-size-oversized" {...stylex.props(styles.danger)}>
          {DOC_SIZE_COPY.oversized}
        </p>
      ) : null}
      {refused ? (
        <div
          role="alert"
          data-testid="doc-size-refused"
          {...stylex.props(styles.danger, styles.refusal)}
        >
          <span>{DOC_SIZE_COPY.full}</span>
          {onDismissRefusal === undefined ? null : (
            <Button type="button" size="xs" variant="ghost" onClick={onDismissRefusal}>
              Dismiss
            </Button>
          )}
        </div>
      ) : null}
      {showWarning ? (
        <p role="status" data-testid="doc-size-warning" {...stylex.props(styles.warning)}>
          {DOC_SIZE_COPY.nearLimit(percent)}
        </p>
      ) : null}
    </div>
  );
}
