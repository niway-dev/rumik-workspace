import * as stylex from "@stylexjs/stylex";
import { useMemo } from "react";
import {
  HomeScreenView,
  type HomeScreenCopy,
  type HomeScreenInboxItem,
  type HomeScreenIssue,
  type HomeScreenLinks,
  type HomeScreenStartItem,
  type HomeScreenTab,
} from "@rumik/web-ui";
import { I18nProvider, messages, type Locale } from "../../../packages/i18n/src/index";
import { TranslatedUiCopy, useHomeCopy } from "../../../packages/i18n/src/ui";

const NOW = Date.parse("2026-12-31T18:00:00Z");
const styles = stylex.create({
  root: { height: "100%", width: "100%" },
});

const noop = () => {};

const params = new URLSearchParams(window.location.search);
const queryState = params.get("state") ?? "normal";
const lang: Locale = params.get("lang") === "es" ? "es" : "en";

type Seed = {
  id: number;
  title: string;
  priority: number;
  status: "prog" | "rev" | "todo";
  project: string;
  due?: string;
};
const seed = (
  id: number,
  title: string,
  priority: number,
  status: Seed["status"],
  project: string,
  due = "",
): Seed => ({ id, title, priority, status, project, due });

const A: Seed[] = [
  seed(11, "Tiered sync: HOT, WARM and COLD subscriptions", 4, "prog", "Core Sync", "Today"),
  seed(14, "Convex OT sync with 1s step batching", 3, "prog", "Core Sync", "Today"),
  seed(30, "Conflict policy when baseRev < headRev", 3, "rev", "Core Sync", "Mon 4"),
  seed(35, "Delta pull cursor survives an app restart", 2, "prog", "Core Sync", "Mon 4"),
  seed(28, "SQLite snapshot format for cold start", 2, "todo", "Desktop Shell", "Wed 6"),
  seed(33, "Trim silence before export", 1, "todo", "Kaipu"),
  seed(31, "Export presets for vertical video", 1, "todo", "Kaipu"),
];
const B: Seed[] = [
  seed(9, "Version-hinted wait", 2, "todo", "Core Sync", "Wed 6"),
  seed(41, "Keep scroll position when a tab comes back", 2, "todo", "Desktop Shell", "Wed 6"),
  seed(42, "Window remembers its size per workspace", 1, "todo", "Desktop Shell"),
  seed(44, "Paste an image into a comment", 2, "todo", "Docs"),
  seed(45, "Move an issue between teams", 2, "todo", "Issues"),
  seed(47, "Undo for bulk status changes", 3, "todo", "Issues"),
  seed(48, "Copy an issue as Markdown", 1, "todo", "Issues"),
  seed(50, "Sort views by last change", 1, "todo", "Issues"),
];
const O: Seed[] = [
  seed(16, "Changeset diff for issue fields", 3, "todo", "Core Sync"),
  seed(19, "Unsubscribe grace window", 2, "todo", "Core Sync"),
  seed(36, "Tray menu: show sync errors", 2, "todo", "Desktop Shell"),
  seed(37, "Empty folders in the Docs explorer", 2, "todo", "Docs"),
  seed(38, "Shortcut list in Settings", 1, "todo", "Desktop Shell"),
  seed(39, "Keep draft comments offline", 1, "todo", "Issues"),
];
const R: Seed[] = [
  seed(27, "Auto-zoom: lower the default sensitivity", 1, "rev", "Kaipu"),
  seed(12, "Presence cursors in the spec editor", 2, "prog", "Docs"),
  seed(18, "Share popover: docGrants", 3, "rev", "Docs"),
  seed(22, "Landing page copy, second pass", 2, "prog", "Website"),
  seed(24, "Icon set for the rail", 1, "todo", "Design"),
  seed(25, "Invite links expire after 7 days", 2, "todo", "Accounts"),
  seed(20, "Board columns keep their width", 1, "todo", "Issues"),
  seed(21, "Search finds text inside tables", 2, "todo", "Docs"),
];
const UPDATED_BY: Record<number, string> = {
  27: "Mika Kato",
  12: "Ana Lima",
  18: "Lucía Urdaneta",
  22: "Mika Kato",
  24: "Ana Lima",
  25: "Lucía Urdaneta",
  20: "Mika Kato",
  21: "Ana Lima",
};

