export type ReviewState = "none" | "requested" | "changes_requested" | "approved";

export type GitHubReviewInput = {
  id: number;
  /** The reviewer's numeric GitHub id as a string; a ghost account has none. */
  reviewerId: string | null;
  state: string;
  /** ISO timestamp; a `PENDING` review has none and is ignored. */
  submittedAt: string | null;
  isBot?: boolean;
};

/**
 * The review badge of a pull request, from its submitted reviews and who is still asked to review.
 * Reviews are replayed oldest first (ties by id) and each reviewer keeps their latest verdict:
 * `APPROVED` and `CHANGES_REQUESTED` replace it, `DISMISSED` clears it, `COMMENTED` changes no
 * verdict. A reviewer who is pending again (`pendingReviewerIds`) has their earlier verdict
 * cleared, because GitHub keeps the old review after a re-request. Any open `changes_requested`
 * wins over `approved`. With no verdict, a pending review request or any comment-only review
 * reads `requested`, so a `COMMENTED` review (which GitHub removes from `requested_reviewers`)
 * does not flip the badge back to `none`. The author's own reviews (replying to inline comments
 * creates one) are not reviews of their work and are ignored, and so is a bot's comment-only
 * review (see docs/features/github-integration.md).
 */
export function deriveReviewState(
  reviews: readonly GitHubReviewInput[],
  hasPendingRequests: boolean,
  authorId: string | null = null,
  pendingReviewerIds: ReadonlySet<string> = new Set(),
): ReviewState {
  const ordered = reviews
    .filter(
      (review) =>
        review.submittedAt !== null &&
        review.state !== "PENDING" &&
        (authorId === null || review.reviewerId !== authorId),
    )
    .sort(
      (a, b) =>
        Date.parse(a.submittedAt as string) - Date.parse(b.submittedAt as string) || a.id - b.id,
    );
  const latest = new Map<string, "approved" | "changes_requested" | null>();
  let hasCommentReview = false;
  for (const review of ordered) {
    const reviewer = review.reviewerId ?? `ghost:${review.id}`;
    switch (review.state) {
      case "APPROVED":
        latest.set(reviewer, "approved");
        break;
      case "CHANGES_REQUESTED":
        latest.set(reviewer, "changes_requested");
        break;
      case "DISMISSED":
        latest.set(reviewer, null);
        break;
      case "COMMENTED":
        if (!review.isBot) hasCommentReview = true;
        break;
    }
  }
  for (const reviewerId of pendingReviewerIds) latest.delete(reviewerId);
  const verdicts = [...latest.values()];
  if (verdicts.includes("changes_requested")) return "changes_requested";
  if (verdicts.includes("approved")) return "approved";
  return hasPendingRequests || hasCommentReview ? "requested" : "none";
}
