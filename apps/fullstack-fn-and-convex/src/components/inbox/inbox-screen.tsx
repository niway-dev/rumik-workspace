import { useNavigate } from "@tanstack/react-router";
import { InboxView, type InboxViewItem } from "@rumik/web-ui";
import { formatAgo, useInbox, useMinuteNow, useNotificationActions } from "@rumik/sync-react";

/** The workspace Inbox on the web: the replica's notifications mapped into the shared InboxView. */
export function InboxScreen({ slug }: { slug: string }) {
  const inbox = useInbox();
  const actions = useNotificationActions();
  const nowMs = useMinuteNow();
  const navigate = useNavigate();

  const openIssue = (item: InboxViewItem) => {
    const teamKey = item.teamKey ?? null;
    if (teamKey === null) {
      void navigate({ to: "/w/$slug/inbox", params: { slug } });
      return;
    }
    void navigate({
      to: "/w/$slug/team/$teamKey/issues",
      params: { slug, teamKey },
      search: { layout: "board", peek: item.issueKey ?? item.issueId },
    });
  };

  return (
    <InboxView
      loading={!inbox.ready}
      items={inbox.items}
      unreadCount={inbox.unreadCount}
      nowMs={nowMs}
      formatAgo={formatAgo}
      onOpenIssue={openIssue}
      onMarkRead={(item) => void actions.markRead(item.id)}
      onMarkUnread={(item) => void actions.markUnread(item.id)}
      onMarkAllRead={() => void actions.markAllRead()}
      onArchive={(item) => void actions.archiveNotification(item.id)}
    />
  );
}
