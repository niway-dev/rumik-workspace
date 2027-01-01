import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import {
  BookText,
  CalendarDays,
  CircleDot,
  Home,
  Inbox,
  NotebookPen,
  Plus,
  Search,
  Settings,
} from "lucide-react";
import { useEffect, useState, type MouseEvent, type ReactElement, type ReactNode } from "react";
import { useUiCopy } from "../../lib/copy/context";
import { areasForApp, AREAS, type AppId, type AreaId } from "../../lib/navigation/areas";
import { currentOs, shortcutKeysLabel, type ShortcutRef } from "../../lib/shortcuts/registry";
import { DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { NewMenu, type NewMenuProps } from "./new-menu";

/** The rail's width. It never changes: the panel is what resizes. */
export const RAIL_WIDTH = 48;
/** One rail control's height and width. */
export const RAIL_ITEM_SIZE = 36;
/** The gap between rail controls. */
export const RAIL_GAP = 4;
/** The rail's vertical padding. */
export const RAIL_PADDING = 8;

const AREA_SHORTCUTS: Record<AreaId, ShortcutRef> = {
  home: "goHome",
  inbox: "goInbox",
  issues: "goIssues",
  docs: "goDocs",
  notes: "goNotes",
  calendar: "goCalendar",
  settings: "goSettings",
};

const styles = stylex.create({
  rail: {
    alignItems: "center",
    backgroundColor: v5.side,
    borderInlineEndColor: v5.line,
    borderInlineEndStyle: "solid",
    borderInlineEndWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 auto",
    flexDirection: "column",
    gap: `${RAIL_GAP}px`,
    minHeight: 0,
    paddingBlock: `${RAIL_PADDING}px`,
    width: `${RAIL_WIDTH}px`,
  },
  group: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: `${RAIL_GAP}px`,
  },
  spacer: { flex: "1 1 auto" },
  item: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.control,
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    height: `${RAIL_ITEM_SIZE}px`,
    justifyContent: "center",
    padding: 0,
    position: "relative",
    textDecoration: "none",
    width: `${RAIL_ITEM_SIZE}px`,
  },
  selected: { backgroundColor: v5.hov, color: v5.ink },
  newItem: {
    backgroundColor: { ":hover": v5.cta, default: v5.cta },
    color: v5.ctaInk,
    opacity: { ":hover": 0.9, default: 1 },
  },
  workspaceDivider: { backgroundColor: v5.line2, flexShrink: 0, height: "1px", width: "20px" },
  // The selected area's mark: a thin bar on the rail's leading edge, the accent of the app.
  mark: {
    backgroundColor: v5Accent.acc,
    borderRadius: "2px",
    height: "16px",
    insetInlineStart: "-6px",
    position: "absolute",
    width: "3px",
  },
  markPrivate: { backgroundColor: v5.dbadge },
  badge: {
    alignItems: "center",
    backgroundColor: v5Accent.acc,
    borderRadius: radii.pill,
    color: v5.ctaInk,
    display: "flex",
    fontFamily: v5.fontMono,
    fontSize: "8.5px",
    fontWeight: 700,
    height: "14px",
    justifyContent: "center",
    lineHeight: 1,
    minWidth: "14px",
    paddingInline: "3px",
    position: "absolute",
    insetBlockStart: "1px",
    insetInlineEnd: "0px",
    pointerEvents: "none",
  },
  badgeAmber: {
    backgroundColor: v5.dink,
    color: v5.ctaInk,
  },
  dot: {
    backgroundColor: v5Accent.acc,
    borderRadius: "50%",
    boxShadow: `0 0 0 2px ${v5.side}`,
    height: "6px",
    insetBlockStart: "5px",
    insetInlineEnd: "5px",
    pointerEvents: "none",
    position: "absolute",
    width: "6px",
  },
  tooltipKeys: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
  },
});

const AREA_ICONS: Record<AreaId, ReactNode> = {
  home: <Home size={18} />,
  inbox: <Inbox size={18} />,
  issues: <CircleDot size={18} />,
  docs: <BookText size={18} />,
  notes: <NotebookPen size={18} />,
  calendar: <CalendarDays size={18} />,
  settings: <Settings size={18} />,
};

