import * as stylex from "@stylexjs/stylex";
import { FilePenLine, Lock } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
import type { FormatAgo } from "./home-blocks";
import {
  stripVisibleItems,
  unpublishedActionState,
  type UnpublishedReminderItem,
} from "./unpublished-reminder";
import { useUiCopy } from "../../lib/copy/context";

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
    borderRadius: radii.card,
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
    borderRadius: radii.pill,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.dink,
    display: "inline-flex",
    flexShrink: 0,
    fontSize: typeScale.small,
    fontWeight: 600,
    gap: "5px",
    paddingBlock: "2px",
    paddingInline: "8px",
    whiteSpace: "nowrap",
  },
  summary: {
    color: v5.ink,
    flex: { default: "1 1 180px", [NARROW]: "1 1 100%" },
    fontSize: typeScale.label,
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
  summaryStatus: {
    color: v5.ink2,
    marginInlineStart: "6px",
    display: "inline",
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
    borderRadius: radii.card,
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
    fontSize: typeScale.ui,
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
    fontSize: typeScale.ui,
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
    fontSize: typeScale.ui,
    fontWeight: 500,
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  meta: {
    color: v5.ink2,
    display: "block",
    fontSize: typeScale.small,
    marginTop: "1px",
  },
  confirmText: {
    color: v5.ink,
    flex: "1 1 200px",
    fontSize: typeScale.label,
    margin: 0,
  },
  error: {
    color: v5.danger,
    fontSize: typeScale.small,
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

/** Moves focus into `node`, only when the element that held it is gone. */
function focusFirstButton(node: HTMLElement | null | undefined) {
  if (document.activeElement !== null && document.activeElement !== document.body) return;
  node?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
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
  const ui = useUiCopy();
  const copy = ui.docs.unpublished;
  const { copiedId, markCopied } = useCopiedKey();
  const cancelBtnRef = useRef<HTMLButtonElement>(null);
  const discardBtnsRef = useRef(new Map<string, HTMLButtonElement>());
  const prevConfirmingRef = useRef<string | null>(confirmingDocId);
  const rowsRef = useRef(new Map<string, HTMLDivElement>());
  /** The row whose Publish or Discard may remove it, and its place in the list. */
  const actedRef = useRef<{ docId: string; index: number } | null>(null);

  useEffect(() => {
    const forget = () => {
      actedRef.current = null;
    };
    document.addEventListener("pointerdown", forget, true);
    document.addEventListener("keydown", forget, true);
    return () => {
      document.removeEventListener("pointerdown", forget, true);
      document.removeEventListener("keydown", forget, true);
    };
  }, []);

  useEffect(() => {
    const acted = actedRef.current;
    if (acted === null) return;
    if (items.some((item) => item.docId === acted.docId)) {
      const failed = busyDocId !== acted.docId && errorFor?.(acted.docId) !== undefined;
      if (failed) actedRef.current = null;
      return;
    }
    actedRef.current = null;
    const next = items[Math.min(acted.index, items.length - 1)];
    if (next !== undefined) focusFirstButton(rowsRef.current.get(next.docId));
  }, [items, busyDocId, errorFor]);

  useEffect(() => {
    const prev = prevConfirmingRef.current;
    prevConfirmingRef.current = confirmingDocId;
    if (confirmingDocId !== null && confirmingDocId !== prev) {
      cancelBtnRef.current?.focus();
    } else if (confirmingDocId === null && prev !== null) {
      discardBtnsRef.current.get(prev)?.focus();
    }
  }, [confirmingDocId]);

  return (
    <>
      {items.map((item, index) => {
        const confirming = confirmingDocId === item.docId;
        const busy = busyDocId === item.docId;
        const action = unpublishedActionState(
          {
            origin: item.origin,
            state: item.state,
            online,
            busy,
          },
          ui.docs.reminder,
        );
        const error = errorFor?.(item.docId);

        return (
          <div
            key={item.docId}
            ref={(node) => {
              if (node === null) rowsRef.current.delete(item.docId);
              else rowsRef.current.set(item.docId, node);
            }}
            {...stylex.props(styles.rowWrap, firstHasNoBorder && index === 0 && styles.rowFirst)}
          >
            {confirming ? (
              <div {...stylex.props(styles.row)}>
                <p {...stylex.props(styles.confirmText)}>{item.discardConfirmMessage}</p>
                <div {...stylex.props(styles.actions)}>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={action.discardDisabled}
                    onClick={() => {
                      actedRef.current = { docId: item.docId, index };
                      onConfirmDiscard();
                    }}
                  >
                    {item.discardConfirmLabel}
                  </Button>
                  <Button
                    ref={cancelBtnRef}
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={onCancelDiscard}
                  >
                    {copy.cancel}
                  </Button>
                </div>
              </div>
            ) : (
              <div {...stylex.props(styles.row)}>
                {action.blocked ? (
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
                    {action.statusNote === null ? "" : ` · ${action.statusNote}`}
                  </small>
                </div>
                <div {...stylex.props(styles.actions)}>
                  {action.blocked ? (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          onCopyText(item.docId);
                          markCopied(item.docId);
                        }}
                      >
                        {copiedId === item.docId ? copy.copied : copy.copyText}
                      </Button>
                      <Button
                        ref={(node) => {
                          if (node === null) discardBtnsRef.current.delete(item.docId);
                          else discardBtnsRef.current.set(item.docId, node);
                        }}
                        size="sm"
                        variant="ghost"
                        disabled={action.discardDisabled}
                        onClick={() => onDiscard(item.docId)}
                      >
                        {copy.discard}
                      </Button>
                    </>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={action.reviewDisabled}
                        onClick={() => onReview(item.docId)}
                      >
                        {copy.review}
                      </Button>
                      <span title={action.publishReason}>
                        <Button
                          size="sm"
                          disabled={action.publishDisabled}
                          onClick={() => {
                            actedRef.current = { docId: item.docId, index };
                            onPublish(item.docId);
                          }}
                          {...stylex.props(styles.pubBtn)}
                        >
                          {copy.publish}
                        </Button>
                      </span>
                      <Button
                        ref={(node) => {
                          if (node === null) discardBtnsRef.current.delete(item.docId);
                          else discardBtnsRef.current.set(item.docId, node);
                        }}
                        size="sm"
                        variant="ghost"
                        disabled={action.discardDisabled}
                        onClick={() => onDiscard(item.docId)}
                      >
                        {copy.discard}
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
  hidden?: boolean;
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
  hidden = false,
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
  const ui = useUiCopy();
  const copy = ui.docs.unpublished;
  const [trayOpen, setTrayOpen] = useState(false);
  const { copiedId, markCopied } = useCopiedKey();
  const reviewBtnRef = useRef<HTMLButtonElement>(null);
  const singleDiscardBtnRef = useRef<HTMLButtonElement>(null);
  const singleCancelBtnRef = useRef<HTMLButtonElement>(null);
  const { list, excludingOpenDoc } = stripVisibleItems(items, activeDocId);
  const visible = !hidden && list.length > 0;
  const only = list.length === 1 ? list[0]! : null;
  const newest = list[0] ?? null;

  const summaryText =
    only !== null
      ? excludingOpenDoc
        ? copy.otherOne({ title: only.title })
        : copy.one({ title: only.title })
      : excludingOpenDoc
        ? copy.otherMany({ count: list.length })
        : copy.many({ count: list.length });

  // The live region stays mounted while hidden and starts empty so screen readers announce the
  // mutation once per appearance and never re-announce on text or age updates.
  const [announcement, setAnnouncement] = useState("");
  const wasVisibleRef = useRef(false);
  useEffect(() => {
    if (visible && !wasVisibleRef.current) {
      wasVisibleRef.current = true;
      setAnnouncement(summaryText);
    } else if (!visible && wasVisibleRef.current) {
      wasVisibleRef.current = false;
      setAnnouncement("");
    }
  }, [visible, summaryText]);

  const barRef = useRef<HTMLDivElement>(null);
  const trayRef = useRef<HTMLElement>(null);
  const focusWasInTrayRef = useRef(false);
  useEffect(() => {
    if (visible && list.length > 1) return;
    focusWasInTrayRef.current = trayRef.current?.contains(document.activeElement) ?? false;
    setTrayOpen(false);
  }, [visible, list.length]);

  const prevTrayOpenRef = useRef(trayOpen);
  useEffect(() => {
    const closed = prevTrayOpenRef.current && !trayOpen;
    prevTrayOpenRef.current = trayOpen;
    if (!closed) return;
    if (list.length === 1 && focusWasInTrayRef.current) focusFirstButton(barRef.current);
    focusWasInTrayRef.current = false;
  }, [trayOpen, list.length]);

  const onlyConfirming = visible && only !== null && confirmingDocId === only.docId;
  const prevOnlyConfirmingRef = useRef(onlyConfirming);
  useEffect(() => {
    const prev = prevOnlyConfirmingRef.current;
    prevOnlyConfirmingRef.current = onlyConfirming;
    if (onlyConfirming && !prev) {
      singleCancelBtnRef.current?.focus();
    } else if (!onlyConfirming && prev) {
      singleDiscardBtnRef.current?.focus();
    }
  }, [onlyConfirming]);

  const onlyBusy = only !== null && busyDocId === only.docId;
  const onlyAction =
    only === null
      ? null
      : unpublishedActionState(
          {
            origin: only.origin,
            state: only.state,
            online,
            busy: onlyBusy,
          },
          ui.docs.reminder,
        );
  const onlyError = only === null ? undefined : errorFor?.(only.docId);

  return (
    <>
      <div aria-live="polite" aria-atomic="true" {...stylex.props(styles.srOnly)}>
        {announcement}
      </div>
      {visible && newest !== null ? (
        <aside
          aria-label={copy.region}
          onKeyDown={(event) => {
            if (trayOpen && event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              if (confirmingDocId !== null) {
                onCancelDiscard();
                return;
              }
              setTrayOpen(false);
              reviewBtnRef.current?.focus();
            }
          }}
          {...stylex.props(styles.footer)}
        >
          {trayOpen ? (
            <section ref={trayRef} aria-label={copy.listRegion} {...stylex.props(styles.tray)}>
              <header {...stylex.props(styles.trayHead)}>{ui.docs.unpublished.onlyYou}</header>
              <UnpublishedDocRows
                items={list}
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

          <div ref={barRef} {...stylex.props(styles.bar)}>
            {only !== null && onlyAction !== null && onlyConfirming ? (
              <>
                <p {...stylex.props(styles.confirmText)}>{only.discardConfirmMessage}</p>
                <div {...stylex.props(styles.actions)}>
                  <Button
                    size="sm"
                    variant="destructive"
                    disabled={onlyAction.discardDisabled}
                    onClick={onConfirmDiscard}
                  >
                    {only.discardConfirmLabel}
                  </Button>
                  <Button
                    ref={singleCancelBtnRef}
                    size="sm"
                    variant="ghost"
                    disabled={onlyBusy}
                    onClick={onCancelDiscard}
                  >
                    {copy.cancel}
                  </Button>
                </div>
              </>
            ) : (
              <>
                <span {...stylex.props(styles.pill)}>
                  <FilePenLine size={11} aria-hidden />
                  {excludingOpenDoc
                    ? copy.moreUnpublished({ count: list.length })
                    : copy.unpublishedCount({ count: list.length })}
                </span>
                <span {...stylex.props(styles.summary)}>
                  {summaryText}
                  {only !== null && onlyAction !== null ? (
                    <>
                      <span {...stylex.props(styles.summaryMuted)}>
                        · {only.originLabel}, {formatAgo(only.savedAt, nowMs)}
                      </span>
                      {!onlyAction.blocked && onlyAction.statusNote !== null ? (
                        <span {...stylex.props(styles.summaryStatus)}>
                          · {onlyAction.statusNote}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    <span {...stylex.props(styles.summaryMuted)}>
                      · {newest.title}, {formatAgo(newest.savedAt, nowMs)}
                    </span>
                  )}
                </span>
                <div {...stylex.props(styles.actions)}>
                  {only !== null && onlyAction !== null ? (
                    onlyAction.blocked ? (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => {
                            onCopyText(only.docId);
                            markCopied(only.docId);
                          }}
                        >
                          {copiedId === only.docId ? copy.copied : copy.copyText}
                        </Button>
                        <Button
                          ref={singleDiscardBtnRef}
                          size="sm"
                          variant="ghost"
                          disabled={onlyAction.discardDisabled}
                          onClick={() => onDiscard(only.docId)}
                        >
                          {copy.discard}
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={onlyAction.reviewDisabled}
                          onClick={() => onReview(only.docId)}
                        >
                          {copy.review}
                        </Button>
                        <span title={onlyAction.publishReason}>
                          <Button
                            size="sm"
                            disabled={onlyAction.publishDisabled}
                            onClick={() => onPublish(only.docId)}
                            {...stylex.props(styles.pubBtn)}
                          >
                            {copy.publish}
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
                      {trayOpen ? copy.close : copy.review}
                    </Button>
                  )}
                  <Button size="sm" variant="ghost" onClick={onHideForToday}>
                    {copy.hideToday}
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
      ) : null}
    </>
  );
}
