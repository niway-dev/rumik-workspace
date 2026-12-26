import { InboxView, type InboxViewItem, useLocalizedAgo } from "@rumik/web-ui";
import { formatAgo, useInbox, useMinuteNow, useNotificationActions } from "@rumik/sync-react";
import { useInboxCopy } from "@rumik/i18n/ui";

/** The workspace Inbox on the desktop: the replica's notifications mapped into InboxView. */
export function DesktopInboxScreen({
  onOpenIssue,
}: {
  onOpenIssue: (item: InboxViewItem) => void;
}) {
  const inbox = useInbox();
  const actions = useNotificationActions();
  const nowMs = useMinuteNow();
  const ago = useLocalizedAgo(formatAgo);

  const copy = useInboxCopy();

  return (
    <InboxView
      loading={!inbox.ready}
      items={inbox.items}
      unreadCount={inbox.unreadCount}
      nowMs={nowMs}
      formatAgo={ago}
      copy={copy}
      onOpenIssue={onOpenIssue}
      onMarkRead={(item) => void actions.markRead(item.id)}
      onMarkUnread={(item) => void actions.markUnread(item.id)}
      onMarkAllRead={() => void actions.markAllRead()}
      onArchive={(item) => void actions.archiveNotification(item.id)}
    />
  );
}
