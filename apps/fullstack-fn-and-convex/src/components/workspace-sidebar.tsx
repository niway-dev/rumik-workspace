import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { ChevronsUpDown, CircleDot, Home, ListTree, Lock, Plus, Settings } from "lucide-react";
import { v5 } from "@rumik/tokens/v5.stylex";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  RumikSidebar,
  SyncStatus,
  TeamMark,
  type SidebarItemProps,
  type SidebarSection,
} from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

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
  footer: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0, width: "100%" },
  account: { alignItems: "center", display: "flex", gap: "8px", justifyContent: "space-between" },
  // A long email truncates instead of pushing the button out of the sidebar.
  email: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  signOut: { flexShrink: 0 },
});

type Props = {
  slug: string;
  workspaceId: string;
  workspaceName: string;
  isAdmin: boolean;
};

/** The v5 sidebar of one workspace, built from live `listTeams` and `listMyWorkspaces`. */
export function WorkspaceSidebar({ slug, workspaceId, workspaceName, isAdmin }: Props) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const signOut = useSignOut();
  const { data: user } = useQuery(convexQuery(api.auth.getCurrentUser, {}));
  const { data: teams } = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const { data: workspaces } = useQuery(convexQuery(api.workspaces.listMyWorkspaces, {}));
  const { data: changesets } = useQuery(
    convexQuery(api.changesets.listMyChangesets, { workspaceId, status: "open" }),
  );

  const base = `/w/${slug}`;
  const link = (
    label: string,
    to: "/w/$slug" | "/w/$slug/teams" | "/w/$slug/settings/members",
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
    ]);

  // Open drafts with ops; each opens the issues page of the team its first op targets.
  const draftItems: SidebarItemProps[] = (changesets ?? []).flatMap((changeset) => {
    const team = (teams ?? []).find((row) => row.teamId === changeset.teamId);
    if (changeset.opCount === 0 || team === undefined) return [];
    return [
      {
        label: changeset.name,
        icon: <Lock size={14} />,
        count: changeset.opCount,
        render: (
          <Link
            to="/w/$slug/team/$teamKey/issues"
            params={{ slug, teamKey: team.key }}
            search={{ layout: "board", peek: undefined }}
          />
        ),
      },
    ];
  });

  const sections: SidebarSection[] = [
    { items: [link("Home", "/w/$slug", <Home size={14} />, base)] },
    {
      label: "Teams",
      items: [
        ...teamItems,
        link("All teams", "/w/$slug/teams", <ListTree size={14} />, `${base}/teams`),
      ],
    },
  ];
  if (draftItems.length > 0) sections.push({ label: "Private drafts", items: draftItems });
  if (isAdmin) {
    sections.push({
      label: "Workspace",
      items: [
        link(
          "Settings",
          "/w/$slug/settings/members",
          <Settings size={14} />,
          `${base}/settings/members`,
        ),
      ],
    });
  }

  return (
    <RumikSidebar
      workspaceName={workspaceName}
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
      footer={
        <div {...stylex.props(styles.footer)}>
          <SyncStatus state="synced" label="Synced" />
          <div {...stylex.props(styles.account)}>
            <span {...stylex.props(styles.email)}>{user?.email ?? ""}</span>
            <Button
              variant="outline"
              size="sm"
              onClick={() => signOut.mutate()}
              {...stylex.props(styles.signOut)}
            >
              Sign out
            </Button>
          </div>
        </div>
      }
    />
  );
}
