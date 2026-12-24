import { useLocation, useNavigate } from "@tanstack/react-router";
import { useConvex } from "convex/react";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  formatAgo,
  useIsMergeScreenOpen,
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
import { useOnline } from "@/lib/docs/use-online";

/**
 * Leaf that subscribes to the unpublished document count and hands the shell only the integer,
 * so typing or metadata ticks never re-render the shell or the open screen.
 */
export function UnpublishedDocsCountSource({ onChange }: { onChange: (count: number) => void }) {
  const { count } = useUnpublishedDocsSummary();
  useLayoutEffect(() => onChange(count), [count, onChange]);
  return null;
}

export function WebUnpublishedStrip({
  slug,
  workspaceId,
  onHome,
  activeDocId,
}: {
  slug: string;
  workspaceId: string;
  onHome: boolean;
  activeDocId: string | null;
}) {
  const convex = useConvex();
  const navigate = useNavigate();
  const location = useLocation();
  const inMergeScreen = useIsMergeScreenOpen();
  const online = useOnline();
  const nowMs = useMinuteNow();
  const storage = typeof window === "undefined" ? null : window.localStorage;
  const [hiddenState, setHiddenState] = useState<HiddenUnpublishedReminder | null>(() =>
    readHiddenUnpublishedReminder(storage, workspaceId),
  );

  const locSearch = (location.search ?? {}) as { doc?: unknown; tab?: unknown };
  const locationDocId =
    locSearch.tab !== "table" && typeof locSearch.doc === "string" && locSearch.doc !== ""
      ? locSearch.doc
      : null;
  useUnpublishedReviewGuard({
    workspaceId,
    locationKey: `${location.pathname}|${location.searchStr ?? ""}`,
    activeDocId: locationDocId,
  });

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

  const openDoc = useCallback(
    (docId: string) =>
      navigate({
        to: "/w/$slug/docs",
        params: { slug },
        search: { doc: docId, tab: "editor" },
      }),
    [navigate, slug],
  );

  const { summary, sectionProps } = useUnpublishedReminderSection({
    client: convex,
    workspaceId,
    online,
    onOpenDoc: openDoc,
    onPublished: () => {
      toast.success("Your draft was published");
    },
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
