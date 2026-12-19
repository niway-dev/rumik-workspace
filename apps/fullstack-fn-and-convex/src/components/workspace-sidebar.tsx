import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { Plus } from "lucide-react";
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  RumikSidebar,
  RumikSidebarBody,
  RumikSidebarFooter,
  RumikSidebarHeader,
  RumikSidebarNav,
  RumikSidebarSearch,
  RumikMark,
  RumikSidebarSwitcher,
  buildWorkspaceNav,
  type NavResolver,
  type NavTarget,
} from "@rumik/web-ui";
import type { LocalRow } from "@rumik/domain/repositories";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useOpenNewIssue } from "@/components/command-menu/workspace-commands";
import { useOpenChangeset, useReplicaRows, useSyncEngine, useSyncStatus } from "@rumik/sync-react";
import { getUsageAvailability } from "@/lib/usage/usage-fns";
import { SIGN_OUT_FAILED, unsyncedWarning } from "@/components/sync/account-footer";
import { SyncFooter } from "@/components/sync/sync-footer";
import { GettingStartedSidebarChip } from "@/components/home/getting-started";
import { useSignOut } from "@/hooks/use-session";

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

/** Open issues per team from the replica: live rows whose status is not completed or canceled. */
function countOpenByTeam(issues: LocalRow[], statuses: LocalRow[]): Map<string, number> {
  const categoryById = new Map(
    statuses
      .filter((row) => row.data.archivedAt === undefined)
      .map((row) => [row.id, String(row.data.category)]),
  );
  const counts = new Map<string, number>();
  for (const issue of issues) {
    if (issue.data.archivedAt !== undefined || !issue.scopeKey.startsWith("team:")) continue;
    const category = categoryById.get(String(issue.data.statusId)) ?? "backlog";
    if (category === "completed" || category === "canceled") continue;
    const teamId = issue.scopeKey.slice("team:".length);
    counts.set(teamId, (counts.get(teamId) ?? 0) + 1);
  }
  return counts;
}

