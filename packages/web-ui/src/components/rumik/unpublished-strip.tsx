import * as stylex from "@stylexjs/stylex";
import { FilePenLine, Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import type { FormatAgo } from "./home-blocks";
import { stripVisibleItems, type UnpublishedReminderItem } from "./unpublished-reminder";

const NARROW = "@container (max-width: 560px)";

const styles = stylex.create({
  srOnly: {
    borderWidth: 0,
    clipPath: "inset(50%)",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    padding: 0,
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
  footer: {
    backgroundColor: v5.bg,
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    boxSizing: "border-box",
    containerType: "inline-size",
    display: "flex",
    flex: "0 0 auto",
    flexDirection: "column",
    gap: "8px",
    maxWidth: "100%",
    minWidth: 0,
    paddingBlockStart: "8px",
    paddingBlockEnd: "max(8px, env(safe-area-inset-bottom))",
    paddingInline: { default: "14px", "@media (max-width: 560px)": "10px" },
    width: "100%",
  },
  bar: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.dline,
    borderRadius: "10px",
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px 10px",
    maxWidth: "100%",
    minWidth: 0,
    paddingBlock: "7px",
    paddingInline: "12px 8px",
    width: "100%",
  },
  pill: {
    alignItems: "center",
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "999px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.dink,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: "11px",
    fontWeight: 600,
    gap: "5px",
    paddingBlock: "2px",
    paddingInline: "8px",
    whiteSpace: "nowrap",
  },
  summary: {
    color: v5.ink,
    flex: { default: "1 1 180px", [NARROW]: "1 1 100%" },
    fontSize: "12.5px",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: { default: "nowrap", [NARROW]: "normal" },
  },
  summaryMuted: {
    color: v5.ink2,
    marginInlineStart: "6px",
    display: { default: "inline", [NARROW]: "none" },
  },
  actions: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
    marginInlineStart: { default: "auto", [NARROW]: 0 },
  },
  pubBtn: {
    backgroundColor: v5.pub,
    borderColor: v5.pub,
    color: v5.pubInk,
    fontWeight: 600,
  },
  tray: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "12px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.shadow,
    display: "flex",
    flexDirection: "column",
    maxHeight: "min(320px, 45dvh)",
    overflowY: "auto",
    width: "100%",
  },
  trayHead: {
    color: v5.ink,
    fontSize: "13px",
    fontWeight: 600,
    paddingBlock: "10px 8px",
    paddingInline: "14px",
  },
  rowWrap: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingBlock: "10px",
    paddingInline: "14px",
  },
  rowFirst: {
    borderTopStyle: "none",
  },
  row: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px 10px",
  },
  icon: {
    color: v5.dink,
    flexShrink: 0,
  },
  info: {
    flex: "1 1 180px",
    minWidth: 0,
  },
  titleBtn: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "block",
    fontFamily: "inherit",
    fontSize: "13px",
    fontWeight: 500,
    maxWidth: "100%",
    overflow: "hidden",
    padding: 0,
    textAlign: "left",
    textDecoration: { ":hover": "underline", default: "none" },
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  titleStatic: {
    color: v5.ink2,
    display: "block",
    fontSize: "13px",
    fontWeight: 500,
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  meta: {
    color: v5.ink2,
    display: "block",
    fontSize: "12px",
    marginTop: "1px",
  },
  confirmText: {
    color: v5.ink,
    flex: "1 1 200px",
    fontSize: "12.5px",
    margin: 0,
  },
  error: {
    color: v5.danger,
    fontSize: "12px",
    margin: 0,
  },
});

function useCopiedKey() {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );
  const markCopied = (id: string) => {
    setCopiedId(id);
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setCopiedId(null), 1500);
  };
  return { copiedId, markCopied };
}

export type UnpublishedDocRowsProps = {
  items: readonly UnpublishedReminderItem[];
  online: boolean;
  nowMs: number;
  formatAgo: FormatAgo;
  busyDocId?: string | null;
  confirmingDocId?: string | null;
  errorFor?: (docId: string) => string | undefined;
  firstHasNoBorder?: boolean;
  onOpen(docId: string): void;
  onReview(docId: string): void;
  onPublish(docId: string): void;
  onDiscard(docId: string): void;
  onConfirmDiscard(): void;
  onCancelDiscard(): void;
  onCopyText(docId: string): void;
};

