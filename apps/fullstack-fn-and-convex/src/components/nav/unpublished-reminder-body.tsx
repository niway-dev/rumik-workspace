// docs/features/web-ui-and-tokens.md
import { useNavigate } from "@tanstack/react-router";
import { useConvex } from "convex/react";
import { useCallback, useMemo } from "react";
import { toast } from "sonner";
import {
  formatAgo,
  useIsMergeScreenOpen,
  useMinuteNow,
  useUnpublishedReminderSection,
} from "@rumik/sync-react";
import {
  UnpublishedStrip,
  shouldShowUnpublishedStrip,
  useHiddenUnpublishedReminder,
} from "@rumik/web-ui";
import { useOnline } from "@/lib/docs/use-online";

export function UnpublishedReminderBody({
  slug,
  workspaceId,
  activeDocId,
}: {
  slug: string;
  workspaceId: string;
  activeDocId: string | null;
}) {
  const convex = useConvex();
  const navigate = useNavigate();
  const inMergeScreen = useIsMergeScreenOpen();
  const online = useOnline();
  const nowMs = useMinuteNow();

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
  const { hiddenForToday, hideForToday } = useHiddenUnpublishedReminder({
    workspaceId,
    docIds,
    loaded: summary.loaded,
    nowMs,
  });
  const show = shouldShowUnpublishedStrip({
    items: summary.docs,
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
      onHideForToday={hideForToday}
    />
  );
}