/** The place a URL shows, in the sidebar's app-neutral terms, so the matching row is selected. */
function targetOfPath(
  pathname: string,
  base: string,
  teams: readonly { id: string; key: string }[],
): NavTarget | null {
  if (pathname === base || pathname === `${base}/`) return { kind: "home" };
  const fixed: Record<string, NavTarget> = {
    [`${base}/today`]: { kind: "today" },
    [`${base}/this-week`]: { kind: "this-week" },
    [`${base}/docs`]: { kind: "workspace-docs" },
    [`${base}/workspace`]: { kind: "workspace" },
    [`${base}/settings/agents`]: { kind: "agents" },
    [`${base}/settings/general`]: { kind: "general" },
    [`${base}/settings/members`]: { kind: "settings" },
    [`${base}/settings/integrations`]: { kind: "integrations" },
    [`${base}/settings/usage`]: { kind: "usage" },
  };
  if (pathname in fixed) return fixed[pathname] ?? null;
  const team = /^(.*)\/team\/([^/]+)(?:\/(issues|docs|sprints)(\/.*)?)?\/?$/.exec(pathname);
  if (team === null || team[1] !== base) return null;
  const teamId = teams.find((entry) => entry.key === team[2])?.id;
  if (teamId === undefined) return null;
  if (team[3] === undefined) return { kind: "team", teamId };
  if (team[3] === "issues") return { kind: "team-issues", teamId };
  return team[3] === "sprints" ? { kind: "team-sprints", teamId } : { kind: "team-docs", teamId };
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
  const { pending } = useSyncStatus();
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
  // The private draft and the counts come from the replica, so a reload shows them before Convex answers.
  const { changeset } = useOpenChangeset();
  const replicaTeams = useReplicaRows("teams");
  const replicaIssues = useReplicaRows("issues");
  const replicaStatuses = useReplicaRows("statuses");

  const base = `/w/${slug}`;
  // Live `listTeams` lists the member's teams; until it answers, the replica's teams stand in so the
  // tree and the draft paint before Convex does (as the draft lookup below does).
  const memberTeams = useMemo(
    () =>
      teams !== undefined
        ? teams
            .filter((team) => team.isMember)
            .map((team) => ({ id: team.teamId, key: team.key, name: team.name }))
        : (replicaTeams ?? [])
            .filter((row) => row.data.archivedAt === undefined && typeof row.data.key === "string")
            .map((row) => ({
              id: row.id,
              key: String(row.data.key),
              name: String(row.data.name ?? row.data.key),
            })),
    [teams, replicaTeams],
  );
  const openIssues = useMemo(
    () => countOpenByTeam(replicaIssues ?? [], replicaStatuses ?? []),
    [replicaIssues, replicaStatuses],
  );

  // The open draft, when it has ops; it opens the issues page of the team its first op targets.
  const draftTeamId = changeset?.ops[0]?.targetScopeKey.startsWith("team:")
    ? changeset.ops[0].targetScopeKey.slice("team:".length)
    : null;
  const draftTeam = findDraftTeam(teams, replicaTeams, draftTeamId);

  const nav = buildWorkspaceNav({
    teams: memberTeams,
    openIssues,
    draft:
      changeset === null ||
      changeset.ops.length === 0 ||
      draftTeam === undefined ||
      draftTeamId === null
        ? null
        : { id: "open", name: changeset.name, count: changeset.ops.length, teamId: draftTeamId },
    current: targetOfPath(pathname, base, memberTeams),
    copy: {
      settings: "Members",
    },
    options: {
      home: true,
      general: isAdmin,
      settings: isAdmin,
      integrations: isAdmin,
      usage: isAdmin && usage?.configured === true,
      directory: true,
      sprints: true,
    },
  });

  const teamKeyOf = (teamId: string) => memberTeams.find((team) => team.id === teamId)?.key ?? "";
  const resolve: NavResolver = (target) => {
    switch (target.kind) {
      case "home":
        return { render: <Link to="/w/$slug" params={{ slug }} /> };
      case "today":
        return { render: <Link to="/w/$slug/today" params={{ slug }} /> };
      case "this-week":
        return { render: <Link to="/w/$slug/this-week" params={{ slug }} /> };
      case "workspace-docs":
        return {
          render: (
            <Link to="/w/$slug/docs" params={{ slug }} search={{ doc: undefined, tab: "editor" }} />
          ),
        };
      case "workspace":
        return { render: <Link to="/w/$slug/workspace" params={{ slug }} /> };
      case "team":
        return {
          render: (
            <Link
              to="/w/$slug/team/$teamKey"
              params={{ slug, teamKey: teamKeyOf(target.teamId) }}
            />
          ),
        };
      case "team-issues":
        return {
          render: (
            <Link
              to="/w/$slug/team/$teamKey/issues"
              params={{ slug, teamKey: teamKeyOf(target.teamId) }}
              search={{ layout: "board", peek: undefined }}
            />
          ),
        };
      case "team-sprints":
        return {
          render: (
            <Link
              to="/w/$slug/team/$teamKey/sprints"
              params={{ slug, teamKey: teamKeyOf(target.teamId) }}
            />
          ),
        };
      case "team-docs":
        return {
          render: (
            <Link
              to="/w/$slug/team/$teamKey/docs"
              params={{ slug, teamKey: teamKeyOf(target.teamId) }}
              search={{ doc: undefined, tab: "editor" }}
            />
          ),
        };
      case "agents":
        return { render: <Link to="/w/$slug/settings/agents" params={{ slug }} /> };
      case "general":
        return { render: <Link to="/w/$slug/settings/general" params={{ slug }} /> };
      case "settings":
        return { render: <Link to="/w/$slug/settings/members" params={{ slug }} /> };
      case "integrations":
        return { render: <Link to="/w/$slug/settings/integrations" params={{ slug }} /> };
      case "usage":
        return { render: <Link to="/w/$slug/settings/usage" params={{ slug }} /> };
      case "notes":
        // Quick Notes is a desktop screen: the web never builds the row (`options.notes` is off).
        return {};
    }
  };

  // The command menu toggles on Ctrl or Cmd with K (its own window listener), so the search row
  // sends that key instead of owning the menu's open state.
  const openCommandMenu = () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", metaKey: true }));

  const onSignOut = async () => {
    if (pending > 0 && !window.confirm(unsyncedWarning(pending))) return;
    try {
      await signOut.mutateAsync();
    } catch {
      window.alert(SIGN_OUT_FAILED);
    }
  };

  return (
    <RumikSidebar>
      <RumikSidebarHeader
        onCompose={openNewIssue}
        switcher={
          <RumikSidebarSwitcher
            name={workspaceName}
            mark={<RumikMark size={18} />}
            nameLink={{
              render: <Link to="/w/$slug/workspace" params={{ slug }} />,
              selected: pathname === `${base}/workspace`,
            }}
          >
            <DropdownMenuLabel>{user?.email ?? ""}</DropdownMenuLabel>
            {(workspaces ?? []).map((workspace) => (
              <DropdownMenuItem
                key={workspace.workspaceId}
                onClick={() => navigate({ to: "/w/$slug", params: { slug: workspace.slug } })}
              >
                {workspace.name}
              </DropdownMenuItem>
            ))}
            <DropdownMenuItem onClick={() => navigate({ to: "/onboarding" })}>
              <Plus size={14} aria-hidden /> Create workspace
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => navigate({ to: "/w/$slug/preferences", params: { slug } })}
            >
              Preferences
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void onSignOut()}>Sign out</DropdownMenuItem>
          </RumikSidebarSwitcher>
        }
      />
      <RumikSidebarSearch onOpen={openCommandMenu} />
      <RumikSidebarBody>
        <RumikSidebarNav sections={nav} resolve={resolve} />
        <GettingStartedSidebarChip slug={slug} />
      </RumikSidebarBody>
      <RumikSidebarFooter>
        <SyncFooter />
      </RumikSidebarFooter>
    </RumikSidebar>
  );
}
