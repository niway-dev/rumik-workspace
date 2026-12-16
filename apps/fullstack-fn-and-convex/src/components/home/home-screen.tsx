import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { CircleDot, FileText, Plus, Search } from "lucide-react";
import { useEffect, useState } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button, PageHeader } from "@rumik/web-ui";
import { useHome, type Home, type HomeDoc, type HomeIssue } from "@rumik/sync-react";

import { useOpenNewIssue } from "@/components/command-menu/workspace-commands";
import {
  ActionKeys,
  AssignedGroupHead,
  AssignedRow,
  DocRow,
  EmptyBlock,
  HomeBlock,
  LeaseRow,
  Panel,
  RecentRow,
  SkeletonBlock,
  TeamRow,
} from "./home-blocks";

const styles = stylex.create({
  page: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "22px",
    marginInline: "auto",
    maxWidth: "1120px",
    paddingBlock: "28px 40px",
    paddingInline: "32px",
    width: "100%",
  },
  intro: { display: "flex", flexDirection: "column", gap: "6px" },
  cap: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
  },
  greeting: {
    color: v5.ink,
    fontSize: "21px",
    fontWeight: 600,
    letterSpacing: "-0.015em",
    lineHeight: 1.3,
    margin: 0,
  },
  summary: { color: v5.ink2, fontSize: "13px", margin: 0 },
  actions: { display: "flex", flexWrap: "wrap", gap: "8px" },
  columns: {
    alignItems: "start",
    display: "grid",
    gap: "28px",
    gridTemplateColumns: {
      default: "minmax(0, 1.55fr) minmax(0, 1fr)",
      "@media (max-width: 900px)": "minmax(0, 1fr)",
    },
  },
  column: { display: "flex", flexDirection: "column", gap: "22px", minWidth: 0 },
  link: { color: v5.ink2, textDecoration: "none" },
});

const MOD_KEY =
  typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";

/** "Good morning" before noon, "Good afternoon" before 18:00, "Good evening" after, in the member's zone. */
export function greetingFor(nowMs: number, zone: string): string {
  const hour = Number(
    new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: zone }).format(
      new Date(nowMs),
    ),
  );
  if (hour < 12) return "Good morning";
  if (hour < 18) return "Good afternoon";
  return "Good evening";
}

/** "Wednesday 16 December", in the member's zone. */
export function longDate(nowMs: number, zone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    day: "numeric",
    month: "long",
    timeZone: zone,
  })
    .format(new Date(nowMs))
    .replace(",", "");
}

/** "5 issues assigned to you, 1 agent lease running." */
export function summaryOf(assigned: number, leases: number): string {
  const parts = [
    `${assigned === 0 ? "No" : assigned} ${assigned === 1 ? "issue" : "issues"} assigned to you`,
  ];
  if (leases > 0) parts.push(`${leases} agent ${leases === 1 ? "lease" : "leases"} running`);
  return `${parts.join(", ")}.`;
}

/** The workspace Home: what is on my plate, what moved, who is working, then my teams. */
export function HomeScreen({ slug, workspaceId }: { slug: string; workspaceId: string }) {
  const home = useHome();
  const navigate = useNavigate();
  const details = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const openNewIssue = useOpenNewIssue(slug, workspaceId);
  const title = details.data?.name ?? slug;

  // The relative times ("6m") and the greeting move with this minute clock: the replica does not
  // re-read when only the time passes, so `home.nowMs` would stay frozen.
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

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

  return (
    <>
      <PageHeader title={title} />
      <div {...stylex.props(styles.page)}>
        <div {...stylex.props(styles.intro)}>
          <span {...stylex.props(styles.cap)}>
            {title}
            {home.state === "ready" ? ` · ${longDate(nowMs, home.zone)}` : ""}
          </span>
          <h1 {...stylex.props(styles.greeting)}>
            {home.state === "ready"
              ? `${greetingFor(nowMs, home.zone)}${firstName(home.memberName)}`
              : "Welcome back"}
          </h1>
          <p {...stylex.props(styles.summary)}>
            {home.state === "ready" ? summaryOf(home.assignedCount, home.leases.length) : " "}
          </p>
        </div>

        <div role="group" aria-label="Quick actions" {...stylex.props(styles.actions)}>
          <Button variant="outline" size="sm" onClick={openNewIssue}>
            <Plus size={13} aria-hidden />
            New issue
            <ActionKeys keys={["C"]} />
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              void navigate({
                to: "/w/$slug/docs",
                params: { slug },
                search: { doc: undefined, tab: "editor" },
              })
            }
          >
            <FileText size={13} aria-hidden />
            New doc
          </Button>
          <Button variant="outline" size="sm" onClick={openSearch}>
            <Search size={13} aria-hidden />
            Search
            <ActionKeys keys={[MOD_KEY, "K"]} />
          </Button>
        </div>

        <div {...stylex.props(styles.columns)}>
          <div {...stylex.props(styles.column)}>
            <AssignedBlock home={home} slug={slug} onOpen={openIssue} />
          </div>
          <div {...stylex.props(styles.column)}>
            <RecentBlock home={home} nowMs={nowMs} onOpen={openIssue} />
            <LeasesBlock home={home} nowMs={nowMs} slug={slug} onOpen={openIssue} />
            <DocsBlock home={home} slug={slug} onOpen={openDoc} />
            <TeamsBlock home={home} slug={slug} onOpen={openTeam} />
          </div>
        </div>
      </div>
    </>
  );
}

