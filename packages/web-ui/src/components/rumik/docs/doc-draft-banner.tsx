import * as stylex from "@stylexjs/stylex";
import { FilePenLine, Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import type { UnpublishedReminderOrigin } from "../unpublished-reminder";

const styles = stylex.create({
  root: {
    backgroundColor: v5.surf,
    borderColor: v5.dline,
    borderRadius: "10px",
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    marginBlock: "12px",
    paddingBlock: "11px",
    paddingInline: "14px 12px",
  },
  rootErrorOnly: {
    borderColor: v5.danger,
  },
  bannerRoot: {
    marginBlock: "8px",
    marginInline: "24px",
  },
  row: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px 14px",
    justifyContent: "space-between",
  },
  lead: {
    alignItems: "flex-start",
    display: "flex",
    flex: "1 1 240px",
    gap: "9px",
    minWidth: 0,
  },
  icon: {
    color: v5.dink,
    flexShrink: 0,
    marginTop: "2px",
  },
  copy: {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  heading: {
    color: v5.ink,
    fontSize: "13px",
    fontWeight: 500,
    margin: 0,
  },
  text: { color: v5.ink2, fontSize: "12.5px", margin: 0 },
  label: { color: v5.ink, fontSize: "12.5px", fontWeight: 500 },
  actions: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "6px" },
  pubBtn: {
    backgroundColor: v5.pub,
    borderColor: v5.pub,
    color: v5.pubInk,
    fontWeight: 600,
  },
  errorRow: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    justifyContent: "space-between",
  },
  error: { color: v5.danger, fontSize: "12.5px", margin: 0 },
});

function useCopiedFeedback() {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) clearTimeout(timer.current);
    },
    [],
  );
  const markCopied = (id: string) => {
    setCopiedId(id);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopiedId(null), 1500);
  };
  return { copiedId, markCopied };
}

const DEFAULT_ORIGIN_DETAIL: Record<UnpublishedReminderOrigin, string> = {
  file: "Edited in a file.",
  app: "Edited here.",
  offline: "Edited offline.",
  agent: "Proposed by an agent.",
};

const DEFAULT_CONFIRM_MESSAGE: Record<UnpublishedReminderOrigin, string> = {
  file: "Discard this draft? The Markdown file on your computer keeps your text.",
  app: "Discard this draft? Your unpublished edits will be removed.",
  offline: "Discard your offline edits? Your unsaved changes on this device will be removed.",
  agent: "Reject this proposal? The agent's changes will be discarded.",
};

const DEFAULT_CONFIRM_LABEL: Record<UnpublishedReminderOrigin, string> = {
  file: "Discard draft",
  app: "Discard draft",
  offline: "Discard my draft",
  agent: "Reject proposal",
};

export type DocDraftBannerProps = {
  origin: UnpublishedReminderOrigin;
  state: "ready" | "syncing" | "noAccess";
  archived?: boolean;
  online: boolean;
  busy?: boolean;
  merging?: boolean;
  confirmingDiscard?: boolean;
  /** Optional origin-specific detail line (e.g. from `mergeReviewCopy`). */
  detail?: string;
  /** Optional origin-specific discard confirmation message (e.g. from `mergeReviewCopy`). */
  confirmMessage?: string;
  /** Optional origin-specific confirm button label (e.g. from `mergeReviewCopy`). */
  confirmLabel?: string;
  error?: string;
  canRetry?: boolean;
  /** Renders only the error + optional retry action (e.g. failed post-publish discard). */
  errorOnly?: boolean;
  onRetry?(): void;
  onPublish?(): void;
  onReview?(): void;
  onDiscard?(): void;
  onConfirmDiscard?(): void;
  onCancelDiscard?(): void;
  onCopyText?(): void;
};

