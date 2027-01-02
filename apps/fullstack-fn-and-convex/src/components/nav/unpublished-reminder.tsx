import { useLocation } from "@tanstack/react-router";
import { useLayoutEffect } from "react";
import { useUnpublishedDocsSummary, useUnpublishedReviewGuard } from "@rumik/sync-react";
import { unpublishedReminder } from "@/components/nav/editor-views";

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
  activeDocId,
}: {
  slug: string;
  workspaceId: string;
  activeDocId: string | null;
}) {
  const location = useLocation();
  const { count } = useUnpublishedDocsSummary();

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

  return (
    <unpublishedReminder.View
      needed={count > 0}
      slug={slug}
      workspaceId={workspaceId}
      activeDocId={activeDocId}
    />
  );
}
