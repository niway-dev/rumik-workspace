import { useMemo } from "react";
import { useLocale, useTranslations } from "@rumik/i18n";
import { formatAgo, useHome, useMinuteNow, type HomeDoc, type HomeIssue } from "@rumik/sync-react";
import {
  HomeView,
  firstNameSuffix,
  greetingPeriod,
  longDateLabel,
  type HomeCopy,
  type HomeLinks,
} from "@rumik/web-ui";
import { isMac } from "@/features/tabs/native-window";

const GREETING_KEY = {
  morning: "greetingMorning",
  afternoon: "greetingAfternoon",
  evening: "greetingEvening",
} as const;

const MOD_KEY = () => (isMac() ? "⌘" : "Ctrl");

/** What the desktop does when Home asks to open something; the shell maps each to a tab. */
export type DesktopHomeActions = {
  newIssue(): void;
  newDoc(): void;
  search(): void;
  /** Opens a team's issues, with the issue's peek open when `issueId` is given. */
  openTeam(teamId: string, issueId?: string): void;
  /** Opens a doc in the Docs screen, scoped to its team when it has one. */
  openDoc(docId: string, teamId: string | null): void;
  openMyDay(): void;
  openDocs(): void;
  /** Agents is a web screen; the desktop opens it in the browser. */
  openAgents(): void;
};

/**
 * Home on the desktop: the replica's `useHome` read mapped into the shared `HomeView`. `useHome`
 * answers `syncing` until the `ws`, `user:` and every team scope have a cursor, so a block draws a
 * skeleton while the replica downloads and an empty state only once it is known to be empty.
 */
export function DesktopHomeScreen({
  workspaceName,
  actions,
}: {
  workspaceName: string;
  actions: DesktopHomeActions;
}) {
  const t = useTranslations("home");
  const locale = useLocale();
  const home = useHome();
  const nowMs = useMinuteNow();

  const copy = useMemo<HomeCopy>(
    () => ({
      welcomeBack: t("welcomeBack"),
      quickActions: t("quickActions"),
      newIssue: t("newIssue"),
      newDoc: t("newDoc"),
      search: t("search"),
      assignedTitle: t("assignedTitle"),
      recentTitle: t("recentTitle"),
      leasesTitle: t("leasesTitle"),
      docsTitle: t("docsTitle"),
      teamsTitle: t("teamsTitle"),
      myDay: t("myDay"),
      agents: t("agents"),
      docs: t("docs"),
      browseTeams: t("browseTeams"),
      // The key cap goes where `{key}` is: it is passed through untouched for the view to split on.
      assignedEmpty: t("assignedEmpty", { key: "{key}" }),
      recentEmpty: t("recentEmpty", { key: "{key}" }),
      teamsEmpty: t("teamsEmpty"),
      draftKey: t("draftKey"),
      untitledDoc: t("untitledDoc"),
      docOrigin: { workspace: t("docWorkspace"), draft: t("docDraft") },
      openCount: (count) => t("openCount", { count }),
      leasedBy: (agent) => t("leasedBy", { agent }),
      leaseLeft: (minutes) =>
        minutes < 60
          ? t("leaseMinutes", { count: minutes })
          : t("leaseHours", { count: Math.floor(minutes / 60) }),
      loading: (title) => t("loading", { title }),
    }),
    [t],
  );

  const ready = home.state === "ready" ? home : null;
  const teamIdOf = (teamKey: string | null) =>
    teamKey === null ? null : (ready?.teams.find((team) => team.key === teamKey)?.id ?? null);

  const intro = useMemo(() => {
    if (ready === null) return null;
    // The first word of the display name, or nothing: the message drops the comma without one.
    const name = firstNameSuffix(ready.memberName).replace(/^, /, "");
    const hasName = name === "" ? "no" : "yes";
    const period = greetingPeriod(nowMs, ready.zone);
    const greetingKey = GREETING_KEY[period];
    const parts = [t("summaryAssigned", { count: ready.assignedCount })];
    if (ready.leases.length > 0) parts.push(t("summaryLeases", { count: ready.leases.length }));
    return {
      dateLabel: longDateLabel(nowMs, ready.zone, locale === "en" ? "en-GB" : locale),
      greeting: t(greetingKey, { hasName, name }),
      summary: `${parts.join(", ")}.`,
    };
  }, [ready, nowMs, locale, t]);

  const openIssue = (issue: HomeIssue) => {
    const teamId = teamIdOf(issue.teamKey);
    if (teamId !== null) actions.openTeam(teamId, issue.id);
  };
  const openDoc = (doc: HomeDoc) =>
    actions.openDoc(doc.id, doc.origin === "team" ? teamIdOf(doc.teamKey) : null);

  const links: HomeLinks = {
    myDay: ({ children, ...look }) => (
      <button type="button" onClick={actions.openMyDay} {...look}>
        {children}
      </button>
    ),
    agents: ({ children, ...look }) => (
      <button type="button" onClick={actions.openAgents} {...look}>
        {children}
      </button>
    ),
    docs: ({ children, ...look }) => (
      <button type="button" onClick={actions.openDocs} {...look}>
        {children}
      </button>
    ),
  };

  return (
    <HomeView
      title={workspaceName}
      loading={ready === null}
      intro={intro}
      nowMs={nowMs}
      formatAgo={formatAgo}
      assigned={ready?.assigned ?? []}
      assignedCount={ready?.assignedCount ?? 0}
      recent={ready?.recent ?? []}
      leases={ready?.leases ?? []}
      docs={ready?.docs ?? []}
      teams={ready?.teams ?? []}
      copy={copy}
      keys={{ newIssue: ["C"], search: [MOD_KEY(), "K"] }}
      // The desktop never follows an agent-supplied URL in the webview: it shows the text.
      runUrlMode="text"
      links={links}
      onNewIssue={actions.newIssue}
      onNewDoc={actions.newDoc}
      onSearch={actions.search}
      onOpenIssue={openIssue}
      onOpenDoc={openDoc}
      onOpenTeam={(teamKey) => {
        const teamId = teamIdOf(teamKey);
        if (teamId !== null) actions.openTeam(teamId);
      }}
    />
  );
}
