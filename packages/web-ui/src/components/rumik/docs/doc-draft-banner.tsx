import * as stylex from "@stylexjs/stylex";
import { FilePenLine, Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import {
  unpublishedActionState,
  type UnpublishedReminderOrigin,
  type UnpublishedReminderState,
} from "../unpublished-reminder";

const styles = stylex.create({
  root: {
    backgroundColor: v5.surf,
    borderColor: v5.dline,
    borderRadius: radii.card,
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
    fontSize: typeScale.ui,
    fontWeight: 500,
    margin: 0,
  },
  text: { color: v5.ink2, fontSize: typeScale.label, margin: 0 },
  label: { color: v5.ink, fontSize: typeScale.label, fontWeight: 500 },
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
  secondaryRow: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    justifyContent: "space-between",
    paddingTop: "8px",
  },
  error: { color: v5.danger, fontSize: typeScale.label, margin: 0 },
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

export type DocDraftBannerProps =
  | {
      errorOnly: true;
      error?: string;
      canRetry?: boolean;
      onRetry?(): void;
    }
  | {
      errorOnly?: false;
      origin: UnpublishedReminderOrigin;
      state: UnpublishedReminderState;
      archived?: boolean;
      online: boolean;
      busy?: boolean;
      merging?: boolean;
      confirmingDiscard?: boolean;
      detail: string;
      confirmMessage: string;
      confirmLabel: string;
      error?: string;
      canRetry?: boolean;
      onRetry?(): void;
      onPublish?(): void;
      onReview?(): void;
      onDiscard?(): void;
      onConfirmDiscard?(): void;
      onCancelDiscard?(): void;
      onCopyText?(): void;
      secondaryAction?: {
        text: string;
        label: string;
        disabled?: boolean;
        onAction(): void;
      };
    };

export function DocDraftBanner(props: DocDraftBannerProps) {
  const { copiedId, markCopied } = useCopiedFeedback();
  const discardBtnRef = useRef<HTMLButtonElement>(null);
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const confirmingDiscard = props.errorOnly === true ? false : props.confirmingDiscard === true;
  const prevConfirmingRef = useRef(confirmingDiscard);

  useEffect(() => {
    const prev = prevConfirmingRef.current;
    prevConfirmingRef.current = confirmingDiscard;
    if (confirmingDiscard && !prev) {
      cancelBtnRef.current?.focus();
    } else if (!confirmingDiscard && prev) {
      discardBtnRef.current?.focus();
    }
  }, [confirmingDiscard]);

  if (props.errorOnly === true) {
    if (props.error === undefined) return null;
    return (
      <section
        aria-label="Unpublished changes"
        {...stylex.props(styles.root, styles.rootErrorOnly)}
      >
        <div {...stylex.props(styles.errorRow)}>
          <p role="alert" {...stylex.props(styles.error)}>
            {props.error}
          </p>
          {props.canRetry && props.onRetry !== undefined ? (
            <Button size="sm" variant="outline" onClick={props.onRetry}>
              Try again
            </Button>
          ) : null}
        </div>
      </section>
    );
  }

  const {
    origin,
    state,
    archived = false,
    online,
    busy = false,
    merging = false,
    detail,
    confirmMessage,
    confirmLabel,
    error,
    canRetry = false,
    onRetry,
    onPublish,
    onReview,
    onDiscard,
    onConfirmDiscard,
    onCancelDiscard,
    onCopyText,
    secondaryAction,
  } = props;

  const action = unpublishedActionState({ origin, state, archived, online, busy, merging });
  const heading = confirmingDiscard
    ? confirmMessage
    : "You have unpublished changes in this document";

  return (
    <section aria-label="Unpublished changes" {...stylex.props(styles.root)}>
      <div {...stylex.props(styles.row)}>
        <div {...stylex.props(styles.lead)}>
          {action.blocked ? (
            <Lock size={15} aria-hidden {...stylex.props(styles.icon)} />
          ) : (
            <FilePenLine size={15} aria-hidden {...stylex.props(styles.icon)} />
          )}
          <div {...stylex.props(styles.copy)}>
            <p {...stylex.props(styles.heading)}>{heading}</p>
            {confirmingDiscard ? null : <p {...stylex.props(styles.text)}>{detail}</p>}
          </div>
        </div>
        <div {...stylex.props(styles.actions)}>
          {confirmingDiscard ? (
            <>
              <Button
                size="sm"
                variant="destructive"
                disabled={action.discardDisabled}
                onClick={onConfirmDiscard}
              >
                {confirmLabel}
              </Button>
              <Button
                ref={cancelBtnRef}
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={onCancelDiscard}
              >
                Cancel
              </Button>
            </>
          ) : action.blocked ? (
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
                <Button
                  ref={discardBtnRef}
                  size="sm"
                  variant="ghost"
                  disabled={action.discardDisabled}
                  onClick={onDiscard}
                >
                  Discard
                </Button>
              )}
            </>
          ) : (
            <>
              {onDiscard === undefined ? null : (
                <Button
                  ref={discardBtnRef}
                  size="sm"
                  variant="ghost"
                  disabled={action.discardDisabled}
                  onClick={onDiscard}
                >
                  Discard
                </Button>
              )}
              {onReview === undefined ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={action.reviewDisabled}
                  onClick={onReview}
                >
                  See changes
                </Button>
              )}
              {onPublish === undefined ? null : (
                <span title={action.publishReason}>
                  <Button
                    size="sm"
                    disabled={action.publishDisabled}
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
      {!confirmingDiscard && secondaryAction !== undefined ? (
        <div {...stylex.props(styles.secondaryRow)}>
          <p {...stylex.props(styles.text)}>{secondaryAction.text}</p>
          <Button
            size="sm"
            variant="outline"
            disabled={secondaryAction.disabled}
            onClick={secondaryAction.onAction}
          >
            {secondaryAction.label}
          </Button>
        </div>
      ) : null}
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
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const discardBtnsRef = useRef(new Map<string, HTMLButtonElement>());
  const prevConfirmingRef = useRef<string | null>(confirmingKey);

  useEffect(() => {
    const prev = prevConfirmingRef.current;
    prevConfirmingRef.current = confirmingKey;
    if (confirmingKey !== null && confirmingKey !== prev) {
      cancelBtnRef.current?.focus();
    } else if (confirmingKey === null && prev !== null) {
      discardBtnsRef.current.get(prev)?.focus();
    }
  }, [confirmingKey]);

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
                  <Button
                    ref={cancelBtnRef}
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={onCancelDiscard}
                  >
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
                    ref={(node) => {
                      if (node === null) discardBtnsRef.current.delete(item.key);
                      else discardBtnsRef.current.set(item.key, node);
                    }}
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