/** How an area's button reaches its place in one app: a route link, a tab, or a plain click. */
export type AreaResolver = (area: AreaId) => {
  href?: string;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  onAuxClick?: (event: MouseEvent<HTMLElement>) => void;
};

export type RailProps = {
  app: AppId;
  /** The area on screen: the area of the route (web) or of the active tab (desktop). */
  area: AreaId;
  resolve: AreaResolver;
  /**
   * The areas of the main list, in rail order. Default: every area the app has. An app whose area
   * has no screen yet leaves it out (the web rail has no Calendar until that screen exists).
   */
  areas?: readonly AreaId[];
  /** The rail's accessible name. */
  label?: string;
  /** Per-area words, for the tooltip and the accessible name; a missing one stays English. */
  areaLabels?: Partial<Record<AreaId, string>>;
  /** Per-area unread count; an area with a positive count shows a badge (Inbox a dot, Docs a number). */
  badges?: Partial<Record<AreaId, number>>;
  /** Localized unread count wording used in the accessible name. Default: "N unread". */
  badgeLabel?: (area: AreaId, count: number) => string;
  newLabel?: string;
  searchLabel?: string;
  /**
   * The New button opens this menu (Issue, Doc, and on the desktop Note and Record a meeting).
   * The rail supplies the button and the app's `app`; the rest is the app's.
   */
  newMenu?: Omit<NewMenuProps, "app" | "trigger">;
  onSearch?: () => void;
  /** The account control, last in the foot (an avatar menu). */
  account?: ReactNode;
  /** The workspace switcher at the very top of the rail, above the New button. */
  workspaceSwitcher?: ReactNode;
};

/** Whether an open menu or dialog is on screen, where a tooltip would take the first Escape. */
const BLOCKING_OVERLAY =
  '[role="dialog"]:not([data-ending-style]):not([data-closed]), ' +
  '[role="alertdialog"]:not([data-ending-style]):not([data-closed]), ' +
  '[role="menu"]:not([data-ending-style]):not([data-closed])';
const hasBlockingOverlay = () => document.querySelector(BLOCKING_OVERLAY) !== null;

