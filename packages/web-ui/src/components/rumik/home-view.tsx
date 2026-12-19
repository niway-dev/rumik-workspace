import * as stylex from "@stylexjs/stylex";
import { CircleDot, FileText, Plus, Search } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../ui/button";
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
  type FormatAgo,
  type HomeBlockCopy,
  type HomeViewDoc,
  type HomeViewGroup,
  type HomeViewIssue,
  type HomeViewTeam,
} from "./home-blocks";
import { PageHeader } from "./page-header";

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
  // Resets what a `<button>` adds, so the same style reads as a link on an `<a>` or a `<button>`.
  link: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    font: "inherit",
    padding: 0,
    textDecoration: "none",
  },
});

/** The quick actions' shortcut caps, such as `["C"]` or `["⌘", "K"]`. */
export type HomeActionKeys = { newIssue: string[]; search: string[] };

/**
 * A link beside a block title or inside an empty state. The app draws it, because only the app
 * knows how to navigate (the web's router link, a desktop tab); it receives the class and style
 * that make it read like the other Home links and must spread them on its element.
 */
export type HomeLinkSlot = (look: {
  className: string | undefined;
  style: CSSProperties | undefined;
  children: ReactNode;
}) => ReactNode;

/** The links the Home page offers. A missing one is left out, so each app lists only what it has. */
export type HomeLinks = {
  myDay?: HomeLinkSlot;
  agents?: HomeLinkSlot;
  docs?: HomeLinkSlot;
  browseTeams?: HomeLinkSlot;
};

/** Every word the page draws; the app passes its translation of each. */
export type HomeCopy = HomeBlockCopy & {
  welcomeBack: string;
  quickActions: string;
  newIssue: string;
  newDoc: string;
  search: string;
  assignedTitle: string;
  recentTitle: string;
  leasesTitle: string;
  docsTitle: string;
  teamsTitle: string;
  /** The link labels. */
  myDay: string;
  agents: string;
  docs: string;
  browseTeams: string;
  /** Empty states. `{key}` marks where the New issue key cap goes. */
  assignedEmpty: string;
  recentEmpty: string;
  teamsEmpty: string;
};

/** The greeting block, once there is data to say it with. */
export type HomeIntro = { dateLabel: string; greeting: string; summary: string };

export type HomeViewProps<
  I extends HomeViewIssue = HomeViewIssue,
  D extends HomeViewDoc = HomeViewDoc,
> = {
  /** The workspace name: the page title and the caption above the greeting. */
  title: string;
  /**
   * True until the replica has every scope Home reads. A block then shows a skeleton, never an
   * empty state: before that point an empty block cannot be told from one not downloaded yet.
   */
  loading: boolean;
  /** The greeting, date and one-line summary; absent while loading, which shows "welcome back". */
  intro: HomeIntro | null;
  nowMs: number;
  formatAgo: FormatAgo;
  assigned: HomeViewGroup<I>[];
  assignedCount: number;
  recent: I[];
  leases: I[];
  docs: D[];
  teams: HomeViewTeam[];
  copy: HomeCopy;
  keys: HomeActionKeys;
  /** How an agent run's URL shows in a lease chip. */
  runUrlMode: "link" | "text";
  links?: HomeLinks;
  onNewIssue: () => void;
  onNewDoc: () => void;
  onSearch: () => void;
  onOpenIssue: (issue: I) => void;
  onOpenDoc: (doc: D) => void;
  onOpenTeam: (teamKey: string) => void;
  /** Shown between the quick actions and the blocks: the Getting started card, when there is one. */
  banner?: ReactNode;
};

/** A copy string with one `{key}` marker, split around it for the key cap. */
function withKey(text: string, keys: string[]): ReactNode {
  const [before = "", after = ""] = text.split("{key}");
  return (
    <>
      {before}
      <ActionKeys keys={keys} />
      {after}
    </>
  );
}

/**
 * The workspace Home: what is on my plate, what moved, who is working, then my teams. Pure
 * presentation: the web maps Convex data into it and the desktop maps its replica, so the page
 * cannot drift between the two.
 */
