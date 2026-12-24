import { useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import {
  formatAgo,
  useIsMergeScreenOpen,
  useMinuteNow,
  useUnpublishedDocActions,
  useUnpublishedDocsSummary,
} from "@rumik/sync-react";
import {
  UnpublishedStrip,
  clearHiddenUnpublishedReminder,
  hiddenReminderStorageKey,
  hideUnpublishedReminderForToday,
  isUnpublishedReminderHidden,
  readHiddenUnpublishedReminder,
  shouldShowUnpublishedStrip,
  type HiddenUnpublishedReminder,
} from "@rumik/web-ui";
import {
  copyDocBodyMarkdown,
  toUnpublishedReminderItems,
  useDocMergeDeps,
} from "@/lib/docs/use-doc-merge-deps";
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
  inOnboarding,
  activeDocId,
}: {
  slug: string;
  workspaceId: string;
  onHome: boolean;
  inOnboarding: boolean;
  activeDocId: string | null;
}) {
  const navigate = useNavigate();
  const summary = useUnpublishedDocsSummary();
  const inMergeScreen = useIsMergeScreenOpen();
  const online = useOnline();
  const nowMs = useMinuteNow();
  const { deps, discardChangeset } = useDocMergeDeps(workspaceId);
  const storage = typeof window === "undefined" ? null : window.localStorage;
  const [hiddenState, setHiddenState] = useState<HiddenUnpublishedReminder | null>(() =>
    readHiddenUnpublishedReminder(storage, workspaceId),
  );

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

  const docIds = useMemo(() => summary.docs.map((entry) => entry.docId), [summary.docs]);
  useEffect(() => {
    if (docIds.length === 0 && hiddenState !== null) {
      clearHiddenUnpublishedReminder(storage, workspaceId);
      setHiddenState(null);
    }
  }, [docIds.length, hiddenState, storage, workspaceId]);

  const openDoc = useCallback(
    (docId: string) => {
      void navigate({
        to: "/w/$slug/docs",
        params: { slug },
        search: { doc: docId, tab: "editor" },
      });
    },
    [navigate, slug],
  );

  const actions = useUnpublishedDocActions({
    online,
    deps,
    discardChangeset,
    onOpenDoc: openDoc,
    onPublished: () => {
      toast.success("Your draft was published");
    },
    onCopyContent: copyDocBodyMarkdown,
  });

  const hiddenForToday = isUnpublishedReminderHidden(hiddenState, docIds, new Date(nowMs));
  const show = shouldShowUnpublishedStrip({
    items: summary.docs,
    onHome,
    inMergeScreen,
    inOnboarding,
    activeDocId,
    hiddenForToday,
  });

  const items = useMemo(() => toUnpublishedReminderItems(summary.docs), [summary.docs]);
  if (!show) return null;

  const byId = new Map(summary.docs.map((entry) => [entry.docId, entry]));

  return (
    <UnpublishedStrip
      items={items}
      activeDocId={activeDocId}
      online={online}
      nowMs={nowMs}
      formatAgo={formatAgo}
      busyDocId={actions.busyDocId}
      confirmingDocId={actions.pendingDiscardDocId}
      errorFor={actions.errorFor}
      onOpen={openDoc}
      onReview={(docId) => {
        const entry = byId.get(docId);
        if (entry !== undefined) actions.review(entry);
      }}
      onPublish={(docId) => {
        const entry = byId.get(docId);
        if (entry !== undefined) void actions.publish(entry);
      }}
      onDiscard={(docId) => {
        const entry = byId.get(docId);
        if (entry !== undefined) void actions.discard(entry);
      }}
      onConfirmDiscard={() => void actions.confirmDiscard()}
      onCancelDiscard={actions.cancelDiscard}
      onCopyText={(docId) => {
        const entry = byId.get(docId);
        if (entry !== undefined) void actions.copyText(entry);
      }}
      onHideForToday={() => {
        setHiddenState(
          hideUnpublishedReminderForToday(storage, workspaceId, docIds, new Date(nowMs)),
        );
      }}
    />
  );
}
