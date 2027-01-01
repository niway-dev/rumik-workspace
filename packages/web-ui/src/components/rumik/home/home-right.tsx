import * as stylex from "@stylexjs/stylex";
import { Clock, FileText, Mic, Pin, PinOff, StickyNote } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { isComposingKey } from "../../../hooks/use-keyboard-layer";
import { HomeLink } from "./home-link";
import type { HomeFit } from "./fit-home";
import type { HomeScreenCopy } from "./home-screen-copy";
import type {
  HomeScreenDoc,
  HomeScreenInboxItem,
  HomeScreenLinks,
  HomeScreenPinnedItem,
  HomeScreenPrivateItem,
  HomeScreenPrivateTab,
  HomeScreenStagedChanges,
} from "./home-screen-types";

const styles = stylex.create({
  focusRing: {
    outlineColor: { ":focus-visible": v5Accent.acc },
    outlineOffset: "0.0625rem",
    outlineStyle: { default: "none", ":focus-visible": "solid" },
    outlineWidth: "0.125rem",
  },
  header: {
    alignItems: "center",
    display: "flex",
    flexShrink: 0,
    gap: "0.5rem",
    paddingInlineEnd: "0.5rem",
    paddingInlineStart: "1rem",
  },
  headerTitle: {
    color: v5.ink,
    fontSize: "0.8125rem",
    fontWeight: 600,
    margin: 0,
    whiteSpace: "nowrap",
  },
  count: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "0.6875rem" },
  spacer: { flex: "1 1 0" },
  inboxEmpty: {
    color: v5.ink2,
    fontSize: "0.7812rem",
    paddingInlineEnd: "0.5rem",
    whiteSpace: "nowrap",
  },
  inboxRow: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexShrink: 0,
    fontFamily: "inherit",
    gap: "0.625rem",
    paddingInlineEnd: "0.75rem",
    paddingInlineStart: "1rem",
    textAlign: "left",
    width: "100%",
  },
  avatar: {
    alignItems: "center",
    backgroundColor: v5.hov,
    borderColor: v5.line,
    borderRadius: "50%",
    borderStyle: "solid",
    borderWidth: "0.0625rem",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "0.5625rem",
    height: "1.375rem",
    justifyContent: "center",
    width: "1.375rem",
  },
  avatarAgent: { backgroundColor: v5.agentBg, color: v5.agent },
  inboxBody: { display: "flex", flex: 1, flexDirection: "column", minWidth: 0 },
  inboxTitle: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  inboxSubtitle: {
    color: v5.ink2,
    fontSize: "0.75rem",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  inboxAge: {
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "0.6875rem",
  },
  unreadDot: { borderRadius: "50%", flexShrink: 0, height: "0.375rem", width: "0.375rem" },
  unreadOff: { backgroundColor: "transparent" },
  unreadOn: { backgroundColor: v5Accent.acc },
  agents: { marginTop: "0.375rem" },
  subsectionHeader: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "0.0625rem",
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    gap: "0.5rem",
    paddingInlineEnd: "0.5rem",
    paddingInlineStart: "1rem",
  },
  subsectionTitle: {
    color: v5.ink,
    fontSize: "0.8125rem",
    fontWeight: 600,
    margin: 0,
    whiteSpace: "nowrap",
  },
  privateHeader: {
    alignItems: "center",
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    gap: "0.25rem",
    paddingInlineEnd: "0.5rem",
    paddingInlineStart: "0.5rem",
  },
  privateTabs: {
    alignItems: "center",
    alignSelf: "stretch",
    display: "flex",
    gap: "0.25rem",
  },
  privateHeaderBorder: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "0.0625rem",
  },
  tab: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderStyle: "none",
    color: { default: v5.ink2, ":hover": v5.ink },
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: "0.8125rem",
    fontWeight: 500,
    gap: "0.375rem",
    height: "100%",
    paddingInline: "0.5rem",
    position: "relative",
    whiteSpace: "nowrap",
  },
  tabOn: {
    color: v5.ink,
    "::after": {
      backgroundColor: v5Accent.acc,
      bottom: 0,
      content: "''",
      height: "0.125rem",
      left: "0.5rem",
      position: "absolute",
      right: "0.5rem",
    },
  },
  listBlock: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "0.0625rem",
    flexShrink: 0,
    paddingBlock: "0.25rem",
  },
  emptyLine: {
    alignItems: "center",
    color: v5.ink2,
    display: "flex",
    fontSize: "0.8125rem",
    paddingInline: "1rem",
  },
  privateRow: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexShrink: 0,
    fontFamily: "inherit",
    gap: "0.625rem",
    paddingInlineEnd: "0.75rem",
    paddingInlineStart: "1rem",
    textAlign: "left",
    width: "100%",
  },
  privateIcon: { color: v5.dink, flexShrink: 0 },
  rowIcon: { color: v5.ink2, flexShrink: 0 },
  rowTitle: {
    flex: 1,
    fontSize: "0.8125rem",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  rowAge: {
    color: v5.ink3,
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "0.6875rem",
  },
  pinnedRow: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flexShrink: 0,
    gap: "0.25rem",
    paddingInlineEnd: "0.25rem",
    paddingInlineStart: "1rem",
  },
  pinnedOpen: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flex: 1,
    fontFamily: "inherit",
    fontSize: "0.8125rem",
    gap: "0.625rem",
    height: "100%",
    minWidth: 0,
    padding: 0,
    textAlign: "left",
  },
  unpin: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    borderRadius: "0.25rem",
    color: { default: v5.ink3, ":hover": v5.ink },
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    height: "1.5rem",
    justifyContent: "center",
    padding: 0,
    width: "1.5rem",
  },
  docsRow: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    flexShrink: 0,
    fontFamily: "inherit",
    gap: "0.625rem",
    paddingInlineEnd: "0.75rem",
    paddingInlineStart: "1rem",
    textAlign: "left",
    width: "100%",
  },
  docsHeader: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "0.0625rem",
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    gap: "0.5rem",
    paddingInlineEnd: "0.5rem",
    paddingInlineStart: "1rem",
  },
  noteWrap: {
    boxSizing: "border-box",
    display: "flex",
    flexShrink: 0,
    paddingBlock: "0.5rem 0.75rem",
    paddingInline: "0.75rem",
  },
  noteBox: {
    alignItems: "center",
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "0.5rem",
    borderStyle: "solid",
    borderWidth: "0.0625rem",
    boxSizing: "border-box",
    display: "flex",
    flex: 1,
    gap: "0.125rem",
    minHeight: 0,
    minWidth: 0,
    paddingInlineEnd: "0.25rem",
    paddingInlineStart: "0.6875rem",
    ":focus-within": {
      outlineColor: v5Accent.acc,
      outlineOffset: "0.0625rem",
      outlineStyle: "solid",
      outlineWidth: "0.125rem",
    },
  },
  noteBoxBig: {
    alignItems: "flex-end",
    paddingBlockEnd: "0.25rem",
  },
  noteInput: {
    backgroundColor: "transparent",
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink,
    flex: 1,
    fontFamily: "inherit",
    fontSize: "0.8125rem",
    height: "100%",
    minWidth: 0,
    outlineStyle: "none",
    padding: 0,
    "::placeholder": { color: v5.ink2, opacity: 1 },
  },
  noteTextarea: {
    backgroundColor: "transparent",
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink,
    flex: 1,
    fontFamily: "inherit",
    fontSize: "0.8125rem",
    height: "100%",
    lineHeight: 1.5,
    minWidth: 0,
    outlineStyle: "none",
    paddingBlock: "0.5625rem",
    paddingInline: 0,
    resize: "none",
    "::placeholder": { color: v5.ink2, opacity: 1 },
  },
  noteButton: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderStyle: "none",
    borderRadius: "0.375rem",
    color: v5.dink,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    height: "1.75rem",
    justifyContent: "center",
    padding: 0,
    width: "1.75rem",
  },
  column: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
  },
});

