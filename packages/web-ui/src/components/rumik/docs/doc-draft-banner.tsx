import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";

const styles = stylex.create({
  root: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    marginBlock: "10px",
    padding: "10px 12px",
  },
  bannerRoot: {
    marginBlock: "8px",
    marginInline: "24px",
  },
  row: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    justifyContent: "space-between",
  },
  text: { color: v5.ink2, fontSize: "12.5px", margin: 0 },
  label: { color: v5.ink, fontSize: "12.5px", fontWeight: 500 },
  actions: { alignItems: "center", display: "flex", flexWrap: "wrap", gap: "6px" },
  error: { color: v5.danger, fontSize: "12px", margin: 0 },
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

export type DocDraftBannerProps = {
  origin: "file" | "app";
  state: "ready" | "syncing" | "noAccess";
  archived?: boolean;
  online: boolean;
  busy?: boolean;
  confirmingDiscard?: boolean;
  error?: string;
  onPublish(): void;
  onReview(): void;
  onDiscard(): void;
  onConfirmDiscard(): void;
  onCancelDiscard(): void;
  onCopyText(): void;
};

export function DocDraftBanner({
  origin,
  state,
  archived = false,
  online,
  busy = false,
  confirmingDiscard = false,
  error,
  onPublish,
  onReview,
  onDiscard,
  onConfirmDiscard,
  onCancelDiscard,
  onCopyText,
}: DocDraftBannerProps) {
  const { copiedId, markCopied } = useCopiedFeedback();
  const blocked = state === "noAccess" || archived;
  const syncing = !blocked && state === "syncing";
  const disabled = busy || !online || syncing;

  const message = confirmingDiscard
    ? origin === "file"
      ? "Discard this draft? The Markdown file on your computer keeps your text."
      : "Discard this draft? Your unpublished edits will be removed."
    : blocked
      ? archived
        ? "This doc is archived, so this draft can't be published."
        : "You no longer have edit access to this doc, so this draft can't be published."
      : syncing
        ? origin === "file"
          ? "Your Markdown file edits are still syncing."
          : "Your draft edits are still syncing."
        : !online
          ? "You're offline. Publishing or discarding this draft needs a connection."
          : origin === "file"
            ? "You have unpublished edits from your Markdown file."
            : "You have unpublished draft edits for this doc.";

  return (
    <section aria-label="Unpublished draft" {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.row)}>
        <p {...stylex.props(styles.text)}>{message}</p>
        <div {...stylex.props(styles.actions)}>
          {confirmingDiscard ? (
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
          ) : blocked ? (
            <>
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
              <Button size="sm" variant="ghost" disabled={busy || !online} onClick={onDiscard}>
                Discard
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" disabled={disabled} onClick={onPublish}>
                Publish
              </Button>
              <Button size="sm" variant="outline" disabled={disabled} onClick={onReview}>
                Review
              </Button>
              <Button size="sm" variant="ghost" disabled={disabled} onClick={onDiscard}>
                Discard
              </Button>
            </>
          )}
        </div>
      </div>
      {error === undefined ? null : (
        <p role="alert" {...stylex.props(styles.error)}>
          {error}
        </p>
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
