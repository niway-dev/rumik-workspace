import { useMemo } from "react";
import { useTranslations } from "use-intl";
import type { HomeCopy } from "@rumik/web-ui";

/** The words of Home, in the language of the surrounding provider. */
export function useHomeCopy(): HomeCopy {
  const t = useTranslations("home");
  const tInbox = useTranslations("inbox");
  return useMemo<HomeCopy>(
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
    }),
    [t, tInbox],
  );
}