const issuer = (item: Seed): HomeScreenIssue => ({
  id: `RMK-${item.id}`,
  key: `RMK-${item.id}`,
  title: item.title,
  priority: (item.priority === 4
    ? 1
    : item.priority === 3
      ? 2
      : item.priority === 2
        ? 3
        : item.priority === 1
          ? 4
          : 0) as HomeScreenIssue["priority"],
  statusCategory:
    item.status === "prog" ? "started" : item.status === "rev" ? "review" : "unstarted",
  statusName: item.status === "prog" ? "In progress" : item.status === "rev" ? "In review" : "Todo",
  projectName: item.project,
  dueLabel: item.due ?? null,
  dueToday: item.due === "Today",
  updatedByName: UPDATED_BY[item.id] ?? null,
  updatedAt: NOW - 6 * 60_000,
  take: { state: "ready" },
});

const ago = (minutes: number) => NOW - minutes * 60_000;
const formatAgo = (updatedAt: number, nowMs: number) => {
  const minutes = Math.max(0, Math.floor((nowMs - updatedAt) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
};

const linkSlot =
  (label: string): HomeScreenLinks["issues"] =>
  ({ className, style, children }) => (
    <a
      href={`#${label}`}
      className={className}
      style={style}
      onClick={(event) => event.preventDefault()}
    >
      {children}
    </a>
  );

function HarnessHome({ copy, state }: { copy: HomeScreenCopy; state: string }) {
  const data = useMemo(() => {
    const busy = state === "busy";
    const empty = state === "empty";
    const fresh = state === "new";
    const some = !empty && !fresh;
    const lists: Record<HomeScreenTab, HomeScreenIssue[]> = fresh
      ? { today: [], assigned: [], created: [] }
      : empty
        ? { today: [], assigned: [], created: [] }
        : busy
          ? {
              today: A.slice(0, 5).concat(B.slice(0, 7)).map(issuer),
              assigned: A.concat(B).map(issuer),
              created: A.slice(1, 6).concat(R.slice(0, 4)).map(issuer),
            }
          : {
              today: A.slice(0, 5).map(issuer),
              assigned: A.map(issuer),
              created: A.slice(1, 6).concat(R.slice(0, 4)).map(issuer),
            };
    const unassigned = empty || fresh ? [] : O.map(issuer);
    const updated = empty || fresh ? [] : R.slice(0, 8).map(issuer);
    const inboxItems: HomeScreenInboxItem[] =
      empty || fresh
        ? []
        : [
            ["LU", "Lucía mentioned you", "DOC-11 Tiered sync", "2h", true],
            ["LU", "Review requested", "RMK-18 Share popover: docGrants", "5h", true],
            ["AI", "Claude finished and needs your review", "RMK-35 Delta pull cursor", "6h", true],
            ["AL", "Ana commented", "RMK-12 Presence cursors in the spec editor", "8h", false],
            ["MK", "Mika moved it to In Review", "RMK-27 Auto-zoom", "1d", false],
            ["AL", "Ana closed it", "RMK-8 Tab bar on Windows", "1d", false],
            ["LU", "Lucía edited the doc", "DOC-7 Release checklist", "2d", false],
            ["MK", "Mika commented", "RMK-22 Landing page copy", "2d", false],
          ].map(([actor, title, subtitle, age, unread], index) => ({
            id: `in-${index}`,
            actorLabel: String(actor),
            agent: actor === "AI",
            title: String(title),
            subtitle: String(subtitle),
            ageLabel: String(age),
            unread: Boolean(unread),
          }));
    const agentItems: HomeScreenInboxItem[] =
      busy || state === "normal"
        ? [
            {
              id: "ag-1",
              actorLabel: "AI",
              agent: true,
              title: "Claude is working",
              subtitle: "RMK-14 Convex OT sync",
              ageLabel: "4m",
            },
            {
              id: "ag-2",
              actorLabel: "AI",
              agent: true,
              title: "Codex is working",
              subtitle: "RMK-33 Trim silence before export",
              ageLabel: "11m",
            },
          ]
        : [];
    const notes = (
      some
        ? [
            ["Ask design for the tray icon", 7],
            ["Sprint 12 sync, Ana and Lucía", 180],
            ["RFC: ADE Conflict Resolver", 540],
            ["Names for the mobile app", 1440],
            ["Questions for the BYOC call", 2880],
            ["Pricing thoughts", 4320],
          ]
        : fresh
          ? []
          : [
              ["Ask Ana about the tray icon", 7],
              ["Ideas for the tray menu", 540],
            ]
    ).map(([title, minutes], index) => ({
      id: `note-${index}`,
      kind: "note" as const,
      title: String(title),
      updatedAt: ago(Number(minutes)),
    }));
    const pinned = some
      ? [
          { id: "pin-1", title: "Bugs this sprint", kind: "view" as const },
          { id: "pin-2", title: "Tiered sync", kind: "view" as const },
          { id: "pin-3", title: "Release checklist", kind: "view" as const },
        ]
      : [];
    const docs = fresh
      ? []
      : [
          ["Tiered sync", 120],
          ["Release checklist", 2880],
          ["How we write issues", 5760],
          ["BYOC setup guide", 8640],
        ].map(([title, minutes], index) => ({
          id: `doc-${index}`,
          title: String(title),
          updatedAt: ago(Number(minutes)),
        }));
    const startHere: HomeScreenStartItem[] | undefined = fresh
      ? [
          {
            id: "issue",
            title: "Create the first issue",
            description: "Something to do, with or without a date",
            keyHint: "C",
            icon: "◉",
          },
          {
            id: "doc",
            title: "Write a doc",
            description: "A plan, a spec or meeting notes",
            icon: "▤",
          },
          {
            id: "sprint",
            title: "Plan a sprint",
            description: "Two weeks is a good start",
            icon: "▦",
          },
          {
            id: "invite",
            title: "Invite someone",
            description: "Send a link to your team",
            icon: "＋",
          },
        ]
      : undefined;
    return {
      lists,
      unassigned: { items: unassigned, total: unassigned.length },
      updated: { items: updated, total: updated.length },
      inboxItems,
      agentItems,
      privateItems: notes,
      pinnedItems: pinned,
      docs,
      startHere,
      sprint:
        empty || fresh
          ? null
          : {
              id: "sp12",
              label: "Sprint 12",
              done: 9,
              inProgress: 3,
              total: 14,
              endsLabel: "Wed 6",
              otherRunning: busy ? 2 : 0,
            },
    };
  }, [state]);

  const links: HomeScreenLinks = {
    issues: linkSlot("issues"),
    calendar: linkSlot("calendar"),
    inbox: linkSlot("inbox"),
    notes: linkSlot("notes"),
    docs: linkSlot("docs"),
    thisWeek: linkSlot("this-week"),
    planSprint: linkSlot("sprints"),
  };

  return (
    <div {...stylex.props(styles.root)}>
      <HomeScreenView
        copy={copy}
        memberName="Cris Sot"
        nowMs={NOW}
        zone="UTC"
        formatAgo={formatAgo}
        keys={{ createIssue: ["C"] }}
        sync={{
          status: { state: "idle", pending: 0, rejected: 0 },
          items: [],
          reasonOf: () => "",
          onCopy: () => Promise.resolve(),
          onDismiss: noop,
        }}
        links={links}
        startHere={data.startHere}
        lists={data.lists}
        unassigned={data.unassigned}
        updated={data.updated}
        sprint={data.sprint}
        inboxItems={data.inboxItems}
        agentItems={data.agentItems}
        privateItems={data.privateItems}
        pinnedItems={data.pinnedItems}
        docs={data.docs}
        onNewDoc={noop}
        onNewIssue={noop}
        onOpenIssue={noop}
        onOpenInboxItem={noop}
        onOpenPrivateItem={noop}
        onOpenPinned={noop}
        onUnpinPinned={noop}
        onOpenDoc={noop}
        onQuickNote={noop}
      />
    </div>
  );
}

function CopyHome({ state }: { state: string }) {
  const copy = useHomeCopy();
  return <HarnessHome copy={copy} state={state} />;
}

export function NewHome({ state = queryState }: { state?: string } = {}) {
  return (
    <I18nProvider initialLocale={lang} messagesByLocale={messages}>
      <TranslatedUiCopy>
        <CopyHome state={state} />
      </TranslatedUiCopy>
    </I18nProvider>
  );
}