function InboxRow({
  item,
  copy,
  height,
  onClick,
}: {
  item: HomeScreenInboxItem;
  copy: HomeScreenCopy;
  height: number;
  onClick: () => void;
}) {
  const unread = item.unread === true;
  return (
    <button
      type="button"
      aria-label={`${unread ? copy.inboxUnread : copy.inboxRead}, ${item.title}, ${item.subtitle}, ${item.ageLabel}`}
      onClick={onClick}
      {...stylex.props(styles.inboxRow, styles.focusRing)}
      style={{ height: `${height}px` }}
    >
      <span aria-hidden {...stylex.props(styles.avatar, item.agent === true && styles.avatarAgent)}>
        {item.actorLabel}
      </span>
      <span {...stylex.props(styles.inboxBody)}>
        <span {...stylex.props(styles.inboxTitle)} style={{ fontWeight: unread ? 600 : 400 }}>
          {item.title}
        </span>
        <span {...stylex.props(styles.inboxSubtitle)}>{item.subtitle}</span>
      </span>
      <span {...stylex.props(styles.inboxAge)}>{item.ageLabel}</span>
      <span
        aria-hidden
        {...stylex.props(styles.unreadDot, unread ? styles.unreadOn : styles.unreadOff)}
      />
    </button>
  );
}

