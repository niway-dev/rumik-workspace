import { useMemo } from "react";
import { useTranslations } from "use-intl";
import type { HomeCopy, HomeScreenCopy } from "@rumik/web-ui";

/** The words of Home, in the language of the surrounding provider. */
export function useHomeCopy(): HomeCopy & HomeScreenCopy {
  const t = useTranslations("home");
  const tInbox = useTranslations("inbox");
  return useMemo<HomeCopy & HomeScreenCopy>(
    () => ({
      welcomeBack: t("welcomeBack"),
      quickActions: t("quickActions"),
      search: t("search"),
      listTitle: {
        sprints: t("listSprints"),
        assigned: t("listAssigned"),
        created: t("listCreated"),
      },
      // The key cap goes where `{key}` is: it is passed through untouched for the view to split on.
      listEmpty: {
        sprints: t("emptySprints", { key: "{key}" }),
        assigned: t("emptyAssigned", { key: "{key}" }),
        created: t("emptyCreated", { key: "{key}" }),
      },
      privateTitle: t("privateTitle"),
      privateEmpty: t("privateEmpty"),
      waitingTitle: t("waitingTitle"),
      waitingEmpty: t("waitingEmpty"),
      subscribedTitle: t("subscribedTitle"),
      subscribedEmpty: t("subscribedEmpty"),
      inbox: t("inbox"),
      sprintTitle: t("sprintTitle"),
      myDay: t("myDay"),
      docs: t("docs"),
      notificationKinds: {
        assigned: tInbox("kinds.assigned"),
        mentioned: tInbox("kinds.mentioned"),
        commented: tInbox("kinds.commented"),
        status_changed: tInbox("kinds.status_changed"),
        agent_lease: tInbox("kinds.agent_lease"),
      },
      unknownActor: tInbox("unknownActor"),
      quickNoteTitle: t("quickNoteTitle"),
      quickNoteBody: t("quickNoteBody"),
      quickNoteAction: t("quickNoteAction"),
      unpublishedTitle: t("unpublishedTitle"),
      draftKey: t("draftKey"),
      untitledDoc: t("untitledDoc"),
      untitledNote: t("untitledNote"),
      docOrigin: { workspace: t("docWorkspace"), draft: t("docDraft") },
      sprintProgress: (done, total) => t("sprintProgress", { done, total }),
      sprintDaysLeft: (days) => t("sprintDaysLeft", { days }),
      loading: (title) => t("loading", { title }),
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