export function HomeView<I extends HomeViewIssue, D extends HomeViewDoc>(
  props: HomeViewProps<I, D>,
) {
  const { copy, links, loading } = props;
  const link = (slot: HomeLinkSlot | undefined, label: string): ReactNode => {
    if (slot === undefined) return null;
    const look = stylex.props(styles.link);
    return slot({ className: look.className, style: look.style, children: label });
  };

  return (
    <>
      <PageHeader title={props.title} />
      <div {...stylex.props(styles.page)}>
        <div {...stylex.props(styles.intro)}>
          <span {...stylex.props(styles.cap)}>
            {props.title}
            {props.intro === null ? "" : ` · ${props.intro.dateLabel}`}
          </span>
          <h1 {...stylex.props(styles.greeting)}>
            {props.intro === null ? copy.welcomeBack : props.intro.greeting}
          </h1>
          <p {...stylex.props(styles.summary)}>
            {props.intro === null ? " " : props.intro.summary}
          </p>
        </div>

        <div role="group" aria-label={copy.quickActions} {...stylex.props(styles.actions)}>
          <Button variant="outline" size="sm" onClick={props.onNewIssue}>
            <Plus size={13} aria-hidden />
            {copy.newIssue}
            <ActionKeys keys={props.keys.newIssue} />
          </Button>
          <Button variant="outline" size="sm" onClick={props.onNewDoc}>
            <FileText size={13} aria-hidden />
            {copy.newDoc}
          </Button>
          <Button variant="outline" size="sm" onClick={props.onSearch}>
            <Search size={13} aria-hidden />
            {copy.search}
            <ActionKeys keys={props.keys.search} />
          </Button>
        </div>

        {props.banner ?? null}

        <div {...stylex.props(styles.columns)}>
          <div {...stylex.props(styles.column)}>
            {loading ? (
              <SkeletonBlock
                title={copy.assignedTitle}
                rows={4}
                label={copy.loading(copy.assignedTitle)}
              />
            ) : (
              <HomeBlock
                title={copy.assignedTitle}
                count={props.assignedCount}
                aside={link(links?.myDay, copy.myDay)}
              >
                {props.assigned.length === 0 ? (
                  <EmptyBlock icon={<CircleDot size={14} />}>
                    {withKey(copy.assignedEmpty, props.keys.newIssue)}
                  </EmptyBlock>
                ) : (
                  <Panel>
                    {props.assigned.map((group) => (
                      <section key={group.id} aria-label={group.name}>
                        <AssignedGroupHead
                          name={group.name}
                          category={group.category}
                          count={group.items.length}
                        />
                        {group.items.map((issue) => (
                          <AssignedRow
                            key={issue.id}
                            issue={issue}
                            runUrlMode={props.runUrlMode}
                            onOpen={() => props.onOpenIssue(issue)}
                          />
                        ))}
                      </section>
                    ))}
                  </Panel>
                )}
              </HomeBlock>
            )}
          </div>
          <div {...stylex.props(styles.column)}>
            {loading ? (
              <SkeletonBlock
                title={copy.recentTitle}
                rows={5}
                label={copy.loading(copy.recentTitle)}
              />
            ) : (
              <HomeBlock title={copy.recentTitle}>
                {props.recent.length === 0 ? (
                  <EmptyBlock icon={<CircleDot size={14} />}>
                    {withKey(copy.recentEmpty, props.keys.newIssue)}
                  </EmptyBlock>
                ) : (
                  <Panel>
                    {props.recent.map((issue) => (
                      <RecentRow
                        key={issue.id}
                        issue={issue}
                        nowMs={props.nowMs}
                        formatAgo={props.formatAgo}
                        draftKey={copy.draftKey}
                        onOpen={() => props.onOpenIssue(issue)}
                      />
                    ))}
                  </Panel>
                )}
              </HomeBlock>
            )}

            {/* Hidden while loading and when empty: an empty "Agent leases" box is noise. */}
            {loading || props.leases.length === 0 ? null : (
              <HomeBlock
                title={copy.leasesTitle}
                count={props.leases.length}
                aside={link(links?.agents, copy.agents)}
              >
                <Panel>
                  {props.leases.map((issue) => (
                    <LeaseRow
                      key={issue.id}
                      issue={issue}
                      nowMs={props.nowMs}
                      copy={copy}
                      onOpen={() => props.onOpenIssue(issue)}
                    />
                  ))}
                </Panel>
              </HomeBlock>
            )}

            {loading || props.docs.length === 0 ? null : (
              <HomeBlock title={copy.docsTitle} aside={link(links?.docs, copy.docs)}>
                <Panel>
                  {props.docs.map((doc) => (
                    <DocRow
                      key={doc.id}
                      doc={doc}
                      copy={copy}
                      onOpen={() => props.onOpenDoc(doc)}
                    />
                  ))}
                </Panel>
              </HomeBlock>
            )}

            {loading ? (
              <SkeletonBlock
                title={copy.teamsTitle}
                rows={2}
                label={copy.loading(copy.teamsTitle)}
              />
            ) : (
              <HomeBlock title={copy.teamsTitle} count={props.teams.length}>
                {props.teams.length === 0 ? (
                  <EmptyBlock icon={<CircleDot size={14} />}>
                    {copy.teamsEmpty} {link(links?.browseTeams, copy.browseTeams)}
                  </EmptyBlock>
                ) : (
                  <Panel>
                    {props.teams.map((team) => (
                      <TeamRow
                        key={team.id}
                        teamKey={team.key}
                        name={team.name}
                        openLabel={copy.openCount(team.open)}
                        onOpen={() => props.onOpenTeam(team.key)}
                      />
                    ))}
                  </Panel>
                )}
              </HomeBlock>
            )}
          </div>
        </div>
      </div>
    </>
  );
}