export function HomeInbox({
  fit,
  copy,
  links,
  items,
  agentItems,
  onOpenItem,
  onOpenAgent,
}: {
  fit: HomeFit;
  copy: HomeScreenCopy;
  links?: HomeScreenLinks;
  items: HomeScreenInboxItem[];
  agentItems: HomeScreenInboxItem[];
  onOpenItem(item: HomeScreenInboxItem): void;
  onOpenAgent(item: HomeScreenInboxItem): void;
}) {
  const cut = fit.inbox.shown < items.length;
  return (
    <>
      <div {...stylex.props(styles.header)} style={{ height: `${fit.sizes.tabsBar}px` }}>
        <h2 {...stylex.props(styles.headerTitle)}>{copy.inbox}</h2>
        {items.length > 0 ? <span {...stylex.props(styles.count)}>{items.length}</span> : null}
        <span {...stylex.props(styles.spacer)} />
        {items.length === 0 ? (
          <span {...stylex.props(styles.inboxEmpty)}>{copy.inboxEmpty}</span>
        ) : (
          <HomeLink slot={links?.inbox} label={cut ? copy.seeAll : copy.open} />
        )}
      </div>
      {items.slice(0, fit.inbox.shown).map((item) => (
        <InboxRow
          key={item.id}
          item={item}
          copy={copy}
          height={fit.sizes.inboxRow}
          onClick={() => onOpenItem(item)}
        />
      ))}
      {fit.agents.shown > 0 ? (
        <section aria-label={copy.agentsTitle} {...stylex.props(styles.agents)}>
          <div
            {...stylex.props(styles.subsectionHeader)}
            style={{ height: `${fit.sizes.sectionHeader}px` }}
          >
            <h3 {...stylex.props(styles.subsectionTitle)}>{copy.agentsTitle}</h3>
            <span {...stylex.props(styles.count)}>{agentItems.length}</span>
          </div>
          {agentItems.slice(0, fit.agents.shown).map((item) => (
            <InboxRow
              key={item.id}
              item={item}
              copy={copy}
              height={fit.sizes.inboxRow}
              onClick={() => onOpenAgent(item)}
            />
          ))}
        </section>
      ) : null}
    </>
  );
}

function PrivateRowButton({
  item,
  copy,
  nowMs,
  formatAgo,
  height,
  onOpen,
}: {
  item: HomeScreenPrivateItem;
  copy: HomeScreenCopy;
  nowMs: number;
  formatAgo: (updatedAt: number, nowMs: number) => string;
  height: number;
  onOpen: () => void;
}) {
  const title =
    item.title !== "" ? item.title : item.kind === "note" ? copy.untitledNote : copy.untitledDoc;
  return (
    <button
      type="button"
      onClick={onOpen}
      {...stylex.props(styles.privateRow, styles.focusRing)}
      style={{ height: `${height}px` }}
    >
      {item.kind === "note" ? (
        <StickyNote size={14} aria-hidden {...stylex.props(styles.privateIcon)} />
      ) : (
        <FileText size={14} aria-hidden {...stylex.props(styles.privateIcon)} />
      )}
      <span {...stylex.props(styles.rowTitle)}>{title}</span>
      <span {...stylex.props(styles.rowAge)}>{formatAgo(item.updatedAt, nowMs)}</span>
    </button>
  );
}

