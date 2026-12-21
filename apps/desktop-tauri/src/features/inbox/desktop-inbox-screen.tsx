import { useMemo } from "react";
import { useTranslations } from "@rumik/i18n";
import { InboxView, type InboxCopy, type InboxViewItem } from "@rumik/web-ui";
import { formatAgo, useInbox, useMinuteNow, useNotificationActions } from "@rumik/sync-react";

/** The workspace Inbox on the desktop: the replica's notifications mapped into InboxView. */
export function DesktopInboxScreen({
  onOpenIssue,
}: {
  onOpenIssue: (item: InboxViewItem) => void;
}) {
  const t = useTranslations("inbox");
  const inbox = useInbox();
  const actions = useNotificationActions();
  const nowMs = useMinuteNow();

  const copy = useMemo<InboxCopy>(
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

  return (
    <InboxView
      loading={!inbox.ready}
      items={inbox.items}
      unreadCount={inbox.unreadCount}
      nowMs={nowMs}
      formatAgo={formatAgo}
      copy={copy}
      onOpenIssue={onOpenIssue}
      onMarkRead={(item) => void actions.markRead(item.id)}
      onMarkUnread={(item) => void actions.markUnread(item.id)}
      onMarkAllRead={() => void actions.markAllRead()}
      onArchive={(item) => void actions.archiveNotification(item.id)}
    />
  );
}
