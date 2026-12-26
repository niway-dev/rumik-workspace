import * as stylex from "@stylexjs/stylex";
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTranslations } from "@rumik/i18n";
import { useReplicaRows } from "@rumik/sync-react";
import { TeamMark } from "@rumik/web-ui";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { RecordingSegment } from "@/features/notes/dictation/recording-segment";
import type { DesktopLocation } from "./desktop-location";
import { useDesktopTabs, useTabsDirty } from "./desktop-tabs-provider";
import { TabContextMenu, type TabMenuAction } from "./tab-context-menu";
import { TAB_PANEL_ID, tabDomId } from "./tab-dom";
import {
  canGoBack,
  canGoForward,
  currentLocation,
  isAtTabCap,
  type TabEntry,
} from "./tabs-reducer";
import { createTabId } from "./tabs-storage";
import { ChromeSeparator } from "./window-chrome";

export { TAB_PANEL_ID, tabDomId };

const styles = stylex.create({
  bar: {
    alignItems: "center",
    display: "flex",
    flex: "1 1 0",
    gap: "4px",
    height: "100%",
    minWidth: 0,
  },
  control: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "default",
    display: "inline-flex",
    flexShrink: 0,
    height: "26px",
    justifyContent: "center",
    outlineColor: { ":focus-visible": v5Accent.acc, default: "transparent" },
    outlineOffset: "1px",
    outlineStyle: "solid",
    outlineWidth: "2px",
    padding: 0,
    width: "26px",
  },
  disabled: { opacity: 0.45 },
  list: { alignItems: "center", display: "flex", gap: "2px", minWidth: 0, overflow: "hidden" },
  item: {
    alignItems: "center",
    borderRadius: radii.chip,
    boxSizing: "border-box",
    display: "flex",
    flex: "0 1 212px",
    height: "28px",
    minWidth: "96px",
    position: "relative",
  },
  itemPinned: { flex: "0 0 34px", justifyContent: "center", minWidth: "34px" },
  itemActive: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
  },
  itemIdle: { backgroundColor: { ":hover": v5.hov, default: "transparent" } },
  indicator: {
    backgroundColor: v5Accent.acc,
    borderRadius: "2px",
    bottom: "-1px",
    height: "2px",
    insetInline: "6px",
    position: "absolute",
  },
  tab: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "default",
    display: "flex",
    flex: "1 1 0",
    font: "inherit",
    fontSize: typeScale.label,
    gap: "7px",
    height: "100%",
    minWidth: 0,
    outlineColor: { ":focus-visible": v5Accent.acc, default: "transparent" },
    outlineOffset: "1px",
    outlineStyle: "solid",
    outlineWidth: "2px",
    paddingInlineEnd: "28px",
    paddingInlineStart: "8px",
    textAlign: "start",
  },
  tabActive: { color: v5.ink },
  tabLost: { color: v5.ink3 },
  // The longhand paddings of `tab` beat a `padding` shorthand here, so reset them one by one.
  tabPinned: {
    flex: "0 0 auto",
    justifyContent: "center",
    paddingInlineEnd: 0,
    paddingInlineStart: 0,
    width: "100%",
  },
  title: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  struck: { textDecorationLine: "line-through" },
  slot: {
    alignItems: "center",
    display: "flex",
    height: "20px",
    insetInlineEnd: "4px",
    justifyContent: "center",
    position: "absolute",
    width: "20px",
  },
  close: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "default",
    display: "inline-flex",
    height: "20px",
    justifyContent: "center",
    opacity: {
      default: 0,
      [stylex.when.ancestor(":focus-within")]: 1,
      [stylex.when.ancestor(":hover")]: 1,
    },
    outlineColor: { ":focus-visible": v5Accent.acc, default: "transparent" },
    outlineOffset: "1px",
    outlineStyle: "solid",
    outlineWidth: "2px",
    padding: 0,
    width: "20px",
  },
  closeShown: { opacity: 1 },
  // A dirty tab shows its dot in the close slot until the pointer is on the slot itself.
  closeDirty: { opacity: { ":focus-visible": 1, ":hover": 1, default: 0 } },
  dot: {
    backgroundColor: v5.dink,
    borderRadius: "50%",
    height: "7px",
    pointerEvents: "none",
    position: "absolute",
    width: "7px",
  },
  spacer: { flex: "1 1 auto" },
});