export function UnpublishedDocRows({
  items,
  online,
  nowMs,
  formatAgo,
  busyDocId = null,
  confirmingDocId = null,
  errorFor,
  firstHasNoBorder = false,
  onOpen,
  onReview,
  onPublish,
  onDiscard,
  onConfirmDiscard,
  onCancelDiscard,
  onCopyText,
}: UnpublishedDocRowsProps) {
  const { copiedId, markCopied } = useCopiedKey();
  return (
    <>
      {items.map((item, index) => {
        const confirming = confirmingDocId === item.docId;
        const busy = busyDocId === item.docId;
        const blocked = item.state === "noAccess";
        const syncing = !blocked && item.state === "syncing";
        const offlineBlocked = !online;
        const publishDisabled = busy || offlineBlocked || syncing;
        const discardDisabled = busy || syncing || (!online && item.origin !== "offline");
        const publishReason = syncing
          ? "Still syncing. Try again in a moment."
          : offlineBlocked
            ? "You're offline. Publishing needs a connection."
            : undefined;
        const statusNote = blocked
          ? "Can't be published"
          : syncing
            ? "Still syncing"
            : offlineBlocked
              ? "Offline — reconnect to publish"
              : null;
        const error = errorFor?.(item.docId);

        return (
          <div
            key={item.docId}
            {...stylex.props(styles.rowWrap, firstHasNoBorder && index === 0 && styles.rowFirst)}
          >
            {confirming ? (
              <div {...stylex.props(styles.row)}>
                <p {...stylex.props(styles.confirmText)}>{item.discardConfirmMessage}</p>
                <div {...stylex.props(styles.actions)}>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={discardDisabled}
                    onClick={onConfirmDiscard}
                  >
                    {item.discardConfirmLabel}
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy} onClick={onCancelDiscard}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <div {...stylex.props(styles.row)}>
                {blocked ? (
                  <Lock size={14} aria-hidden {...stylex.props(styles.icon)} />
                ) : (
                  <FilePenLine size={14} aria-hidden {...stylex.props(styles.icon)} />
                )}
                <div {...stylex.props(styles.info)}>
                  {item.canOpen ? (
                    <button
                      type="button"
                      onClick={() => onOpen(item.docId)}
                      {...stylex.props(styles.titleBtn)}
                    >
                      {item.title}
                    </button>
                  ) : (
                    <span {...stylex.props(styles.titleStatic)}>{item.title}</span>
                  )}
                  <small {...stylex.props(styles.meta)}>
                    {item.originLabel} · {formatAgo(item.savedAt, nowMs)}
                    {statusNote === null ? "" : ` · ${statusNote}`}
                  </small>
                </div>
                <div {...stylex.props(styles.actions)}>
                  {blocked ? (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          onCopyText(item.docId);
                          markCopied(item.docId);
                        }}
                      >
                        {copiedId === item.docId ? "Copied" : "Copy text"}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={discardDisabled}
                        onClick={() => onDiscard(item.docId)}
                      >
                        Discard
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || syncing || (!online && item.origin !== "offline")}
                        onClick={() => onReview(item.docId)}
                      >
                        Review
                      </Button>
                      <span title={publishReason}>
                        <Button
                          size="sm"
                          disabled={publishDisabled}
                          onClick={() => onPublish(item.docId)}
                          {...stylex.props(styles.pubBtn)}
                        >
                          Publish
                        </Button>
                      </span>
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={discardDisabled}
                        onClick={() => onDiscard(item.docId)}
                      >
                        Discard
                      </Button>
                    </>
                  )}
                </div>
              </div>
            )}
            {error === undefined ? null : (
              <p role="alert" {...stylex.props(styles.error)}>
                {error}
              </p>
            )}
          </div>
        );
      })}
    </>
  );
}

export type UnpublishedStripProps = {
  items: readonly UnpublishedReminderItem[];
  activeDocId?: string | null;
  online: boolean;
  nowMs: number;
  formatAgo: FormatAgo;
  busyDocId?: string | null;
  confirmingDocId?: string | null;
  errorFor?: (docId: string) => string | undefined;
  onOpen(docId: string): void;
  onReview(docId: string): void;
  onPublish(docId: string): void;
  onDiscard(docId: string): void;
  onConfirmDiscard(): void;
  onCancelDiscard(): void;
  onCopyText(docId: string): void;
  onHideForToday(): void;
};

