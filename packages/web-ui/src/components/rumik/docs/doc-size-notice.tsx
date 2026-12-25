import * as stylex from "@stylexjs/stylex";
import { BODY_LIMIT_BYTES, bodySizePercent, type BodySize } from "@rumik/domain/docs";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import type { DocSplitControl } from "./doc-edit-mode-menu";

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
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.dink,
    fontSize: typeScale.ui,
    lineHeight: 1.45,
    margin: 0,
    padding: "8px 10px",
  },
  danger: {
    backgroundColor: `color-mix(in oklab, ${v5.danger} 10%, transparent)`,
    borderColor: v5.danger,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.danger,
    fontSize: typeScale.ui,
    lineHeight: 1.45,
    margin: 0,
    padding: "8px 10px",
  },
  split: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "8px" },
  reason: { color: v5.ink2, fontSize: typeScale.small },
  refusal: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
    justifyContent: "space-between",
  },
});

export type DocSizeNoticeProps = {
  size: BodySize | null;
  serverOversized?: boolean;
  refused?: boolean;
  onDismissRefusal?: () => void;
  limitBytes?: number;
  /** "Split into documents", the way out of a doc that is getting too big. */
  split?: DocSplitControl;
};

export function DocSizeNotice({
  size,
  serverOversized = false,
  refused = false,
  onDismissRefusal,
  limitBytes = BODY_LIMIT_BYTES,
  split,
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
      {split === undefined ? null : (
        <div {...stylex.props(styles.split)}>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={split.disabledReason !== undefined}
            onClick={() => split.onSplit()}
          >
            Split into documents
          </Button>
          {split.disabledReason === undefined ? null : (
            <span {...stylex.props(styles.reason)}>{split.disabledReason}</span>
          )}
        </div>
      )}
    </div>
  );
}
