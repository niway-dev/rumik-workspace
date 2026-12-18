import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { PullRequestLinksSection, type PullRequestLinkItem } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

/**
 * The pull requests linked to an issue, loaded when the peek opens (like the comments, they are not
 * in the replica). A private draft or an unsynced issue has no server row, so nothing is asked.
 * Hidden when there are none: most issues never have one.
 */
export function PullRequestsSection({
  workspaceId,
  issueId,
  skip,
}: {
  workspaceId: string;
  issueId: string;
  skip: boolean;
}) {
  const links = useQuery(
    convexQuery(api.github.listIssuePullRequests, skip ? "skip" : { workspaceId, issueId }),
  );
  return (
    <PullRequestLinksSection
      links={links.data as PullRequestLinkItem[] | undefined}
      hideWhenEmpty
    />
  );
}
