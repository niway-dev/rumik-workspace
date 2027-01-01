import * as stylex from "@stylexjs/stylex";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { layers } from "@rumik/tokens/layers.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { isPlainEscape } from "../../../hooks/use-keyboard-layer";
import { useUiLocale } from "../../../lib/copy/context";
import { firstNameSuffix, greetingPeriod } from "../home-intro";
import { fitHome } from "./fit-home";
import { HOME_SCREEN_COPY } from "./home-screen-copy";
import { Skeleton } from "../../ui/skeleton";
import { HomeHeader } from "./home-header";
import { HomeLeft } from "./home-left";
import { HomeInbox, HomePrivate, HomeQuickNote } from "./home-right";
import type { HomeScreenPrivateTab, HomeScreenTab, HomeScreenViewProps } from "./home-screen-types";

const styles = stylex.create({
  root: {
    backgroundColor: v5.bg,
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    fontFamily: v5.fontUi,
    fontSize: "0.8125rem",
    height: "100%",
    lineHeight: 1.4,
    minHeight: 0,
    minWidth: 0,
    position: "relative",
    width: "100%",
  },
  content: {
    display: "flex",
    flex: 1,
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
  },
  loading: { display: "flex", flexDirection: "column", gap: "0.75rem", padding: "1rem" },
  loadingRow: { height: "2rem" },
  grid: { display: "grid", height: "100%", minHeight: 0, minWidth: 0 },
  pane: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
  },
  paneDivider: {
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "0.0625rem",
  },
  rightStack: { display: "flex", flexDirection: "column", minHeight: 0, minWidth: 0 },
  spacer: { flex: "1 1 0", minHeight: 0 },
  stackedPane: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "0.0625rem",
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    minWidth: 0,
  },
  overlay: {
    backgroundColor: v5.surf,
    borderLeftColor: v5.line2,
    borderLeftStyle: "solid",
    borderLeftWidth: "0.0625rem",
    bottom: 0,
    boxShadow: v5.shadow,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    position: "absolute",
    right: 0,
    top: 0,
    zIndex: layers.raised,
  },
});

type Measured = { width: number; height: number; rootFontSize: number };

function shortDateLabel(nowMs: number, zone: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: "short",
    day: "numeric",
    month: "short",
    timeZone: zone,
  })
    .format(new Date(nowMs))
    .replace(",", "");
}

function readRootFontSize(): number {
  if (typeof window === "undefined" || typeof getComputedStyle !== "function") return 16;
  const size = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  return Number.isFinite(size) && size > 0 ? size : 16;
}

function useContentBox() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [box, setBox] = useState<Measured>({ width: 0, height: 0, rootFontSize: 16 });

  useLayoutEffect(() => {
    const node = ref.current;
    if (node === null) return;
    const update = (width: number, height: number) => {
      const rootFontSize = readRootFontSize();
      setBox((previous) =>
        previous.width === width &&
        previous.height === height &&
        previous.rootFontSize === rootFontSize
          ? previous
          : { width, height, rootFontSize },
      );
    };
    const measure = () => {
      const rect = node.getBoundingClientRect();
      update(rect.width, rect.height);
    };
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => window.removeEventListener("resize", measure);
    }
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry === undefined) {
        measure();
        return;
      }
      update(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return { ref, box };
}

