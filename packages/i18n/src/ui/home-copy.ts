import { useMemo } from "react";
import { useTranslations } from "use-intl";
import type { HomeScreenCopy, InboxKind } from "@rumik/web-ui";

type HomeWords = HomeScreenCopy & {
  unknownActor: string;
  loading: (title: string) => string;
  notificationKinds: Record<InboxKind, string>;
};

/** The words of Home, in the language of the surrounding provider. */
export function useHomeCopy(): HomeWords {
  const t = useTranslations("home");
  const tInbox = useTranslations("inbox");
  return useMemo<HomeWords>(
    () => ({
      notificationKinds: {
        assigned: tInbox("kinds.assigned"),
        mentioned: tInbox("kinds.mentioned"),
        commented: tInbox("kinds.commented"),
        status_changed: tInbox("kinds.status_changed"),
        agent_lease: tInbox("kinds.agent_lease"),
      },
      unknownActor: tInbox("unknownActor"),
      loading: (title) => t("loading", { title }),
      draftKey: t("draftKey"),
      untitledDoc: t("untitledDoc"),
      untitledNote: t("untitledNote"),
      sprintProgress: (done, total) => t("sprintProgress", { done, total }),
      greeting: (period, name) => {
        const key =
          period === "morning"
            ? "greetingMorning"
            : period === "afternoon"
              ? "greetingAfternoon"
              : "greetingEvening";
        return t(key, { hasName: name === "" ? "no" : "yes", name });
      },
      newDoc: t("newDoc"),
      newIssue: t("newIssue"),
      myIssues: t("myIssues"),
      tabs: { today: t("tabToday"), assigned: t("tabAssigned"), created: t("tabCreated") },
      emptyToday: (key) => t("emptyTodayList", { key }),
      emptyAssigned: (key) => t("emptyAssignedList", { key }),
      emptyCreated: t("emptyCreatedList"),
      more: (count) => t("moreRows", { count }),
      showLess: t("showLess"),
      thisWeek: t("thisWeek"),
      unassignedTitle: t("unassignedTitle"),
      updatedTitle: t("updatedTitle"),
      devIssues: t("devIssues"),
      allIssues: t("allIssues"),
      take: t("take"),
      taking: t("taking"),
      takeIssue: (key) => t("takeIssue", { key }),
      hasIt: (name) => t("hasIt", { name }),
      startHere: t("startHere"),
      startHereEmpty: t("startHereEmpty"),
      sprintEnds: (ends) => t("sprintEnds", { ends }),
      sprintBar: (done, inProgress, rest) => t("sprintBar", { done, inProgress, rest }),
      otherSprints: (count) => t("otherSprints", { count }),
      otherSprintsTitle: (count) => t("otherSprintsTitle", { count }),
      calendar: t("calendar"),
      noSprint: t("noSprint"),
      planSprint: t("planSprint"),
      inbox: t("inbox"),
      inboxEmpty: t("inboxEmpty"),
      inboxUnread: t("inboxUnread"),
      inboxRead: t("inboxRead"),
      seeAll: t("seeAll"),
      open: t("open"),
      agentsTitle: t("agentsTitle"),
      privateTab: t("privateTab"),
      pinnedTab: t("pinnedTab"),
      notesAndDocs: t("notesAndDocs"),
      privateEmptyLine: t("privateEmptyLine"),
      pinnedEmpty: t("pinnedEmpty"),
      notes: t("notes"),
      docs: t("docs"),
      unpin: (title) => t("unpin", { title }),
      recentDocs: t("recentDocs"),
      quickNoteLabel: t("quickNoteLabel"),
      quickNotePlaceholder: t("quickNotePlaceholder"),
      quickNotePlaceholderBig: t("quickNotePlaceholderBig"),
      recordNote: t("recordNote"),
      peekLabel: t("peekLabel"),
    }),
    [t, tInbox],
  );
}
