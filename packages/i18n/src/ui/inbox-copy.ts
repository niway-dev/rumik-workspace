import { useMemo } from "react";
import { useTranslations } from "use-intl";
import type { InboxCopy } from "@rumik/web-ui";

/** The words of the Inbox. */
export function useInboxCopy(): InboxCopy {
  const t = useTranslations("inbox");
  return useMemo<InboxCopy>(
    () => ({
      title: t("title"),
      loading: t("loading"),
      markAllRead: t("markAllRead"),
      filters: {
        all: t("filters.all"),
        unread: t("filters.unread"),
        waiting: t("filters.waiting"),
        subscribed: t("filters.subscribed"),
      },
      empty: {
        all: t("empty.all"),
        unread: t("empty.unread"),
        waiting: t("empty.waiting"),
        subscribed: t("empty.subscribed"),
      },
      markRead: t("markRead"),
      markUnread: t("markUnread"),
      archive: t("archive"),
      unread: t("unread"),
      unknownActor: t("unknownActor"),
      open: (title) => t("open", { title }),
      kinds: {
        assigned: t("kinds.assigned"),
        mentioned: t("kinds.mentioned"),
        commented: t("kinds.commented"),
        status_changed: t("kinds.status_changed"),
        agent_lease: t("kinds.agent_lease"),
      },
    }),
    [t],
  );
}