export function DocDraftBanner({
  origin,
  state,
  archived = false,
  online,
  busy = false,
  merging = false,
  confirmingDiscard = false,
  detail,
  confirmMessage,
  confirmLabel,
  error,
  canRetry = false,
  errorOnly = false,
  onRetry,
  onPublish,
  onReview,
  onDiscard,
  onConfirmDiscard,
  onCancelDiscard,
  onCopyText,
}: DocDraftBannerProps) {
  const { copiedId, markCopied } = useCopiedFeedback();

  if (errorOnly) {
    if (error === undefined) return null;
    return (
      <section
        aria-label="Unpublished changes"
        {...stylex.props(styles.root, styles.rootErrorOnly)}
      >
        <div {...stylex.props(styles.errorRow)}>
          <p role="alert" {...stylex.props(styles.error)}>
            {error}
          </p>
          {canRetry && onRetry !== undefined ? (
            <Button size="sm" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          ) : null}
        </div>
      </section>
    );
  }

  const blocked = state === "noAccess" || archived;
  const syncing = !blocked && state === "syncing";
  const publishDisabled = busy || !online || syncing || merging;
  const reviewDisabled = busy || !online || syncing || merging;
  const discardDisabled = busy || syncing || (!online && origin !== "offline");
  const publishReason = syncing
    ? "Still syncing. Try again in a moment."
    : merging
      ? "Merging your offline edits…"
      : !online
        ? "You're offline. Publishing needs a connection."
        : undefined;

  const heading = confirmingDiscard
    ? (confirmMessage ?? DEFAULT_CONFIRM_MESSAGE[origin])
    : "You have unpublished changes in this document";

  const detailLine = confirmingDiscard
    ? null
    : blocked
      ? archived
        ? "This doc is archived, so these changes can't be published."
        : "You no longer have edit access to this doc, so these changes can't be published."
      : syncing
        ? origin === "file"
          ? "Edited in a file. Your changes are still syncing."
          : "Your changes are still syncing."
        : merging
          ? (detail ?? "Merging your offline edits…")
          : !online
            ? `${DEFAULT_ORIGIN_DETAIL[origin]} You're offline. Publishing${origin === "offline" ? "" : " or discarding"} needs a connection.`
            : (detail ?? DEFAULT_ORIGIN_DETAIL[origin]);

  return (
    <section aria-label="Unpublished changes" {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.row)}>
        <div {...stylex.props(styles.lead)}>
          {blocked ? (
            <Lock size={15} aria-hidden {...stylex.props(styles.icon)} />
          ) : (
            <FilePenLine size={15} aria-hidden {...stylex.props(styles.icon)} />
          )}
          <div {...stylex.props(styles.copy)}>
            <p {...stylex.props(styles.heading)}>{heading}</p>
            {detailLine === null ? null : <p {...stylex.props(styles.text)}>{detailLine}</p>}
          </div>
        </div>
        <div {...stylex.props(styles.actions)}>
          {confirmingDiscard ? (
            <>
              <Button
                size="sm"
                variant="destructive"
                disabled={discardDisabled}
                onClick={onConfirmDiscard}
              >
                {confirmLabel ?? DEFAULT_CONFIRM_LABEL[origin]}
              </Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={onCancelDiscard}>
                Cancel
              </Button>
            </>
          ) : blocked ? (
            <>
              {onCopyText === undefined ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    onCopyText();
                    markCopied("open");
                  }}
                >
                  {copiedId === "open" ? "Copied" : "Copy text"}
                </Button>
              )}
              {onDiscard === undefined ? null : (
                <Button size="sm" variant="ghost" disabled={discardDisabled} onClick={onDiscard}>
                  Discard
                </Button>
              )}
            </>
          ) : (
            <>
              {onDiscard === undefined ? null : (
                <Button size="sm" variant="ghost" disabled={discardDisabled} onClick={onDiscard}>
                  Discard
                </Button>
              )}
              {onReview === undefined ? null : (
                <Button size="sm" variant="outline" disabled={reviewDisabled} onClick={onReview}>
                  See changes
                </Button>
              )}
              {onPublish === undefined ? null : (
                <span title={publishReason}>
                  <Button
                    size="sm"
                    disabled={publishDisabled}
                    onClick={onPublish}
                    {...stylex.props(styles.pubBtn)}
                  >
                    Publish
                  </Button>
                </span>
              )}
            </>
          )}
        </div>
      </div>
      {error === undefined ? null : (
        <div {...stylex.props(styles.errorRow)}>
          <p role="alert" {...stylex.props(styles.error)}>
            {error}
          </p>
          {canRetry && onRetry !== undefined ? (
            <Button size="sm" variant="outline" onClick={onRetry}>
              Try again
            </Button>
          ) : null}
        </div>
      )}
    </section>
  );
}

export type UnpublishedNoAccessItem = {
  key: string;
  title: string;
};

export type UnpublishedNoAccessBannerProps = {
  items: readonly UnpublishedNoAccessItem[];
  online: boolean;
  busy?: boolean;
  confirmingKey?: string | null;
  error?: string;
  onCopyText(key: string): void;
  onDiscard(key: string): void;
  onConfirmDiscard(): void;
  onCancelDiscard(): void;
};

export function UnpublishedNoAccessBanner({
  items,
  online,
  busy = false,
  confirmingKey = null,
  error,
  onCopyText,
  onDiscard,
  onConfirmDiscard,
  onCancelDiscard,
}: UnpublishedNoAccessBannerProps) {
  const { copiedId, markCopied } = useCopiedFeedback();
  if (items.length === 0) return null;
  return (
    <section
      aria-label="Drafts you can no longer publish"
      {...stylex.props(styles.root, styles.bannerRoot)}
    >
      <p {...stylex.props(styles.text)}>
        {items.length === 1
          ? "A draft can't be published because access was lost or the doc was archived. Copy the text or discard it."
          : "Some drafts can't be published because access was lost or the docs were archived. Copy the text or discard them."}
      </p>
      {items.map((item) => {
        const confirming = confirmingKey === item.key;
        return (
          <div key={item.key} {...stylex.props(styles.row)}>
            <span {...stylex.props(styles.label)}>{item.title}</span>
            <div {...stylex.props(styles.actions)}>
              {confirming ? (
                <>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={busy || !online}
                    onClick={onConfirmDiscard}
                  >
                    Discard draft
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={onCancelDiscard}>
                    Cancel
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      onCopyText(item.key);
                      markCopied(item.key);
                    }}
                  >
                    {copiedId === item.key ? "Copied" : "Copy text"}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy || !online}
                    onClick={() => onDiscard(item.key)}
                  >
                    Discard
                  </Button>
                </>
              )}
            </div>
          </div>
        );
      })}
      {error === undefined ? null : (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
      )}
    </section>
  );
}
