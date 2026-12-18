import { useTranslations } from "@rumik/i18n";
import { useSyncStatus } from "@rumik/sync-react";
import { PullRequestLinksSection, type PullRequestLinkItem } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useLiveQuery } from "@/features/docs/use-live-query";

/**
 * The pull requests linked to one synced issue in the peek. Like comments they are not in the
 * replica, so this is a live query: offline there is nothing to show but the reason, and an older
 * server without `github:listIssuePullRequests` leaves the section hidden instead of breaking the peek.
 */
export function PullRequestsSection({
  workspaceId,
  issueId,
}: {
  workspaceId: string | null;
  issueId: string;
}) {
  const t = useTranslations("github.pullRequests");
  const online = useSyncStatus().state !== "offline";
  const links = useLiveQuery(
    api.github.listIssuePullRequests,
    workspaceId === null || !online ? "skip" : { workspaceId, issueId },
  );
  return (
    <PullRequestLinksSection
      links={links as PullRequestLinkItem[] | undefined}
      offline={!online}
      // Offline the heading and the reason stay, so a missing list is never read as "none".
      hideWhenEmpty
      labels={{
        title: t("title"),
        empty: t("empty"),
        offline: t("offline"),
        external: t("external"),
        state: {
          draft: t("state.draft"),
          open: t("state.open"),
          merged: t("state.merged"),
          closed: t("state.closed"),
        },
        review: {
          requested: t("review.requested"),
          changes_requested: t("review.changes_requested"),
          approved: t("review.approved"),
        },
      }}
    />
  );
}
