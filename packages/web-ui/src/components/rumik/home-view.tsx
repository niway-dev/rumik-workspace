import * as stylex from "@stylexjs/stylex";
import { CircleDot, Search } from "lucide-react";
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
  NoteRow,
  NotificationRow,
  Panel,
  QuickNoteCard,
  SkeletonBlock,
  SprintCard,
  type FormatAgo,
  type HomeBlockCopy,
  type HomeViewDoc,
  type HomeViewGroup,
  type HomeViewIssue,
  type HomeViewNote,
  type HomeViewNotification,
  type HomeViewSprint,
} from "./home-blocks";
import { PageHeader } from "./page-header";
import { UnpublishedDocRows, type UnpublishedDocRowsProps } from "./unpublished-strip";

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
  cards: { display: "flex", flexDirection: "column", gap: "8px" },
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

/** The shortcut caps the screen shows, such as `["C"]` (create issue) or `["⌘", "K"]`. */
export type HomeActionKeys = { createIssue: string[]; search: string[] };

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
  docs?: HomeLinkSlot;
  inbox?: HomeLinkSlot;
};

/** What Home's list shows: the panel's filters, plus the default list of running sprints. */
export type HomeListFilter = "sprints" | "assigned" | "created";

/** Every word the page draws; the app passes its translation of each. */
export type HomeCopy = HomeBlockCopy & {
  welcomeBack: string;
  quickActions: string;
  search: string;
  /** The title of the list for each filter. */
  listTitle: Record<HomeListFilter, string>;
  /** The empty state of the list for each filter. `{key}` marks where the create-issue key cap goes. */
  listEmpty: Record<HomeListFilter, string>;
  privateTitle: string;
  /** Empty private block. */
  privateEmpty: string;
  waitingTitle: string;
  waitingEmpty: string;
  subscribedTitle: string;
  subscribedEmpty: string;
  inbox: string;
  sprintTitle: string;
  myDay: string;
  docs: string;
  quickNoteTitle: string;
  quickNoteBody: string;
  quickNoteAction: string;
  unpublishedTitle?: string;
};

export type HomeUnpublishedSectionProps = Omit<
  UnpublishedDocRowsProps,
  "nowMs" | "formatAgo" | "firstHasNoBorder"