function Icon({ children }: { children: ReactNode }) {
  return (
    <svg
      aria-hidden
      width="14"
      height="14"
      viewBox="0 0 14 14"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {children}
    </svg>
  );
}

const Gear = () => (
  <Icon>
    <circle cx="7" cy="7" r="2" />
    <path d="M7 1.5v1.6M7 10.9v1.6M1.5 7h1.6M10.9 7h1.6M3.1 3.1l1.1 1.1M9.8 9.8l1.1 1.1M3.1 10.9l1.1-1.1M9.8 4.2l1.1-1.1" />
  </Icon>
);

const Sun = () => (
  <Icon>
    <circle cx="7" cy="7" r="2.4" />
    <path d="M7 1v1.4M7 11.6V13M1 7h1.4M11.6 7H13M2.8 2.8l1 1M10.2 10.2l1 1M2.8 11.2l1-1M10.2 3.8l1-1" />
  </Icon>
);

const House = () => (
  <Icon>
    <path d="M2 6.5 7 2l5 4.5" />
    <path d="M3.5 5.8V12h7V5.8" />
  </Icon>
);

const Book = () => (
  <Icon>
    <path d="M3 2.5h6.5a1.5 1.5 0 0 1 1.5 1.5v8H4.5A1.5 1.5 0 0 1 3 10.5v-8Z" />
    <path d="M3 10.5A1.5 1.5 0 0 1 4.5 9H11" />
  </Icon>
);

const Note = () => (
  <Icon>
    <path d="M3 2.5h8v9H6.5L3 12.5v-10Z" />
    <path d="M5.5 5.5h3M5.5 8h3" />
  </Icon>
);

const Timer = () => (
  <Icon>
    <circle cx="7" cy="8" r="4.5" />
    <path d="M7 8V5.5M5.5 1.5h3" />
  </Icon>
);

const CalendarGlyph = () => (
  <Icon>
    <rect x="2.5" y="3.5" width="9" height="8.5" rx="1.5" />
    <path d="M2.5 6.5h9M5 2v2.5M9 2v2.5" />
  </Icon>
);

const TrashGlyph = () => (
  <Icon>
    <path d="M2.5 4h9M5.5 4V2.5h3V4M3.5 4l.5 8a1 1 0 0 0 1 1h4a1 1 0 0 0 1-1l.5-8" />
  </Icon>
);

const Building = () => (
  <Icon>
    <path d="M3.5 13.5v-10a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v10" />
    <path d="M9.5 6.5h2a1 1 0 0 1 1 1v6M2.5 13.5h11M6 5h1.5M6 7.5h1.5M6 10h1.5" />
  </Icon>
);

/** The mark of a tab: the team's mark, a gear for Settings, a house for Home, an inbox for Inbox, a sun for Today and This week, a book for Docs, or a bin for Trash. */
function TabMark({
  location,
  teamKeys,
}: {
  location: DesktopLocation;
  teamKeys: Map<string, string>;
}) {
  if (location.kind === "settings") return <Gear />;
  if (location.kind === "home") return <House />;
  if (location.kind === "inbox") return <InboxGlyph />;
  if (location.kind === "my-day") return <Sun />;
  if (location.kind === "docs") return <Book />;
  if (location.kind === "notes") return <Note />;
  if (location.kind === "workspace") return <Building />;
  if (location.kind === "sprints") return <Timer />;
  if (location.kind === "calendar") return <CalendarGlyph />;
  if (location.kind === "trash") return <TrashGlyph />;
  if (location.kind === "issues-empty") return <TeamMark teamKey="" open={false} />;
  return <TeamMark teamKey={teamKeys.get(location.teamId) ?? ""} open={false} />;
}

const InboxGlyph = () => (
  <Icon>
    <path d="M2 9h3l1.2 2h3.6L11 9h3" />
    <path d="M3.2 4.5 1.8 9v3a1 1 0 0 0 1 1h10.4a1 1 0 0 0 1-1V9l-1.4-4.5a1 1 0 0 0-1-.7H4.2a1 1 0 0 0-1 .7Z" />
  </Icon>
);

/**
 * The desktop tab bar, mounted in the window chrome strip once signed in: back and forward in the
 * active tab's own history, pinned tabs, the open tabs, and a new-tab button. A tab is a
 * `role="tab"` button with its close button beside it (never inside), a tablist with a roving
 * tabindex, and a right-click menu. Every change goes through the tab provider's `dispatch`, so a
 * description that cannot be saved holds a tab switch or close back like any other navigation.
 */