/** `", Cris"` for "Cris Sot", and nothing when the member has no name yet. */
function firstName(displayName: string): string {
  const first = displayName.trim().split(/\s+/)[0] ?? "";
  return first === "" ? "" : `, ${first}`;
}

function AssignedBlock({
  home,
  slug,
  onOpen,
}: {
  home: Home;
  slug: string;
  onOpen: (issue: HomeIssue) => void;
}) {
  if (home.state === "syncing") return <SkeletonBlock title="Assigned to me" rows={4} />;
  return (
    <HomeBlock
      title="Assigned to me"
      count={home.assignedCount}
      aside={
        <Link to="/w/$slug/today" params={{ slug }} {...stylex.props(styles.link)}>
          My day
        </Link>
      }
    >
      {home.assigned.length === 0 ? (
        <EmptyBlock icon={<CircleDot size={14} />}>
          Nothing assigned to you. Press <ActionKeys keys={["C"]} /> to file an issue.
        </EmptyBlock>
      ) : (
        <Panel>
          {home.assigned.map((group) => (
            <section key={group.id} aria-label={group.name}>
              <AssignedGroupHead
                name={group.name}
                category={group.category}
                count={group.items.length}
              />
              {group.items.map((issue) => (
                <AssignedRow key={issue.id} issue={issue} onOpen={() => onOpen(issue)} />
              ))}
            </section>
          ))}
        </Panel>
      )}
    </HomeBlock>
  );
}

function RecentBlock({
  home,
  nowMs,
  onOpen,
}: {
  home: Home;
  nowMs: number;
  onOpen: (issue: HomeIssue) => void;
}) {
  if (home.state === "syncing")
    return <SkeletonBlock title="Recently updated in my teams" rows={5} />;
  return (
    <HomeBlock title="Recently updated in my teams">
      {home.recent.length === 0 ? (
        <EmptyBlock icon={<CircleDot size={14} />}>
          Nothing has changed in your teams yet. Press <ActionKeys keys={["C"]} /> to file the first
          issue.
        </EmptyBlock>
      ) : (
        <Panel>
          {home.recent.map((issue) => (
            <RecentRow key={issue.id} issue={issue} nowMs={nowMs} onOpen={() => onOpen(issue)} />
          ))}
        </Panel>
      )}
    </HomeBlock>
  );
}

function LeasesBlock({
  home,
  nowMs,
  slug,
  onOpen,
}: {
  home: Home;
  nowMs: number;
  slug: string;
  onOpen: (issue: HomeIssue) => void;
}) {
  // Hidden while loading and when no agent holds an issue: an empty "Agent leases" box is noise.
  if (home.state === "syncing" || home.leases.length === 0) return null;
  return (
    <HomeBlock
      title="Agent leases"
      count={home.leases.length}
      aside={
        <Link to="/w/$slug/settings/agents" params={{ slug }} {...stylex.props(styles.link)}>
          Agents
        </Link>
      }
    >
      <Panel>
        {home.leases.map((issue) => (
          <LeaseRow key={issue.id} issue={issue} nowMs={nowMs} onOpen={() => onOpen(issue)} />
        ))}
      </Panel>
    </HomeBlock>
  );
}

function DocsBlock({
  home,
  slug,
  onOpen,
}: {
  home: Home;
  slug: string;
  onOpen: (doc: HomeDoc) => void;
}) {
  if (home.state === "syncing" || home.docs.length === 0) return null;
  return (
    <HomeBlock
      title="Recent docs"
      aside={
        <Link
          to="/w/$slug/docs"
          params={{ slug }}
          search={{ doc: undefined, tab: "editor" }}
          {...stylex.props(styles.link)}
        >
          Docs
        </Link>
      }
    >
      <Panel>
        {home.docs.map((doc) => (
          <DocRow key={doc.id} doc={doc} onOpen={() => onOpen(doc)} />
        ))}
      </Panel>
    </HomeBlock>
  );
}

function TeamsBlock({
  home,
  slug,
  onOpen,
}: {
  home: Home;
  slug: string;
  onOpen: (teamKey: string) => void;
}) {
  if (home.state === "syncing") return <SkeletonBlock title="Your teams" rows={2} />;
  return (
    <HomeBlock title="Your teams" count={home.teams.length}>
      {home.teams.length === 0 ? (
        <EmptyBlock icon={<CircleDot size={14} />}>
          You are not in a team yet.{" "}
          <Link to="/w/$slug/teams" params={{ slug }}>
            Browse all teams
          </Link>
        </EmptyBlock>
      ) : (
        <Panel>
          {home.teams.map((team) => (
            <TeamRow
              key={team.id}
              teamKey={team.key}
              name={team.name}
              open={team.open}
              onOpen={() => onOpen(team.key)}
            />
          ))}
        </Panel>
      )}
    </HomeBlock>
  );
}