>;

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
  /** Which list the panel selected. */
  filter: HomeListFilter;
  /** The issues of that list, grouped by status. */
  issues: HomeViewGroup<I>[];
  issueCount: number;
  /** The viewer's private drafts. */
  drafts: D[];
  /** The viewer's private notes; absent when the app has no notes surface. */
  notes?: HomeViewNote[];
  /** Unread Inbox notifications waiting on the viewer. */
  waitingOnYou?: readonly HomeViewNotification[];
  /** Unread Inbox notifications of issues the viewer follows. */
  subscribed?: readonly HomeViewNotification[];
  /** One card per team with a running sprint. */
  sprints: HomeViewSprint[];
  copy: HomeCopy;
  keys: HomeActionKeys;
  /** How an agent run's URL shows in a lease chip. */
  runUrlMode: "link" | "text";
  links?: HomeLinks;
  onSearch: () => void;
  onOpenIssue: (issue: I) => void;
  onOpenDoc: (doc: D) => void;
  onOpenSprint: (teamKey: string) => void;
  /** Opens a note; with `notes` it makes the private block list them. */
  onOpenNote?: (note: HomeViewNote) => void;
  /** Opens the issue named by an Inbox notification on Home. */
  onOpenNotification?: (item: HomeViewNotification) => void;
  /** The quick-note card; absent when the app has no notes surface. */
  onNewNote?: () => void;
  /** Shown between the quick actions and the blocks: the Getting started card, when there is one. */
  banner?: ReactNode;
  /** Unpublished document changes; hidden completely when absent or empty. */
  unpublished?: HomeUnpublishedSectionProps;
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
 * The workspace Home: what is mine right now. My open issues (in the running sprints, or the list
 * the panel's filter picked), then my private drafts and notes, the sprint cards and, on the
 * desktop, a quick note. Pure presentation: the web maps Convex data into it and the desktop maps
 * its replica, so the page cannot drift between the two.
 */
export function HomeView<I extends HomeViewIssue, D extends HomeViewDoc>(
  props: HomeViewProps<I, D>,
) {
  const { copy, links, loading, notes } = props;
  const link = (slot: HomeLinkSlot | undefined, label: string): ReactNode => {
    if (slot === undefined) return null;
    const look = stylex.props(styles.link);
    return slot({ className: look.className, style: look.style, children: label });
  };
  const privateCount = props.drafts.length + (notes?.length ?? 0);
  const waitingOnYou = props.waitingOnYou ?? [];
  const subscribed = props.subscribed ?? [];
  const openNotification = props.onOpenNotification ?? (() => undefined);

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
          <Button variant="outline" size="sm" onClick={props.onSearch}>
            <Search size={13} aria-hidden />
            {copy.search}
            <ActionKeys keys={props.keys.search} />
          </Button>
        </div>

        {props.banner ?? null}

        <div {...stylex.props(styles.columns)}>
          <div {...stylex.props(styles.column)}>
            {!loading && props.unpublished !== undefined && props.unpublished.items.length > 0 ? (
              <HomeBlock
                title={copy.unpublishedTitle ?? "Don't forget to publish"}
                count={props.unpublished.items.length}
              >
                <Panel amber>
                  <UnpublishedDocRows
                    {...props.unpublished}
                    nowMs={props.nowMs}
                    formatAgo={props.formatAgo}
                    firstHasNoBorder
                  />
                </Panel>
              </HomeBlock>
            ) : null}
            {loading ? (
              <SkeletonBlock
                title={copy.listTitle[props.filter]}
                rows={4}
                label={copy.loading(copy.listTitle[props.filter])}
              />
            ) : (
              <HomeBlock
                title={copy.listTitle[props.filter]}
                count={props.issueCount}
                aside={link(links?.myDay, copy.myDay)}
              >
                {props.issues.length === 0 ? (
                  <EmptyBlock icon={<CircleDot size={14} />}>
                    {withKey(copy.listEmpty[props.filter], props.keys.createIssue)}
                  </EmptyBlock>
                ) : (
                  <Panel>
                    {props.issues.map((group) => (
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
                title={copy.privateTitle}
                rows={3}
                label={copy.loading(copy.privateTitle)}
              />
            ) : (
              <HomeBlock
                title={copy.privateTitle}
                count={privateCount}
                aside={link(links?.docs, copy.docs)}
              >
                {privateCount === 0 ? (
                  <EmptyBlock icon={<CircleDot size={14} />}>{copy.privateEmpty}</EmptyBlock>
                ) : (
                  <Panel>
                    {props.drafts.map((doc) => (
                      <DocRow
                        key={doc.id}
                        doc={doc}
                        copy={copy}
                        onOpen={() => props.onOpenDoc(doc)}
                      />
                    ))}
                    {(notes ?? []).map((note) => (
                      <NoteRow
                        key={note.id}
                        note={note}
                        nowMs={props.nowMs}
                        formatAgo={props.formatAgo}
                        untitled={copy.untitledNote}
                        onOpen={() => props.onOpenNote?.(note)}
                      />
                    ))}
                  </Panel>
                )}
              </HomeBlock>
            )}

            {loading ? (
              <SkeletonBlock
                title={copy.waitingTitle}
                rows={2}
                label={copy.loading(copy.waitingTitle)}
              />
            ) : (
              <HomeBlock
                title={copy.waitingTitle}
                count={waitingOnYou.length}
                aside={link(links?.inbox, copy.inbox)}
              >
                {waitingOnYou.length === 0 ? (
                  <EmptyBlock icon={<CircleDot size={14} />}>{copy.waitingEmpty}</EmptyBlock>
                ) : (
                  <Panel>
                    {waitingOnYou.map((item) => (
                      <NotificationRow
                        key={item.id}
                        item={item}
                        nowMs={props.nowMs}
                        formatAgo={props.formatAgo}
                        copy={copy}
                        onOpen={() => openNotification(item)}
                      />
                    ))}
                  </Panel>
                )}
              </HomeBlock>
            )}

            {loading ? (
              <SkeletonBlock
                title={copy.subscribedTitle}
                rows={2}
                label={copy.loading(copy.subscribedTitle)}
              />
            ) : (
              <HomeBlock
                title={copy.subscribedTitle}
                count={subscribed.length}
                aside={link(links?.inbox, copy.inbox)}
              >
                {subscribed.length === 0 ? (
                  <EmptyBlock icon={<CircleDot size={14} />}>{copy.subscribedEmpty}</EmptyBlock>
                ) : (
                  <Panel>
                    {subscribed.map((item) => (
                      <NotificationRow
                        key={item.id}
                        item={item}
                        nowMs={props.nowMs}
                        formatAgo={props.formatAgo}
                        copy={copy}
                        onOpen={() => openNotification(item)}
                      />
                    ))}
                  </Panel>
                )}
              </HomeBlock>
            )}

            {/* Hidden while loading and when no team has a running sprint: an empty card is noise. */}
            {loading || props.sprints.length === 0 ? null : (
              <HomeBlock title={copy.sprintTitle}>
                <div {...stylex.props(styles.cards)}>
                  {props.sprints.map((sprint) => (
                    <SprintCard
                      key={sprint.id}
                      sprint={sprint}
                      copy={copy}
                      onOpen={() => props.onOpenSprint(sprint.teamKey)}
                    />
                  ))}
                </div>
              </HomeBlock>
            )}

            {props.onNewNote === undefined ? null : (
              <QuickNoteCard
                title={copy.quickNoteTitle}
                body={copy.quickNoteBody}
                action={copy.quickNoteAction}
                onCreate={props.onNewNote}
              />
            )}
          </div>
        </div>
      </div>
    </>
  );
}