export function DesktopTabBar() {
  const { state, active, dispatch, titles, lostTabs, focusAfterClose } = useDesktopTabs();
  const dirty = useTabsDirty();
  const t = useTranslations("tabs");
  const teams = useReplicaRows("teams");
  const [menu, setMenu] = useState<{ tabId: string; x: number; y: number } | null>(null);

  const teamKeys = useMemo(
    () => new Map((teams ?? []).map((team) => [team.id, String(team.data.key ?? "")] as const)),
    [teams],
  );

  // The tab that gets focus once the menu has unmounted (the acted-on tab, or a new duplicate).
  const focusAfterMenu = useRef<string | null>(null);
  useEffect(() => {
    const target = focusAfterMenu.current;
    if (target === null || menu !== null) return;
    const element = document.getElementById(tabDomId(target));
    if (element === null) return; // a duplicate that has not rendered yet: the next state retries
    focusAfterMenu.current = null;
    element.focus();
  }, [menu, state]);

  const dismissMenu = (restoreFocus: boolean) => {
    if (restoreFocus && menu !== null) focusAfterMenu.current = menu.tabId;
    setMenu(null);
  };

  if (state === null || active === null) return null;

  const { tabs } = state;
  const activeEntry = active.tab;

  const closeTab = (tab: TabEntry, fromMenu = false) => {
    const index = tabs.indexOf(tab);
    const neighbor = tabs[index - 1] ?? tabs[index + 1];
    if (tab.pinned || neighbor === undefined) return;
    // Focus moves to the neighbor only when the closed tab held it (the active tab, or the tab the
    // keyboard is on). Closing another tab from the pointer leaves focus where it was; from the
    // menu focus sat on a menu item that is about to unmount, so it goes to the open tab instead.
    const held = tab.id === activeEntry.id || document.activeElement?.id === tabDomId(tab.id);
    if (held) focusAfterClose.arm(tab.id, neighbor.id);
    else if (fromMenu) focusAfterClose.arm(tab.id, activeEntry.id);
    else focusAfterClose.disarm();
    dispatch({ type: "close", tabId: tab.id, now: Date.now() });
  };

  const newTabDisabled = isAtTabCap(state);
  const openNewTab = () => {
    dispatch({
      type: "new-tab",
      location: { kind: "home" },
      id: createTabId(),
    });
  };

  const focusTab = (tabId: string | undefined) =>
    tabId === undefined ? undefined : document.getElementById(tabDomId(tabId))?.focus();

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // A chord (Alt+arrows walk history, Cmd+Opt+arrows switch tabs) is the shortcuts', not the ring's.
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const from = tabs.findIndex((tab) => tabDomId(tab.id) === (event.target as HTMLElement).id);
    if (from === -1) return;
    const at = (index: number) => tabs[(index + tabs.length) % tabs.length]?.id;
    if (event.key === "ArrowRight") focusTab(at(from + 1));
    else if (event.key === "ArrowLeft") focusTab(at(from - 1));
    else if (event.key === "Home") focusTab(at(0));
    else if (event.key === "End") focusTab(at(tabs.length - 1));
    else if (event.key === "Delete") closeTab(tabs[from]!);
    else return;
    event.preventDefault();
  };

  const onMenu = (tabId: string, action: TabMenuAction) => {
    dismissMenu(false);
    focusAfterClose.disarm();
    // Pin, Unpin and Close others keep the tab; a duplicate is the tab the member lands on; a
    // close has its own focus move to the neighbor.
    const duplicateId = createTabId();
    focusAfterMenu.current =
      action === "close" ? null : action === "duplicate" ? duplicateId : tabId;
    const tab = tabs.find((candidate) => candidate.id === tabId);
    if (tab === undefined) return;
    if (action === "pin") dispatch({ type: "pin", tabId });
    else if (action === "unpin") dispatch({ type: "unpin", tabId });
    else if (action === "duplicate") dispatch({ type: "duplicate", tabId, id: duplicateId });
    else if (action === "close") closeTab(tab, true);
    else dispatch({ type: "close-others", tabId, now: Date.now() });
  };

  const menuTab = menu === null ? undefined : tabs.find((tab) => tab.id === menu.tabId);

  const history = (type: "back" | "forward", can: boolean, label: string, path: string) => (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-disabled={!can}
      onClick={() => {
        if (can) dispatch({ type });
      }}
      {...stylex.props(styles.control, !can && styles.disabled)}
    >
      <Icon>
        <path d={path} />
      </Icon>
    </button>
  );

  return (
    <div {...stylex.props(styles.bar)}>
      {history("back", canGoBack(activeEntry), t("back"), "M8.5 3 4.5 7l4 4")}
      {history("forward", canGoForward(activeEntry), t("forward"), "M5.5 3l4 4-4 4")}
      <ChromeSeparator />
      <div
        role="tablist"
        aria-label={t("list")}
        aria-orientation="horizontal"
        onKeyDown={onKeyDown}
        {...stylex.props(styles.list)}
      >
        {tabs.map((tab) => {
          const location = currentLocation(tab);
          const title = titles.get(tab.id) ?? "";
          const isActive = tab.id === activeEntry.id;
          const lost = lostTabs.has(tab.id);
          return (
            <div
              key={tab.id}
              role="presentation"
              data-tab-id={tab.id}
              onContextMenu={(event: MouseEvent) => {
                event.preventDefault();
                setMenu({ tabId: tab.id, x: event.clientX, y: event.clientY });
              }}
              {...stylex.props(
                stylex.defaultMarker(),
                styles.item,
                tab.pinned && styles.itemPinned,
                isActive ? styles.itemActive : styles.itemIdle,
              )}
            >
              <button
                type="button"
                role="tab"
                id={tabDomId(tab.id)}
                aria-selected={isActive}
                // Inactive panels are not in the DOM, so only the open tab controls one.
                aria-controls={isActive ? TAB_PANEL_ID : undefined}
                aria-label={tab.pinned ? title : undefined}
                tabIndex={isActive ? 0 : -1}
                title={title}
                data-pinned={tab.pinned ? "true" : undefined}
                data-lost={lost ? "true" : undefined}
                onClick={() => dispatch({ type: "activate", tabId: tab.id })}
                onAuxClick={(event) => {
                  if (event.button !== 1) return;
                  event.preventDefault();
                  closeTab(tab);
                }}
                {...stylex.props(
                  styles.tab,
                  isActive && styles.tabActive,
                  lost && styles.tabLost,
                  tab.pinned && styles.tabPinned,
                )}
              >
                <TabMark location={location} teamKeys={teamKeys} />
                {tab.pinned ? null : (
                  <span {...stylex.props(styles.title, lost && styles.struck)}>{title}</span>
                )}
              </button>
              {tab.pinned || tabs.length === 1 ? null : (
                <span {...stylex.props(styles.slot)}>
                  <button
                    type="button"
                    tabIndex={-1}
                    aria-label={t("close", { title })}
                    onClick={() => closeTab(tab)}
                    {...stylex.props(
                      styles.close,
                      isActive && !dirty && styles.closeShown,
                      isActive && dirty && styles.closeDirty,
                    )}
                  >
                    <Icon>
                      <path d="M4 4l6 6M10 4l-6 6" />
                    </Icon>
                  </button>
                  {isActive && dirty ? (
                    <span role="img" aria-label={t("unsaved")} {...stylex.props(styles.dot)} />
                  ) : null}
                </span>
              )}
              {isActive ? <span aria-hidden {...stylex.props(styles.indicator)} /> : null}
            </div>
          );
        })}
      </div>
      <button
        type="button"
        aria-label={t("newTab")}
        title={t("newTab")}
        aria-disabled={newTabDisabled}
        onClick={() => {
          if (!newTabDisabled) openNewTab();
        }}
        {...stylex.props(styles.control, newTabDisabled && styles.disabled)}
      >
        <Icon>
          <path d="M7 3v8M3 7h8" />
        </Icon>
      </button>
      <span {...stylex.props(styles.spacer)} />
      <RecordingSegment
        onOpenNote={(noteId) =>
          dispatch({ type: "go", location: { kind: "notes", noteId }, id: createTabId() })
        }
      />
      {menu !== null && menuTab !== undefined ? (
        <TabContextMenu
          x={menu.x}
          y={menu.y}
          pinned={menuTab.pinned}
          canDuplicate={!isAtTabCap(state)}
          canClose={!menuTab.pinned && tabs.length > 1}
          canCloseOthers={tabs.some((tab) => tab.id !== menuTab.id && !tab.pinned)}
          onSelect={(action) => onMenu(menuTab.id, action)}
          onDismiss={dismissMenu}
        />
      ) : null}
    </div>
  );
}