export function HomePrivate({
  fit,
  copy,
  links,
  tab,
  onTabChange,
  stagedChanges,
  privateItems,
  pinnedItems,
  docs,
  nowMs,
  formatAgo,
  onOpenStagedChanges,
  onOpenPrivateItem,
  onOpenPinned,
  onUnpinPinned,
  onOpenDoc,
  borderTop,
}: {
  fit: HomeFit;
  copy: HomeScreenCopy;
  links?: HomeScreenLinks;
  tab: HomeScreenPrivateTab;
  onTabChange(tab: HomeScreenPrivateTab): void;
  stagedChanges?: HomeScreenStagedChanges;
  privateItems: HomeScreenPrivateItem[];
  pinnedItems: HomeScreenPinnedItem[];
  docs: HomeScreenDoc[];
  nowMs: number;
  formatAgo: (updatedAt: number, nowMs: number) => string;
  onOpenStagedChanges?: () => void;
  onOpenPrivateItem(item: HomeScreenPrivateItem): void;
  onOpenPinned(item: HomeScreenPinnedItem): void;
  onUnpinPinned(item: HomeScreenPinnedItem): void;
  onOpenDoc(doc: HomeScreenDoc): void;
  borderTop: boolean;
}) {
  const tabs = useRef<Record<HomeScreenPrivateTab, HTMLButtonElement | null>>({
    private: null,
    pinned: null,
  });
  const privateCount = privateItems.length + (stagedChanges === undefined ? 0 : 1);
  const pinnedCount = pinnedItems.length;
  const total = tab === "private" ? privateCount : pinnedCount;
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>) => {
    let next: HomeScreenPrivateTab | null = null;
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      next = tab === "private" ? "pinned" : "private";
    } else if (event.key === "Home") {
      next = "private";
    } else if (event.key === "End") {
      next = "pinned";
    }
    if (next === null) return;
    event.preventDefault();
    onTabChange(next);
    tabs.current[next]?.focus();
  };
  const privateShown = fit.private.shown;
  const stagedVisible = tab === "private" && stagedChanges !== undefined && privateShown > 0;
  const privateItemsShown = Math.max(0, privateShown - (stagedVisible ? 1 : 0));
  return (
    <>
      <div
        {...stylex.props(styles.privateHeader, borderTop && styles.privateHeaderBorder)}
        style={{ height: `${fit.sizes.tabsBar}px` }}
      >
        <div role="tablist" aria-label={copy.notesAndDocs} {...stylex.props(styles.privateTabs)}>
          {(["private", "pinned"] as const).map((item) => {
            const selected = item === tab;
            return (
              <button
                key={item}
                ref={(node) => {
                  tabs.current[item] = node;
                }}
                type="button"
                role="tab"
                id={`home-private-tab-${item}`}
                aria-selected={selected}
                aria-controls="home-private-panel"
                tabIndex={selected ? 0 : -1}
                onClick={() => onTabChange(item)}
                onKeyDown={onTabKeyDown}
                {...stylex.props(styles.tab, selected && styles.tabOn, styles.focusRing)}
              >
                {item === "private" ? copy.privateTab : copy.pinnedTab}
                <span {...stylex.props(styles.count)}>
                  {item === "private" ? privateCount : pinnedCount}
                </span>
              </button>
            );
          })}
        </div>
        <span {...stylex.props(styles.spacer)} />
        <HomeLink slot={links?.notes} label={copy.notes} />
      </div>
      <div
        id="home-private-panel"
        role="tabpanel"
        aria-labelledby={`home-private-tab-${tab}`}
        {...stylex.props(styles.listBlock)}
      >
        {total === 0 ? (
          <div {...stylex.props(styles.emptyLine)} style={{ height: `${fit.sizes.emptyLine}px` }}>
            {tab === "private" ? copy.privateEmptyLine : copy.pinnedEmpty}
          </div>
        ) : tab === "private" ? (
          <>
            {stagedVisible && stagedChanges !== undefined ? (
              <button
                type="button"
                title={stagedChanges.summary}
                onClick={() => onOpenStagedChanges?.()}
                {...stylex.props(styles.privateRow, styles.focusRing)}
                style={{ height: `${fit.sizes.privateRow}px` }}
              >
                <Clock size={14} aria-hidden {...stylex.props(styles.privateIcon)} />
                <span {...stylex.props(styles.rowTitle)}>{stagedChanges.title}</span>
              </button>
            ) : null}
            {privateItems.slice(0, privateItemsShown).map((item) => (
              <PrivateRowButton
                key={item.id}
                item={item}
                copy={copy}
                nowMs={nowMs}
                formatAgo={formatAgo}
                height={fit.sizes.privateRow}
                onOpen={() => onOpenPrivateItem(item)}
              />
            ))}
          </>
        ) : (
          pinnedItems.slice(0, privateShown).map((item) => (
            <div
              key={item.id}
              {...stylex.props(styles.pinnedRow)}
              style={{ height: `${fit.sizes.privateRow}px` }}
            >
              <button
                type="button"
                onClick={() => onOpenPinned(item)}
                {...stylex.props(styles.pinnedOpen, styles.focusRing)}
              >
                <Pin size={14} aria-hidden {...stylex.props(styles.rowIcon)} />
                <span {...stylex.props(styles.rowTitle)}>{item.title}</span>
              </button>
              <button
                type="button"
                aria-label={copy.unpin(item.title)}
                title={copy.unpin(item.title)}
                onClick={() => onUnpinPinned(item)}
                {...stylex.props(styles.unpin, styles.focusRing)}
              >
                <PinOff size={13} aria-hidden />
              </button>
            </div>
          ))
        )}
      </div>
      {fit.docs.shown > 0 ? (
        <section aria-label={copy.recentDocs}>
          <div
            {...stylex.props(styles.docsHeader)}
            style={{ height: `${fit.sizes.sectionHeader}px` }}
          >
            <h2 {...stylex.props(styles.subsectionTitle)}>{copy.recentDocs}</h2>
            <span {...stylex.props(styles.spacer)} />
            <HomeLink slot={links?.docs} label={copy.docs} />
          </div>
          {docs.slice(0, fit.docs.shown).map((doc) => (
            <button
              key={doc.id}
              type="button"
              onClick={() => onOpenDoc(doc)}
              {...stylex.props(styles.docsRow, styles.focusRing)}
              style={{ height: `${fit.sizes.docRow}px` }}
            >
              <FileText size={14} aria-hidden {...stylex.props(styles.rowIcon)} />
              <span {...stylex.props(styles.rowTitle)}>
                {doc.title === "" ? copy.untitledDoc : doc.title}
              </span>
              <span {...stylex.props(styles.rowAge)}>{formatAgo(doc.updatedAt, nowMs)}</span>
            </button>
          ))}
        </section>
      ) : null}
    </>
  );
}