export function UnpublishedStrip({
  items,
  activeDocId = null,
  online,
  nowMs,
  formatAgo,
  busyDocId = null,
  confirmingDocId = null,
  errorFor,
  onOpen,
  onReview,
  onPublish,
  onDiscard,
  onConfirmDiscard,
  onCancelDiscard,
  onCopyText,
  onHideForToday,
}: UnpublishedStripProps) {
  const [trayOpen, setTrayOpen] = useState(false);
  const { copiedId, markCopied } = useCopiedKey();
  const reviewBtnRef = useRef<HTMLButtonElement>(null);
  const { list, excludingOpenDoc } = stripVisibleItems(items, activeDocId);
  const visible = list.length > 0;
  const only = list.length === 1 ? list[0]! : null;
  const newest = list[0] ?? null;

  const summaryText =
    only !== null
      ? excludingOpenDoc
        ? `You have 1 other document with unpublished changes: ${only.title}`
        : `You have unpublished changes in ${only.title}`
      : excludingOpenDoc
        ? `You have ${list.length} other documents with unpublished changes`
        : `You have ${list.length} documents with unpublished changes`;

  // Announce politely ONCE when the strip appears, never re-announcing on text or age updates.
  const [announcement, setAnnouncement] = useState(() => (visible ? summaryText : ""));
  const wasVisibleRef = useRef(visible);
  useEffect(() => {
    if (visible && !wasVisibleRef.current) {
      wasVisibleRef.current = true;
      setAnnouncement(summaryText);
    } else if (!visible) {
      wasVisibleRef.current = false;
      setAnnouncement("");
    }
  }, [visible, summaryText]);

  useEffect(() => {
    if (list.length <= 1) setTrayOpen(false);
  }, [list.length]);

  useEffect(() => {
    if (!trayOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setTrayOpen(false);
      reviewBtnRef.current?.focus();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [trayOpen]);

  if (!visible || newest === null) return null;

  const onlyConfirming = only !== null && confirmingDocId === only.docId;
  const onlyBusy = only !== null && busyDocId === only.docId;
  const onlyBlocked = only !== null && only.state === "noAccess";
  const onlySyncing = only !== null && !onlyBlocked && only.state === "syncing";
  const onlyPublishDisabled = onlyBusy || !online || onlySyncing;
  const onlyDiscardDisabled =
    onlyBusy || onlySyncing || (only !== null && !online && only.origin !== "offline");
  const onlyPublishReason = onlySyncing
    ? "Still syncing. Try again in a moment."
    : !online
      ? "You're offline. Publishing needs a connection."
      : undefined;
  const onlyError = only === null ? undefined : errorFor?.(only.docId);

  return (
    <aside aria-label="Unpublished changes" {...stylex.props(styles.footer)}>
      <div role="status" aria-live="polite" aria-atomic="true" {...stylex.props(styles.srOnly)}>
        {announcement}
      </div>
      {trayOpen ? (
        <section aria-label="Documents with unpublished changes" {...stylex.props(styles.tray)}>
          <header {...stylex.props(styles.trayHead)}>Only you can see these changes</header>
          <UnpublishedDocRows
            items={items}
            online={online}
            nowMs={nowMs}
            formatAgo={formatAgo}
            busyDocId={busyDocId}
            confirmingDocId={confirmingDocId}
            errorFor={errorFor}
            onOpen={(docId) => {
              setTrayOpen(false);
              onOpen(docId);
            }}
            onReview={(docId) => {
              setTrayOpen(false);
              onReview(docId);
            }}
            onPublish={onPublish}
            onDiscard={onDiscard}
            onConfirmDiscard={onConfirmDiscard}
            onCancelDiscard={onCancelDiscard}
            onCopyText={onCopyText}
          />
        </section>
      ) : null}

      <div {...stylex.props(styles.bar)}>
        {only !== null && onlyConfirming ? (
          <>
            <p {...stylex.props(styles.confirmText)}>{only.discardConfirmMessage}</p>
            <div {...stylex.props(styles.actions)}>
              <Button
                size="sm"
                variant="destructive"
                disabled={onlyDiscardDisabled}
                onClick={onConfirmDiscard}
              >
                {only.discardConfirmLabel}
              </Button>
              <Button size="sm" variant="ghost" disabled={onlyBusy} onClick={onCancelDiscard}>
                Cancel
              </Button>
            </div>
          </>
        ) : (
          <>
            <span {...stylex.props(styles.pill)}>
              <FilePenLine size={11} aria-hidden />
              {list.length} {excludingOpenDoc ? "more " : ""}unpublished
            </span>
            <span {...stylex.props(styles.summary)}>
              {summaryText}
              {only !== null ? (
                <span {...stylex.props(styles.summaryMuted)}>
                  · {only.originLabel}, {formatAgo(only.savedAt, nowMs)}
                  {!online ? " · Offline — reconnect to publish" : ""}
                  {onlySyncing ? " · Still syncing" : ""}
                </span>
              ) : (
                <span {...stylex.props(styles.summaryMuted)}>
                  · {newest.title}, {formatAgo(newest.savedAt, nowMs)}
                </span>
              )}
            </span>
            <div {...stylex.props(styles.actions)}>
              {only !== null ? (
                onlyBlocked ? (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => {
                        onCopyText(only.docId);
                        markCopied(only.docId);
                      }}
                    >
                      {copiedId === only.docId ? "Copied" : "Copy text"}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={onlyDiscardDisabled}
                      onClick={() => onDiscard(only.docId)}
                    >
                      Discard
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={onlyBusy || onlySyncing || (!online && only.origin !== "offline")}
                      onClick={() => onReview(only.docId)}
                    >
                      Review
                    </Button>
                    <span title={onlyPublishReason}>
                      <Button
                        size="sm"
                        disabled={onlyPublishDisabled}
                        onClick={() => onPublish(only.docId)}
                        {...stylex.props(styles.pubBtn)}
                      >
                        Publish
                      </Button>
                    </span>
                  </>
                )
              ) : (
                <Button
                  ref={reviewBtnRef}
                  size="sm"
                  variant="outline"
                  aria-expanded={trayOpen}
                  onClick={() => setTrayOpen((open) => !open)}
                >
                  {trayOpen ? "Close" : "Review"}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={onHideForToday}>
                Hide for today
              </Button>
            </div>
          </>
        )}
      </div>
      {onlyError === undefined ? null : (
        <p role="alert" {...stylex.props(styles.error)}>
          {onlyError}
        </p>
      )}
    </aside>
  );
}
