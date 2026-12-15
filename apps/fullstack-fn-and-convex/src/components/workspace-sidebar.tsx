import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import {
  Bot,
  CalendarDays,
  Gauge,
  ChevronsUpDown,
  BookText,
  CircleDot,
  Home,
  ListTree,
  Lock,
  Plug,
  Plus,
  Settings,
  SlidersHorizontal,
  Sun,
} from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { getUsageAvailability } from "@/lib/usage/usage-fns";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  RumikSidebar,
  TeamMark,
  type SidebarItemProps,
  type SidebarSection,
} from "@rumik/web-ui";
import type { LocalRow } from "@rumik/domain/repositories";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useOpenNewIssue } from "@/components/command-menu/workspace-commands";
import { useOpenChangeset, useReplicaRows, useSyncEngine } from "@rumik/sync-react";

import { AccountFooter } from "@/components/sync/account-footer";
import { useSignOut } from "@/hooks/use-session";

const styles = stylex.create({
  switcher: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: "6px",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: "13px",
    fontWeight: 600,
    gap: "6px",
    justifyContent: "space-between",
    minHeight: "28px",
    paddingInline: "4px",
    width: "100%",
  },
  switcherName: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
});

/**
 * The team the draft targets. Live `listTeams` wins when it has answered; until then the replica's
 * `teams` rows stand in, so the Private drafts section paints before Convex does.
 */
function findDraftTeam(
  teams: { teamId: string; key: string }[] | undefined,
  replicaTeams: LocalRow[] | undefined,
  draftTeamId: string | null,
): { key: string } | undefined {
  if (draftTeamId === null) return undefined;
  if (teams !== undefined) return teams.find((team) => team.teamId === draftTeamId);
  const row = (replicaTeams ?? []).find(
    (team) => team.id === draftTeamId && team.data.archivedAt === undefined,
  );
  return typeof row?.data.key === "string" ? { key: row.data.key } : undefined;
}

type Props = {
  slug: string;
  workspaceId: string;
  workspaceName: string;
  isAdmin: boolean;
};

