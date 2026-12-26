import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Bot,
  Building2,
  CalendarRange,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Gauge,
  Inbox,
  Layers,
  Pin,
  Plug,
  Settings,
  Sun,
  Timer,
  Trash2,
  UserCheck,
  UserPen,
  UserRound,
  Users,
  X,
} from "lucide-react";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type {
  PanelGroup,
  PanelIcon,
  PanelLink,
  PanelModel,
  PanelTarget,
} from "../../lib/navigation/area-panel";
import { useUiCopy } from "../../lib/copy/context";
import { usePanelWidth } from "../../lib/navigation/panel-width";
import { PanelResizeHandle } from "./panel-resize-handle";
import { SidebarItem, type SidebarItemProps } from "./sidebar-item";
import { TeamMark } from "./team-mark";

const phone = "@media (max-width: 820px)";

const styles = stylex.create({
  panel: {
    backgroundColor: v5.side,
    borderInlineEndColor: v5.line,
    borderInlineEndStyle: "solid",
    borderInlineEndWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    display: "flex",
    flex: "0 0 auto",
    flexDirection: "column",
    fontFamily: v5.fontUi,
    minHeight: 0,
    position: "relative",
  },
  // Over the page on a phone: full width, never more than 42% of the screen, scrolling inside.
  stacked: {
    borderBlockEndColor: v5.line,
    borderBlockEndStyle: "solid",
    borderBlockEndWidth: { default: 0, [phone]: "1px" },
    borderInlineEndWidth: { default: "1px", [phone]: 0 },
    maxHeight: { default: null, [phone]: "42%" },
    width: { default: "var(--rumik-panel-width)", [phone]: "100%" },
  },
  // The footer and the resize handle have no room, and nothing to resize, on a phone.
  wideOnly: { display: { default: "contents", [phone]: "none" } },
  title: {
    color: v5.ink,
    fontSize: typeScale.ui,
    fontWeight: 600,
    margin: 0,
    paddingBlock: "12px 8px",
    paddingInline: "16px",
  },
  body: {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    gap: "12px",
    minHeight: 0,
    overflowY: "auto",
    paddingBlock: "0 12px",
    paddingInline: "8px",
  },
  section: { display: "flex", flexDirection: "column", gap: "1px" },
  sectionLabel: {
    color: v5.ink3,
    fontSize: typeScale.caption,
    fontWeight: 500,
    letterSpacing: "0.04em",
    paddingBlock: "4px",
    paddingInline: "8px",
    textTransform: "uppercase",
  },
  groupRow: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    gap: "8px",
    minHeight: "28px",
    paddingInline: "8px",
    textAlign: "left",
    width: "100%",
  },
  groupOpen: { color: v5.ink, fontWeight: 500 },
  groupLabel: {
    flex: "1 1 auto",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  chevron: { color: v5.ink3, flexShrink: 0 },
  children: { display: "flex", flexDirection: "column", gap: "1px" },
  slot: { display: "flex", flex: "1 1 auto", flexDirection: "column", minHeight: 0 },
  foot: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
    paddingBlock: "4px",
    paddingInline: "8px",
  },
  pinWrap: { display: "flex", flexDirection: "column", width: "100%" },
  pinRow: { alignItems: "center", display: "flex", position: "relative", width: "100%" },
  pinError: {
    color: v5.danger,
    fontSize: typeScale.small,
    margin: 0,
    paddingBlock: "2px",
    paddingInline: "8px",
  },
  unpin: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink3,
    cursor: "pointer",
    display: "inline-flex",
    height: "22px",
    insetInlineEnd: "4px",
    justifyContent: "center",
    opacity: { default: 0, ":focus-visible": 1 },
    position: "absolute",
    width: "22px",
  },
  unpinOn: { opacity: 1 },
});

const ICONS: Record<PanelIcon, ReactNode> = {
  today: <Sun size={14} />,
  week: <CalendarRange size={14} />,
  inbox: <Inbox size={14} />,
  trash: <Trash2 size={14} />,
  assigned: <UserCheck size={14} />,
  created: <UserPen size={14} />,
  pin: <Pin size={14} />,
  agents: <Bot size={14} />,
  issues: <CircleDot size={14} />,
  sprints: <Timer size={14} />,
  views: <Layers size={14} />,
  team: <Users size={14} />,
  preferences: <UserRound size={14} />,
  workspace: <Building2 size={14} />,
  teams: <Users size={14} />,
  general: <Settings size={14} />,
  members: <Users size={14} />,
  integrations: <Plug size={14} />,
  usage: <Gauge size={14} />,
};

/** Screens that draw their own header row: the panel puts no title over them. */
const SLOT_OWNS_HEADER: ReadonlySet<PanelModel["slot"]> = new Set(["docs-explorer", "settings"]);

/** How a row reaches its place in one app: a route link, a tab, or a plain click. */
export type PanelResolver = (
  target: PanelTarget,
) => Pick<SidebarItemProps, "href" | "onClick" | "onAuxClick" | "render">;

function PanelLinkRow({ entry, resolve }: { entry: PanelLink; resolve: PanelResolver }) {
  return (
    <SidebarItem
      label={entry.label}
      icon={ICONS[entry.icon]}
      count={entry.count}
      level={entry.level}
      selected={entry.selected}
      {...resolve(entry.target)}
    />
  );
}