export function HomeQuickNote({
  fit,
  copy,
  onQuickNote,
  onRecord,
}: {
  fit: HomeFit;
  copy: HomeScreenCopy;
  onQuickNote(text: string): void | Promise<void>;
  onRecord?: () => void;
}) {
  const [value, setValue] = useState("");
  const composing = useRef(false);
  const saving = useRef(false);
  useEffect(() => {
    composing.current = false;
  }, [fit.note.tall]);
  const submit = () => {
    const text = value.trim();
    if (text === "" || saving.current) return;
    const clear = () => setValue((current) => (current === value ? "" : current));
    let result: void | Promise<void>;
    try {
      result = onQuickNote(text);
    } catch {
      return;
    }
    if (result instanceof Promise) {
      saving.current = true;
      void result.then(
        () => {
          saving.current = false;
          clear();
        },
        () => {
          saving.current = false;
        },
      );
    } else {
      clear();
    }
  };
  const onKeyDown = (event: ReactKeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    if (event.key !== "Enter") return;
    if (composing.current || isComposingKey(event)) return;
    if (fit.note.tall && event.shiftKey) return;
    event.preventDefault();
    submit();
  };
  return (
    <div {...stylex.props(styles.noteWrap)} style={{ height: `${fit.note.height}px` }}>
      <div {...stylex.props(styles.noteBox, fit.note.tall && styles.noteBoxBig)}>
        {fit.note.tall ? (
          <textarea
            aria-label={copy.quickNoteLabel}
            placeholder={copy.quickNotePlaceholderBig}
            value={value}
            rows={1}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={onKeyDown}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            {...stylex.props(styles.noteTextarea)}
          />
        ) : (
          <input
            aria-label={copy.quickNoteLabel}
            placeholder={copy.quickNotePlaceholder}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={onKeyDown}
            onCompositionStart={() => {
              composing.current = true;
            }}
            onCompositionEnd={() => {
              composing.current = false;
            }}
            {...stylex.props(styles.noteInput)}
          />
        )}
        {onRecord === undefined ? null : (
          <button
            type="button"
            aria-label={copy.recordNote}
            title={copy.recordNote}
            onClick={onRecord}
            {...stylex.props(styles.noteButton, styles.focusRing)}
          >
            <Mic size={15} aria-hidden />
          </button>
        )}
      </div>
    </div>
  );
}
