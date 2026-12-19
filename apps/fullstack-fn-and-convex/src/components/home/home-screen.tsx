import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import { api } from "@rumik/convex-api/convex/_generated/api";
import {
  HomeView,
  firstNameSuffix,
  greetingPeriod,
  longDateLabel,
  type HomeCopy,
  type HomeLinks,
} from "@rumik/web-ui";
import { GettingStartedSection } from "@/components/home/getting-started";
import { formatAgo, useHome, useMinuteNow, type HomeDoc, type HomeIssue } from "@rumik/sync-react";

import { useOpenNewIssue } from "@/components/command-menu/workspace-commands";

const MOD_KEY =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

const GREETINGS = {
  morning: "Good morning",
  afternoon: "Good afternoon",
  evening: "Good evening",
} as const;

/** "Good morning" before noon, "Good afternoon" before 18:00, "Good evening" after, in the member's zone. */
export function greetingFor(nowMs: number, zone: string): string {
  return GREETINGS[greetingPeriod(nowMs, zone)];
}

/** "Wednesday 16 December", in the member's zone. */
export function longDate(nowMs: number, zone: string): string {
  return longDateLabel(nowMs, zone);
}

/** "5 issues assigned to you, 1 agent lease running." */
export function summaryOf(assigned: number, leases: number): string {
  const parts = [
    `${assigned === 0 ? "No" : assigned} ${assigned === 1 ? "issue" : "issues"} assigned to you`,
  ];
  if (leases > 0) parts.push(`${leases} agent ${leases === 1 ? "lease" : "leases"} running`);
  return `${parts.join(", ")}.`;
}

/** The web's words for Home. The page is English-only here, as the rest of the web app is. */
const COPY: HomeCopy = {
  welcomeBack: "Welcome back",
  quickActions: "Quick actions",
  newIssue: "New issue",
  newDoc: "New doc",
  search: "Search",
  assignedTitle: "Assigned to me",
  recentTitle: "Recently updated in my teams",
  leasesTitle: "Agent leases",
  docsTitle: "Recent docs",
  teamsTitle: "Your teams",
  myDay: "My day",
  agents: "Agents",
  docs: "Docs",
  browseTeams: "Browse all teams",
  assignedEmpty: "Nothing assigned to you. Press {key} to file an issue.",
  recentEmpty: "Nothing has changed in your teams yet. Press {key} to file the first issue.",
  teamsEmpty: "You are not in a team yet.",
  draftKey: "DRAFT",
  untitledDoc: "Untitled",
  docOrigin: { workspace: "workspace", draft: "private" },
  openCount: (count) => `${count} open`,
  leasedBy: (agentName) => `Leased by ${agentName}`,
  leaseLeft: (minutes) => (minutes < 60 ? `${minutes}m left` : `${Math.floor(minutes / 60)}h left`),
  loading: (title) => `${title} (loading)`,
};

/** The workspace Home on the web: Convex data mapped into the shared `HomeView`. */
export function HomeScreen({
  slug,
  workspaceId,
  isAdmin = false,
}: {
  slug: string;
  workspaceId: string;
  /** An owner or admin (the Getting started card reads pending invitations only for them). */
  isAdmin?: boolean;
}) {
  const home = useHome();
  const navigate = useNavigate();
  const details = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const openNewIssue = useOpenNewIssue(slug, workspaceId);
  const title = details.data?.name ?? slug;

  const nowMs = useMinuteNow();

  const openIssue = (issue: HomeIssue) =>
    void navigate({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug, teamKey: issue.teamKey },
      // A create the server has not numbered opens by its id, like the board does.
      search: { layout: "board", peek: issue.key ?? issue.id },
    });
  const openDoc = (doc: HomeDoc) =>
    void (doc.origin === "team" && doc.teamKey !== null
      ? navigate({
          to: "/w/$slug/team/$teamKey/docs",
          params: { slug, teamKey: doc.teamKey },
          search: { doc: doc.id, tab: "editor" },
        })
      : navigate({
          to: "/w/$slug/docs",
          params: { slug },
          search: { doc: doc.id, tab: "editor" },
        }));
  const openTeam = (teamKey: string) =>
    void navigate({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug, teamKey },
      search: { layout: "board", peek: undefined },
    });

  // The command menu owns Cmd/Ctrl+K on `window`; this presses the same key rather than reaching
  // into its state, so the button and the shortcut can never disagree.
  const openSearch = () =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }));

  const links: HomeLinks = {
    myDay: ({ children, ...look }) => (
      <Link to="/w/$slug/today" params={{ slug }} {...look}>
        {children}
      </Link>
    ),
    agents: ({ children, ...look }) => (
      <Link to="/w/$slug/settings/agents" params={{ slug }} {...look}>
        {children}
      </Link>
    ),
    docs: ({ children, ...look }) => (
      <Link
        to="/w/$slug/docs"
        params={{ slug }}
        search={{ doc: undefined, tab: "editor" }}
        {...look}
      >
        {children}
      </Link>
    ),
    // The empty-teams link carries no styling of its own, as before the page was shared.
    browseTeams: ({ children }) => (
      <Link to="/w/$slug/workspace" params={{ slug }} hash="teams">
        {children}
      </Link>
    ),
  };

  const ready = home.state === "ready" ? home : null;
  return (
    <HomeView
      title={title}
      loading={ready === null}
      intro={
        ready === null
          ? null
          : {
              dateLabel: longDate(nowMs, ready.zone),
              greeting: `${greetingFor(nowMs, ready.zone)}${firstNameSuffix(ready.memberName)}`,
              summary: summaryOf(ready.assignedCount, ready.leases.length),
            }
      }
      nowMs={nowMs}
      formatAgo={formatAgo}
      assigned={ready?.assigned ?? []}
      assignedCount={ready?.assignedCount ?? 0}
      recent={ready?.recent ?? []}
      leases={ready?.leases ?? []}
      docs={ready?.docs ?? []}
      teams={ready?.teams ?? []}
      copy={COPY}
      keys={{ newIssue: ["C"], search: [MOD_KEY, "K"] }}
      runUrlMode="link"
      links={links}
      onNewIssue={openNewIssue}
      onNewDoc={() =>
        void navigate({
          to: "/w/$slug/docs",
          params: { slug },
          search: { doc: undefined, tab: "editor" },
        })
      }
      onSearch={openSearch}
      onOpenIssue={openIssue}
      onOpenDoc={openDoc}
      onOpenTeam={openTeam}
      banner={
        <GettingStartedSection
          slug={slug}
          workspaceId={workspaceId}
          isAdmin={isAdmin}
          hasIssues={ready === null ? undefined : ready.recent.length > 0}
          onNewIssue={openNewIssue}
        />
      }
    />
  );
}
