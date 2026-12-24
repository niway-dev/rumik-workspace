import { useEffect, useLayoutEffect, useMemo, useState } from "react";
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
  hiddenReminderStorageKey,
  hideUnpublishedReminderForToday,
  isUnpublishedReminderHidden,
  readHiddenUnpublishedReminder,
  shouldShowUnpublishedStrip,
  syncHiddenUnpublishedReminder,
  type HiddenUnpublishedReminder,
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
  const storage = typeof window === "undefined" ? null : window.localStorage;
  const [hiddenState, setHiddenState] = useState<HiddenUnpublishedReminder | null>(() =>
    readHiddenUnpublishedReminder(storage, workspaceId),
  );

  useUnpublishedReviewGuard({ workspaceId, locationKey, activeDocId });

  useEffect(() => {
    setHiddenState(readHiddenUnpublishedReminder(storage, workspaceId));
    if (typeof window === "undefined") return;
    const key = hiddenReminderStorageKey(workspaceId);
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === key) {
        setHiddenState(readHiddenUnpublishedReminder(window.localStorage, workspaceId));
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [storage, workspaceId]);

  const { summary, sectionProps } = useUnpublishedReminderSection({
    client,
    workspaceId,
    online,
    onOpenDoc,
  });

  const docIds = useMemo(() => summary.docs.map((entry) => entry.docId), [summary.docs]);
  useEffect(() => {
    if (!summary.loaded || hiddenState === null) return;
    const next = syncHiddenUnpublishedReminder(
      storage,
      workspaceId,
      hiddenState,
      docIds,
      new Date(nowMs),
    );
    if (next !== hiddenState) setHiddenState(next);
  }, [summary.loaded, docIds, hiddenState, nowMs, storage, workspaceId]);

  const hiddenForToday = isUnpublishedReminderHidden(hiddenState, docIds, new Date(nowMs));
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
      formatAgo={formatAgo}
      onHideForToday={() => {
        setHiddenState(
          hideUnpublishedReminderForToday(storage, workspaceId, docIds, new Date(nowMs)),
        );
      }}
    />
  );
}