/** The tooltip every rail control shows to the right: its name and, when it has one, its keys. */
function RailTooltip({
  label,
  keys,
  trigger,
}: {
  label: string;
  keys: string | null;
  trigger: ReactElement;
}) {
  const [open, setOpen] = useState(false);
  // A tooltip that stayed open over a menu or dialog would take the first Escape for itself.
  useEffect(() => {
    if (!open) return;
    if (hasBlockingOverlay()) {
      setOpen(false);
      return;
    }
    const observer = new MutationObserver(() => {
      if (hasBlockingOverlay()) setOpen(false);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [open]);
  return (
    <Tooltip
      open={open}
      onOpenChange={(next) => {
        if (next && hasBlockingOverlay()) return;
        setOpen(next);
      }}
    >
      <TooltipTrigger render={trigger} />
      <TooltipContent side="right" align="center" sideOffset={8}>
        <span>{label}</span>
        {keys === null || keys === "" ? null : (
          <span {...stylex.props(styles.tooltipKeys)}>{keys}</span>
        )}
      </TooltipContent>
    </Tooltip>
  );
}

function RailItem({
  label,
  keys,
  selected,
  private: isPrivate = false,
  amberBadge = false,
  dot = false,
  icon,
  badgeCount,
  badgeText,
  href,
  onClick,
  onAuxClick,
  testId,
}: {
  label: string;
  keys: string | null;
  selected?: boolean;
  private?: boolean;
  amberBadge?: boolean;
  /** The unread indicator is a dot without a number; the count stays in the accessible name. */
  dot?: boolean;
  icon: ReactNode;
  badgeCount?: number;
  badgeText?: string;
  href?: string;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  onAuxClick?: (event: MouseEvent<HTMLElement>) => void;
  testId: string;
}) {
  const copy = useUiCopy().nav.rail;
  const showBadge = badgeCount !== undefined && badgeCount > 0;
  const inner = (
    <>
      {selected === true ? (
        <span {...stylex.props(styles.mark, isPrivate && styles.markPrivate)} />
      ) : null}
      {icon}
      {showBadge ? (
        dot ? (
          <span
            aria-hidden
            data-count={badgeCount}
            data-testid={`${testId}-dot`}
            {...stylex.props(styles.dot)}
          />
        ) : (
          <span
            aria-hidden
            data-count={badgeCount}
            data-testid={`${testId}-badge`}
            {...stylex.props(styles.badge, amberBadge && styles.badgeAmber)}
          >
            {badgeCount > 99 ? "99+" : badgeCount}
          </span>
        )
      ) : null}
    </>
  );
  const accessibleLabel = showBadge
    ? `${label} (${badgeText ?? copy.unread({ count: badgeCount })})`
    : label;
  const common = {
    "aria-label": accessibleLabel,
    "aria-current": selected === true ? ("page" as const) : undefined,
    "data-testid": testId,
    ...stylex.props(styles.item, selected === true && styles.selected),
  };
  const trigger =
    href === undefined ? (
      <button type="button" onClick={onClick} onAuxClick={onAuxClick} {...common}>
        {inner}
      </button>
    ) : (
      <a href={href} onClick={onClick} onAuxClick={onAuxClick} {...common}>
        {inner}
      </a>
    );
  return <RailTooltip label={label} keys={keys} trigger={trigger} />;
}

/**
 * The fixed 48 px rail: New at the top (after the workspace switcher on the web), then one button
 * per area (Home, Inbox, Issues, Docs, Notes and Calendar), then Search, Settings and the account in
 * the foot. The area on screen is marked, never guessed here: the app passes it, from
 * `areaOfWebPath` or `areaOfDesktopKind`. Tooltips show each control's name and catalog keys.
 */
export function Rail({
  app,
  area,
  resolve,
  areas,
  label,
  areaLabels,
  badges,
  badgeLabel,
  newLabel,
  searchLabel,
  newMenu,
  onSearch,
  account,
  workspaceSwitcher,
}: RailProps) {
  const copy = useUiCopy().nav.rail;
  const railLabel = label ?? copy.areas;
  const newText = newLabel ?? copy.new;
  const searchText = searchLabel ?? copy.search;
  const os = currentOs();
  const keysOf = (ref: ShortcutRef) => shortcutKeysLabel(ref, app, os);
  const labelOf = (id: AreaId) =>
    areaLabels?.[id] ?? AREAS.find((candidate) => candidate.id === id)?.label ?? id;
  const item = (id: AreaId) => (
    <RailItem
      key={id}
      label={labelOf(id)}
      keys={keysOf(AREA_SHORTCUTS[id])}
      icon={AREA_ICONS[id]}
      badgeCount={badges?.[id]}
      badgeText={
        (badges?.[id] ?? 0) > 0 ? (badgeLabel?.(id, badges?.[id] ?? 0) ?? undefined) : undefined
      }
      dot={id === "inbox"}
      selected={area === id}
      private={id === "notes"}
      amberBadge={id === "docs"}
      testId={`rail-${id}`}
      {...resolve(id)}
    />
  );
  return (
    <nav aria-label={railLabel} {...stylex.props(styles.rail)}>
      {workspaceSwitcher === undefined ? null : (
        <>
          {workspaceSwitcher}
          <span aria-hidden="true" {...stylex.props(styles.workspaceDivider)} />
        </>
      )}
      {newMenu === undefined ? null : (
        <>
          <NewMenu
            app={app}
            {...newMenu}
            trigger={
              <RailTooltip
                label={newText}
                keys={keysOf("newMenu")}
                trigger={
                  <DropdownMenuTrigger
                    aria-label={newText}
                    data-testid="rail-new"
                    {...stylex.props(styles.item, styles.newItem)}
                  >
                    <Plus size={18} />
                  </DropdownMenuTrigger>
                }
              />
            }
          />
          <span aria-hidden="true" {...stylex.props(styles.workspaceDivider)} />
        </>
      )}
      <div {...stylex.props(styles.group)}>
        {areasForApp(app)
          .filter((entry) => areas === undefined || areas.includes(entry.id))
          .map((entry) => item(entry.id))}
      </div>
      <div {...stylex.props(styles.spacer)} />
      <div {...stylex.props(styles.group)}>
        {onSearch === undefined ? null : (
          <RailItem
            label={searchText}
            keys={keysOf("commandMenu")}
            icon={<Search size={18} />}
            onClick={onSearch}
            testId="rail-search"
          />
        )}
        {item("settings")}
        {account}
      </div>
    </nav>
  );
}
