import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  BookText,
  Bot,
  CalendarDays,
  ChevronDown,
  ChevronRight,
  CircleDot,
  Gauge,
  Home,
  NotebookPen,
  Pencil,
  Plug,
  Settings,
  Sun,
  Timer,
  Users,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { RumikSidebarSection } from "./sidebar";
import { TeamMark } from "./team-mark";
import { SidebarItem, type SidebarItemProps } from "./sidebar-item";
import type { NavEntry, NavIcon, NavLink, NavSection, NavTarget, NavTeam } from "./workspace-nav";

const styles = stylex.create({
  teamRow: {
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
  teamOpen: { color: v5.ink, fontWeight: 500 },
  teamLabel: {
    flex: "1 1 auto",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  chevron: { color: v5.ink3, flexShrink: 0 },
  children: { display: "flex", flexDirection: "column", gap: "1px" },
});

const ICONS: Record<NavIcon, ReactNode> = {
  home: <Home size={14} />,
  today: <Sun size={14} />,
  week: <CalendarDays size={14} />,
  docs: <BookText size={14} />,
  notes: <NotebookPen size={14} />,
  agents: <Bot size={14} />,
  issues: <CircleDot size={14} />,
  sprints: <Timer size={14} />,
  draft: <Pencil size={14} />,
  settings: <Settings size={14} />,
  integrations: <Plug size={14} />,
  usage: <Gauge size={14} />,
  team: <Users size={14} />,
};

/** How a row reaches its place in one app: a route link, a tab, or a plain click. */
export type NavResolver = (
  target: NavTarget,
) => Pick<SidebarItemProps, "href" | "onClick" | "onAuxClick" | "render">;

function NavLinkRow({ entry, resolve }: { entry: NavLink; resolve: NavResolver }) {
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

/**
 * A team row that opens and closes its children (Issues, Docs). The row is a disclosure, not a
 * link: the children are the places. The open state starts from the model and then belongs to
 * the member, so it survives a navigation.
 */
function TeamTree({ team, resolve }: { team: NavTeam; resolve: NavResolver }) {
  const [open, setOpen] = useState(team.open);
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        {...stylex.props(styles.teamRow, open && styles.teamOpen)}
      >
        <TeamMark teamKey={team.teamKey} open={open} />
        <span {...stylex.props(styles.teamLabel)}>{team.label}</span>
        {open ? (
          <ChevronDown size={12} aria-hidden {...stylex.props(styles.chevron)} />
        ) : (
          <ChevronRight size={12} aria-hidden {...stylex.props(styles.chevron)} />
        )}
      </button>
      {open ? (
        <div {...stylex.props(styles.children)}>
          {team.children.map((child) => (
            <NavLinkRow key={child.id} entry={child} resolve={resolve} />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function NavEntryRow({ entry, resolve }: { entry: NavEntry; resolve: NavResolver }) {
  return entry.kind === "team" ? (
    <TeamTree team={entry} resolve={resolve} />
  ) : (
    <NavLinkRow entry={entry} resolve={resolve} />
  );
}

/**
 * Renders the sections of `buildWorkspaceNav`. Each app passes only `resolve`, which turns a
 * place into its own href or click; the rows, their order and their labels come from the model.
 */
export function RumikSidebarNav({
  sections,
  resolve,
}: {
  sections: readonly NavSection[];
  resolve: NavResolver;
}) {
  return (
    <>
      {sections.map((section) => (
        <RumikSidebarSection key={section.id} label={section.label}>
          {section.entries.map((entry) => (
            <NavEntryRow key={entry.id} entry={entry} resolve={resolve} />
          ))}
        </RumikSidebarSection>
      ))}
    </>
  );
}