/** The v5 sidebar of one workspace, built from live `listTeams` and `listMyWorkspaces`. */
export function WorkspaceSidebar({ slug, workspaceId, workspaceName, isAdmin }: Props) {
  const openNewIssue = useOpenNewIssue(slug, workspaceId);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { signOutLocal } = useSyncEngine();
  const signOut = useSignOut(signOutLocal);
  const { data: user } = useQuery(convexQuery(api.auth.getCurrentUser, {}));
  const { data: teams } = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const { data: workspaces } = useQuery(convexQuery(api.workspaces.listMyWorkspaces, {}));
  // Usage & Quotas exists only where a metering API is set up; the answer holds no secret.
  const { data: usage } = useQuery({
    queryKey: ["usage-availability"],
    queryFn: () => getUsageAvailability(),
    enabled: isAdmin,
    staleTime: Number.POSITIVE_INFINITY,
  });
  // The private draft comes from the replica, so a reload lists it before Convex answers.
  const { changeset } = useOpenChangeset();
  const replicaTeams = useReplicaRows("teams");

  const base = `/w/${slug}`;
  const link = (
    label: string,
    to:
      | "/w/$slug"
      | "/w/$slug/teams"
      | "/w/$slug/settings/members"
      | "/w/$slug/settings/agents"
      | "/w/$slug/settings/integrations"
      | "/w/$slug/settings/usage"
      | "/w/$slug/today"
      | "/w/$slug/this-week"
      | "/w/$slug/preferences",
    icon: SidebarItemProps["icon"],
    path: string,
  ): SidebarItemProps => ({
    label,
    icon,
    selected: pathname === path,
    render: <Link to={to} params={{ slug }} />,
  });

  const teamItems: SidebarItemProps[] = (teams ?? [])
    .filter((team) => team.isMember)
    .flatMap((team): SidebarItemProps[] => [
      {
        label: team.name,
        icon: <TeamMark teamKey={team.key} open />,
        selected:
          pathname === `${base}/team/${team.key}` ||
          (pathname.startsWith(`${base}/team/${team.key}/`) &&
            !pathname.startsWith(`${base}/team/${team.key}/issues`)),
        render: <Link to="/w/$slug/team/$teamKey/settings" params={{ slug, teamKey: team.key }} />,
      },
      {
        label: "Issues",
        level: 1,
        icon: <CircleDot size={14} />,
        selected: pathname === `${base}/team/${team.key}/issues`,
        render: (
          <Link
            to="/w/$slug/team/$teamKey/issues"
            params={{ slug, teamKey: team.key }}
            search={{ layout: "board", peek: undefined }}
          />
        ),
      },
      {
        label: "Docs",
        level: 1,
        icon: <BookText size={14} />,
        selected: pathname === `${base}/team/${team.key}/docs`,
        render: (
          <Link
            to="/w/$slug/team/$teamKey/docs"
            params={{ slug, teamKey: team.key }}
            search={{ doc: undefined, tab: "editor" }}
          />
        ),
      },
    ]);

  // The open draft, when it has ops; it opens the issues page of the team its first op targets.
  const draftTeamId = changeset?.ops[0]?.targetScopeKey.startsWith("team:")
    ? changeset.ops[0].targetScopeKey.slice("team:".length)
    : null;
  const draftTeam = findDraftTeam(teams, replicaTeams, draftTeamId);
  const draftItems: SidebarItemProps[] =
    changeset === null || changeset.ops.length === 0 || draftTeam === undefined
      ? []
      : [
          {
            label: changeset.name,
            icon: <Lock size={14} />,
            count: changeset.ops.length,
            render: (
              <Link
                to="/w/$slug/team/$teamKey/issues"
                params={{ slug, teamKey: draftTeam.key }}
                search={{ layout: "board", peek: undefined }}
              />
            ),
          },
        ];

  const sections: SidebarSection[] = [
    {
      items: [
        link("Home", "/w/$slug", <Home size={14} />, base),
        link("Today", "/w/$slug/today", <Sun size={14} />, `${base}/today`),
        link("This week", "/w/$slug/this-week", <CalendarDays size={14} />, `${base}/this-week`),
        {
          label: "Workspace Docs",
          icon: <BookText size={14} />,
          selected: pathname === `${base}/docs`,
          render: (
            <Link to="/w/$slug/docs" params={{ slug }} search={{ doc: undefined, tab: "editor" }} />
          ),
        },
      ],
    },
    {
      label: "Teams",
      items: [
        ...teamItems,
        link("All teams", "/w/$slug/teams", <ListTree size={14} />, `${base}/teams`),
      ],
    },
  ];
  if (draftItems.length > 0) sections.push({ label: "Private drafts", items: draftItems });
  // Agents and Preferences belong to the member, not the workspace: every member reaches them.
  // Settings is added below for admins only.
  const workspaceItems: SidebarItemProps[] = [
    link(
      "Preferences",
      "/w/$slug/preferences",
      <SlidersHorizontal size={14} />,
      `${base}/preferences`,
    ),
    link("Agents", "/w/$slug/settings/agents", <Bot size={14} />, `${base}/settings/agents`),
  ];
  if (isAdmin) {
    // GitHub's App and installation are workspace-wide, so Integrations sits with Settings.
    workspaceItems.push(
      link(
        "Integrations",
        "/w/$slug/settings/integrations",
        <Plug size={14} />,
        `${base}/settings/integrations`,
      ),
    );
    workspaceItems.unshift(
      link(
        "Settings",
        "/w/$slug/settings/members",
        <Settings size={14} />,
        `${base}/settings/members`,
      ),
    );
    if (usage?.configured === true) {
      workspaceItems.push(
        link(
          "Usage & Quotas",
          "/w/$slug/settings/usage",
          <Gauge size={14} />,
          `${base}/settings/usage`,
        ),
      );
    }
  }
  sections.push({ label: "Workspace", items: workspaceItems });

  return (
    <RumikSidebar
      workspaceName={workspaceName}
      onCompose={openNewIssue}
      header={
        <DropdownMenu>
          <DropdownMenuTrigger {...stylex.props(styles.switcher)} aria-label="Switch workspace">
            <span {...stylex.props(styles.switcherName)}>{workspaceName}</span>
            <ChevronsUpDown size={14} aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {(workspaces ?? []).map((workspace) => (
              <DropdownMenuItem
                key={workspace.workspaceId}
                onClick={() => navigate({ to: "/w/$slug", params: { slug: workspace.slug } })}
              >
                {workspace.name}
              </DropdownMenuItem>
            ))}
            <DropdownMenuSeparator />
            <DropdownMenuItem onClick={() => navigate({ to: "/onboarding" })}>
              <Plus size={14} aria-hidden /> Create workspace
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      }
      sections={sections}
      footer={<AccountFooter email={user?.email ?? ""} onSignOut={() => signOut.mutateAsync()} />}
    />
  );
}
