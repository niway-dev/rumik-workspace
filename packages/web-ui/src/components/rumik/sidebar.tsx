import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { ChevronDown, Monitor, Moon, Search, SquarePen, Sun } from "lucide-react";
import type { ReactNode } from "react";
import { useSidebarWidth } from "../../lib/sidebar-width-preferences";
import { Button } from "../ui/button";
import { SidebarItem, type SidebarItemProps } from "./sidebar-item";
import { SidebarResizeHandle } from "./sidebar-resize-handle";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "../ui/dropdown-menu";

const styles = stylex.create({
  nav: {
    backgroundColor: v5.side,
    boxSizing: "border-box",
    display: "flex",
    flex: "0 0 auto",
    flexDirection: "column",
    gap: "14px",
    minWidth: 0,
    position: "relative",
    paddingBlock: "10px",
    paddingInline: "8px",
  },
  header: {
    alignItems: "center",
    display: "flex",
    gap: "4px",
    minHeight: "32px",
  },
  switcherWrap: { flex: "1 1 auto", minWidth: 0 },
  switcher: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    fontWeight: 600,
    gap: "6px",
    justifyContent: "space-between",
    minHeight: "32px",
    paddingInline: "6px",
    width: "100%",
  },
  switcherMain: { alignItems: "center", display: "flex", gap: "8px", minWidth: 0 },
  switcherName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  switcherChevron: { color: v5.ink3, flexShrink: 0 },
  switcherSplit: { alignItems: "center", display: "flex", gap: "2px", minWidth: 0 },
  switcherLink: { flex: "1 1 auto", fontWeight: 600, minWidth: 0 },
  switcherCaret: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    cursor: "pointer",
    display: "flex",
    flexShrink: 0,
    height: "28px",
    justifyContent: "center",
    width: "24px",
  },
  search: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: v5.bg },
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink3,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.label,
    gap: "6px",
    height: "30px",
    paddingInline: "8px",
    textAlign: "left",
    width: "100%",
  },
  searchLabel: {
    flex: "1 1 auto",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  kbd: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  body: {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    gap: "14px",
    minHeight: 0,
    overflowY: "auto",
  },
  section: { display: "flex", flexDirection: "column", gap: "1px" },
  label: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    letterSpacing: "0.08em",
    paddingBottom: "6px",
    paddingInline: "8px",
    textTransform: "uppercase",
  },
  footer: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    color: v5.ink2,
    display: "flex",
    fontSize: typeScale.small,
    gap: "8px",
    justifyContent: "space-between",
    paddingBlock: "8px 0",
    paddingInline: "8px",
  },
  footerMain: { alignItems: "center", display: "flex", gap: "8px", minWidth: 0 },
});

/** The workspace navigation: a `nav` landmark that holds the header, body and footer. */
export function RumikSidebar({ children }: { children: ReactNode }) {
  const width = useSidebarWidth("workspace");
  return (
    <nav aria-label="Workspace" {...stylex.props(styles.nav)} style={{ width }}>
      {children}
      <SidebarResizeHandle id="workspace" label="Resize workspace sidebar" />
    </nav>
  );
}

/** The top row: the workspace switcher (`switcher`, a `RumikSidebarSwitcher`) and the compose button. */
export function RumikSidebarHeader({
  switcher,
  onCompose,
}: {
  switcher: ReactNode;
  onCompose?: () => void;
}) {
  return (
    <div {...stylex.props(styles.header)}>
      <div {...stylex.props(styles.switcherWrap)}>{switcher}</div>
      {onCompose === undefined ? null : (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="New issue"
          onClick={onCompose}
        >
          <SquarePen size={15} />
        </Button>
      )}
    </div>
  );
}

/**
 * The workspace name as a menu trigger. `mark` is the app's logo, shown before the name when
 * given. The children are the menu's rows (`DropdownMenuItem`, `DropdownMenuSeparator`): this
 * is where server, account and sign-out actions live.
 */
export function RumikSidebarSwitcher({
  name,
  mark,
  nameLink,
  children,
}: {
  name: string;
  mark?: ReactNode;
  /**
   * When given, the name is a link to the Workspace page and only the chevron opens the menu.
   * Without it the whole row is the menu trigger, as the desktop's account switcher is today.
   */
  nameLink?: Pick<SidebarItemProps, "href" | "onClick" | "onAuxClick" | "render" | "selected">;
  children: ReactNode;
}) {
  if (nameLink !== undefined) {
    return (
      <DropdownMenu>
        <div {...stylex.props(styles.switcherSplit)}>
          <div {...stylex.props(styles.switcherLink)}>
            <SidebarItem label={name} icon={mark} {...nameLink} />
          </div>
          <DropdownMenuTrigger {...stylex.props(styles.switcherCaret)} aria-label="Workspace menu">
            <ChevronDown size={12} aria-hidden {...stylex.props(styles.switcherChevron)} />
          </DropdownMenuTrigger>
        </div>
        <DropdownMenuContent align="start">{children}</DropdownMenuContent>
      </DropdownMenu>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger {...stylex.props(styles.switcher)} aria-label="Workspace menu">
        <span {...stylex.props(styles.switcherMain)}>
          {mark}
          <span {...stylex.props(styles.switcherName)}>{name}</span>
        </span>
        <ChevronDown size={12} aria-hidden {...stylex.props(styles.switcherChevron)} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The "Search or jump to…" field-looking button; it opens the command menu. */
export function RumikSidebarSearch({ onOpen }: { onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} {...stylex.props(styles.search)}>
      <Search size={13} aria-hidden />
      <span {...stylex.props(styles.searchLabel)}>Search or jump to…</span>
      <span aria-hidden {...stylex.props(styles.kbd)}>
        ⌘K
      </span>
    </button>
  );
}

/** The scrolling middle of the sidebar, which holds the sections. */
export function RumikSidebarBody({ children }: { children: ReactNode }) {
  return <div {...stylex.props(styles.body)}>{children}</div>;
}

/** A group of rows under an optional caps label. */
export function RumikSidebarSection({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div {...stylex.props(styles.section)}>
      {label ? <div {...stylex.props(styles.label)}>{label}</div> : null}
      {children}
    </div>
  );
}

/** The bottom row: the sync status on the left (`children`) and the theme toggle on the right. */
export function RumikSidebarFooter({
  children,
  trailing,
}: {
  children: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <div {...stylex.props(styles.footer)}>
      <div {...stylex.props(styles.footerMain)}>{children}</div>
      {trailing}
    </div>
  );
}

export type ThemePreference = "system" | "light" | "dark";

const THEME_ICON = { system: Monitor, light: Sun, dark: Moon } as const;
const THEME_NEXT: Record<ThemePreference, ThemePreference> = {
  system: "light",
  light: "dark",
  dark: "system",
};
const THEME_LABEL: Record<ThemePreference, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

/** One icon button that cycles System, Light, Dark; the icon shows the current choice. */
export function RumikSidebarThemeToggle({
  theme,
  onChange,
}: {
  theme: ThemePreference;
  onChange: (next: ThemePreference) => void;
}) {
  const Icon = THEME_ICON[theme];
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={`Theme: ${THEME_LABEL[theme]}. Switch to ${THEME_LABEL[THEME_NEXT[theme]]}`}
      title={`Theme: ${THEME_LABEL[theme]}`}
      onClick={() => onChange(THEME_NEXT[theme])}
    >
      <Icon size={14} aria-hidden />
    </Button>
  );
}