export function HomeScreenView({
  copy = HOME_SCREEN_COPY,
  memberName,
  nowMs,
  zone,
  formatAgo,
  keys,
  sync,
  links,
  setup,
  startHere,
  lists,
  initialTab,
  resetKey,
  loading = false,
  loadingLabel,
  unassigned,
  updated,
  sprint,
  inboxItems,
  agentItems = [],
  stagedChanges,
  privateItems,
  pinnedItems,
  docs,
  onNewDoc,
  onNewIssue,
  newIssueDisabled = false,
  onStartHere,
  onOpenIssue,
  onTakeIssue,
  onOpenInboxItem,
  onOpenAgentItem,
  onOpenPrivateItem,
  onOpenStagedChanges,
  onOpenPinned,
  onUnpinPinned,
  onOpenDoc,
  onQuickNote,
  onRecord,
  overlay,
  onOverlayClose,
}: HomeScreenViewProps) {
  const { ref: contentRef, box } = useContentBox();
  const locale = useUiLocale();
  const [tab, setTab] = useState<HomeScreenTab>(initialTab ?? "today");
  const [privateTab, setPrivateTab] = useState<HomeScreenPrivateTab>("private");
  const [expanded, setExpanded] = useState(false);

  const privateTabCount =
    privateTab === "private"
      ? privateItems.length + (stagedChanges === undefined ? 0 : 1)
      : pinnedItems.length;
  const hasData =
    startHere === undefined &&
    lists.today.length +
      lists.assigned.length +
      lists.created.length +
      unassigned.total +
      updated.total +
      inboxItems.length +
      agentItems.length >
      0;
  const fit = fitHome({
    width: box.width,
    height: box.height,
    rootFontSize: box.rootFontSize,
    counts: {
      list: lists[tab].length,
      unassigned: unassigned.items.length,
      updated: updated.items.length,
      private: privateTabCount,
      inbox: inboxItems.length,
      docs: docs.length,
      agents: agentItems.length,
      startHere: startHere === undefined ? 0 : Math.max(1, startHere.length),
      hasData,
      sprintStrip: startHere === undefined,
    },
  });

  const seenResetKey = useRef(resetKey);
  useEffect(() => {
    if (resetKey === seenResetKey.current) return;
    seenResetKey.current = resetKey;
    setTab(initialTab ?? "today");
    setPrivateTab("private");
    setExpanded(false);
  }, [resetKey, initialTab]);

  const rootRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!expanded && overlay === undefined) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !isPlainEscape(event)) return;
      // A menu or dialog opened from the peek is drawn outside Home: its Escape is its own.
      const { target } = event;
      const elsewhere =
        target instanceof Element &&
        target !== document.body &&
        target !== document.documentElement &&
        rootRef.current?.contains(target) !== true;
      if (elsewhere) return;
      if (overlay !== undefined && onOverlayClose !== undefined) {
        event.preventDefault();
        onOverlayClose();
        return;
      }
      if (expanded) {
        event.preventDefault();
        setExpanded(false);
      }
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [expanded, overlay, onOverlayClose]);

  useEffect(() => {
    if (!expanded) return;
    if (fit.list.more === 0 || startHere !== undefined) setExpanded(false);
  }, [expanded, fit.list.more, startHere]);

  const name = firstNameSuffix(memberName).replace(/^, /, "");
  const period = greetingPeriod(nowMs, zone);
  const greeting = copy.greeting(period, name);
  const dateLabel = shortDateLabel(nowMs, zone, locale ?? "en-GB");

  const left = (
    <HomeLeft
      fit={fit}
      copy={copy}
      keys={keys}
      links={links}
      tab={tab}
      onTabChange={(next) => {
        setTab(next);
        setExpanded(false);
      }}
      lists={lists}
      startHere={startHere}
      onStartHere={onStartHere}
      unassigned={unassigned}
      updated={updated}
      sprint={sprint}
      nowMs={nowMs}
      formatAgo={formatAgo}
      onOpenIssue={onOpenIssue}
      onTakeIssue={onTakeIssue}
      expanded={expanded}
      onExpand={() => setExpanded(true)}
      onCollapse={() => setExpanded(false)}
      stacked={fit.stacked}
    />
  );
  const inbox = (
    <HomeInbox
      fit={fit}
      copy={copy}
      links={links}
      items={inboxItems}
      agentItems={agentItems}
      onOpenItem={onOpenInboxItem}
      onOpenAgent={onOpenAgentItem ?? onOpenInboxItem}
    />
  );
  const privateAndDocs = (
    <HomePrivate
      fit={fit}
      copy={copy}
      links={links}
      tab={privateTab}
      onTabChange={setPrivateTab}
      stagedChanges={stagedChanges}
      privateItems={privateItems}
      pinnedItems={pinnedItems}
      docs={docs}
      nowMs={nowMs}
      formatAgo={formatAgo}
      onOpenStagedChanges={onOpenStagedChanges}
      onOpenPrivateItem={onOpenPrivateItem}
      onOpenPinned={onOpenPinned}
      onUnpinPinned={onUnpinPinned}
      onOpenDoc={onOpenDoc}
      borderTop={fit.layout !== "three"}
    />
  );
  const note = (
    <HomeQuickNote fit={fit} copy={copy} onQuickNote={onQuickNote} onRecord={onRecord} />
  );

  const overlayNode =
    overlay === undefined ? null : (
      <aside
        aria-label={copy.peekLabel}
        {...stylex.props(styles.overlay)}
        style={{
          width: fit.overlayWidth === null ? "100%" : `${fit.overlayWidth}px`,
        }}
      >
        {overlay}
      </aside>
    );

  return (
    <div ref={rootRef} {...stylex.props(styles.root)}>
      <HomeHeader
        copy={copy}
        greeting={greeting}
        dateLabel={dateLabel}
        setup={setup}
        keys={keys}
        sync={sync}
        onNewDoc={onNewDoc}
        onNewIssue={onNewIssue}
        newIssueDisabled={newIssueDisabled}
      />
      <div
        ref={contentRef}
        {...stylex.props(styles.content)}
        style={{ overflowY: fit.stacked ? "auto" : "hidden" }}
      >
        {loading ? (
          <div
            aria-busy="true"
            aria-label={loadingLabel}
            role="status"
            {...stylex.props(styles.loading)}
          >
            {[0, 1, 2, 3].map((row) => (
              <Skeleton key={row} style={styles.loadingRow} />
            ))}
          </div>
        ) : fit.stacked ? (
          <>
            {left}
            <div {...stylex.props(styles.stackedPane)}>
              {inbox}
              {privateAndDocs}
            </div>
            {note}
          </>
        ) : fit.layout === "three" ? (
          <div
            {...stylex.props(styles.grid)}
            style={{ gridTemplateColumns: fit.columns ?? undefined }}
          >
            {left}
            <div {...stylex.props(styles.pane, styles.paneDivider)}>
              {inbox}
              <span {...stylex.props(styles.spacer)} />
            </div>
            <div {...stylex.props(styles.pane, styles.paneDivider)}>
              {privateAndDocs}
              <span {...stylex.props(styles.spacer)} />
              {note}
            </div>
          </div>
        ) : (
          <div
            {...stylex.props(styles.grid)}
            style={{ gridTemplateColumns: fit.columns ?? undefined }}
          >
            {left}
            <div {...stylex.props(styles.pane, styles.paneDivider)}>
              <div {...stylex.props(styles.rightStack)}>
                {inbox}
                {privateAndDocs}
              </div>
              <span {...stylex.props(styles.spacer)} />
              {note}
            </div>
          </div>
        )}
      </div>
      {overlayNode}
    </div>
  );
}
