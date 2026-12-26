import { useLayoutEffect, useMemo } from "react";
import {
  formatAgo,
  useIsMergeScreenOpen,
  useIsSyncOffline,
  useMinuteNow,
  useUnpublishedDocsSummary,
  useUnpublishedReminderSection,
  useUnpublishedReviewGuard,
} from "@rumik/sync-react";
import {
  UnpublishedStrip,
  shouldShowUnpublishedStrip,
  useHiddenUnpublishedReminder,
  useLocalizedAgo,
} from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";

/**
 * Leaf that subscribes to the unpublished document count and hands the shell only the integer,
 * so typing or metadata ticks never re-render the shell or the active tab.
 */
export function UnpublishedDocsCountSource({ onChange }: { onChange: (count: number) => void }) {
  const { count } = useUnpublishedDocsSummary();
  useLayoutEffect(() => onChange(count), [count, onChange]);
  return null;
}

export function DesktopUnpublishedStrip({
  workspaceId,
  locationKey,
  onHome,
  activeDocId,
  onOpenDoc,
}: {
  workspaceId: string;
  /** Changes on every navigation, so a review handed to a doc that never opened is dropped. */
  locationKey: string;
  onHome: boolean;
  activeDocId: string | null;
  onOpenDoc(docId: string): void;
}) {
  const client = useConvexClient();
  const inMergeScreen = useIsMergeScreenOpen();
  const online = !useIsSyncOffline();
  const nowMs = useMinuteNow();
  const ago = useLocalizedAgo(formatAgo);

  useUnpublishedReviewGuard({ workspaceId, locationKey, activeDocId });

  const { summary, sectionProps } = useUnpublishedReminderSection({
    client,
    workspaceId,
    online,
    onOpenDoc,
  });

  const docIds = useMemo(() => summary.docs.map((entry) => entry.docId), [summary.docs]);
  const { hiddenForToday, hideForToday } = useHiddenUnpublishedReminder({
    workspaceId,
    docIds,
    loaded: summary.loaded,
    nowMs,
  });
  const show = shouldShowUnpublishedStrip({
    items: summary.docs,
    onHome,
    inMergeScreen,
    activeDocId,
    hiddenForToday,
  });

  return (
    <UnpublishedStrip
      {...sectionProps}
      activeDocId={activeDocId}
      hidden={!show}
      nowMs={nowMs}
      formatAgo={ago}
      onHideForToday={hideForToday}
    />
  );
}