function PanelPinRow({
  entry,
  resolve,
  onUnpinPin,
}: {
  entry: PanelLink;
  resolve: PanelResolver;
  onUnpinPin?: (pinId: string) => void | Promise<void>;
}) {
  const copy = useUiCopy().nav.panel;
  const [revealed, setRevealed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pinId = entry.target.kind === "pin" ? entry.target.pinId : null;
  const unpin = async () => {
    if (pinId === null || onUnpinPin === undefined) return;
    try {
      setError(null);
      await onUnpinPin(pinId);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : copy.unpinFailed);
    }
  };
  return (
    <div
      {...stylex.props(styles.pinWrap)}
      onMouseEnter={() => setRevealed(true)}
      onMouseLeave={() => setRevealed(false)}
      onFocus={() => setRevealed(true)}
      onBlur={() => setRevealed(false)}
    >
      <div {...stylex.props(styles.pinRow)}>
        <PanelLinkRow entry={entry} resolve={resolve} />
        {pinId !== null && onUnpinPin !== undefined ? (
          <button
            type="button"
            aria-label={copy.unpin({ name: entry.label })}
            title={copy.unpin({ name: entry.label })}
            onClick={() => void unpin()}
            {...stylex.props(styles.unpin, revealed && styles.unpinOn)}
          >
            <X size={12} aria-hidden />
          </button>
        ) : null}
      </div>
      {error !== null ? (
        <p role="alert" {...stylex.props(styles.pinError)}>
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** A team that opens and closes its rows. It is a disclosure, not a link: the rows are the places. */
function PanelGroupRow({ group, resolve }: { group: PanelGroup; resolve: PanelResolver }) {
  const [open, setOpen] = useState(group.open);
  // The member can navigate to another team while the panel stays mounted: that team opens.
  useEffect(() => {
    if (group.open) setOpen(true);
  }, [group.open]);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        {...stylex.props(styles.groupRow, open && styles.groupOpen)}
      >
        <TeamMark teamKey={group.teamKey} open={open} />
        <span {...stylex.props(styles.groupLabel)}>{group.label}</span>
        {open ? (
          <ChevronDown size={12} aria-hidden {...stylex.props(styles.chevron)} />
        ) : (
          <ChevronRight size={12} aria-hidden {...stylex.props(styles.chevron)} />
        )}
      </button>
      {open ? (
        <div {...stylex.props(styles.children)}>
          {group.children.map((child) => (
            <PanelLinkRow key={child.id} entry={child} resolve={resolve} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export type AreaPanelProps = {
  model: PanelModel;
  resolve: PanelResolver;
  /**
   * What an area with a `slot` shows (the docs explorer, the notes list, `SettingsPanel`). The docs
   * explorer and `SettingsPanel` draw their own header, so the panel adds no title over them.
   */
  slots?: Partial<Record<NonNullable<PanelModel["slot"]>, ReactNode>>;
  /** Above the body: the workspace switcher, when the app has one. */
  header?: ReactNode;
  /**
   * The screen that fills the slot is not on screen (still loading, or it cannot be shown), so
   * its header row is not there: the panel draws the area's title itself.
   */
  slotPending?: boolean;
  /** Below the body: the sync state, the getting-started chip. */
  footer?: ReactNode;
  resizeLabel?: string;
  /** Remove a pin from Home's Pins list; each pin row gets an Unpin button on hover/focus. */
  onUnpinPin?: (pinId: string) => void | Promise<void>;
  /** On a phone, take the full width over the page. `NavShell` sets it. */
  stackOnPhone?: boolean;
};

/**
 * The panel next to the rail: the rows of `buildAreaPanel` or, for Docs and Notes, the screen the
 * app puts in the slot. Its width is the one preference every area shares; the handle on its
 * trailing edge changes it.
 */
export function AreaPanel({
  model,
  resolve,
  slots,
  header,
  slotPending = false,
  footer,
  resizeLabel,
  onUnpinPin,
  stackOnPhone = false,
}: AreaPanelProps) {
  const width = usePanelWidth();
  const copy = useUiCopy().nav.panel;
  const trailing = (
    <>
      {footer}
      <PanelResizeHandle label={resizeLabel ?? copy.resize} />
    </>
  );
  return (
    <aside
      aria-label={model.title}
      data-area={model.area}
      // An inline width would beat the phone rule, so a stacked panel passes it as a variable.
      style={stackOnPhone ? ({ "--rumik-panel-width": `${width}px` } as CSSProperties) : { width }}
      {...stylex.props(styles.panel, stackOnPhone && styles.stacked)}
    >
      {header}
      {SLOT_OWNS_HEADER.has(model.slot) && !slotPending ? null : (
        <h2 {...stylex.props(styles.title)}>{model.title}</h2>
      )}
      {model.slot === null ? (
        <div {...stylex.props(styles.body)}>
          {model.sections.map((section) => (
            <div key={section.id} {...stylex.props(styles.section)}>
              {section.label === undefined ? null : (
                <div {...stylex.props(styles.sectionLabel)}>{section.label}</div>
              )}
              {section.items.map((item) =>
                item.kind === "group" ? (
                  <PanelGroupRow key={item.id} group={item} resolve={resolve} />
                ) : item.target.kind === "pin" && onUnpinPin !== undefined ? (
                  <PanelPinRow
                    key={item.id}
                    entry={item}
                    resolve={resolve}
                    onUnpinPin={onUnpinPin}
                  />
                ) : (
                  <PanelLinkRow key={item.id} entry={item} resolve={resolve} />
                ),
              )}
            </div>
          ))}
        </div>
      ) : (
        <div {...stylex.props(styles.slot)}>{slots?.[model.slot] ?? null}</div>
      )}
      {model.foot.length === 0 ? null : (
        <div {...stylex.props(styles.foot)}>
          {model.foot.map((entry) => (
            <PanelLinkRow key={entry.id} entry={entry} resolve={resolve} />
          ))}
        </div>
      )}
      {stackOnPhone ? <div {...stylex.props(styles.wideOnly)}>{trailing}</div> : trailing}
    </aside>
  );
}
