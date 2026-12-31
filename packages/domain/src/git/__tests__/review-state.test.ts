import { describe, expect, it } from "vitest";
import { deriveReviewState, type GitHubReviewInput } from "../review-state";

let id = 0;
const review = (
  reviewerId: string,
  state: string,
  submittedAt: string,
  reviewId = ++id,
): GitHubReviewInput => ({ id: reviewId, reviewerId, state, submittedAt });

describe("deriveReviewState", () => {
  it("is none with no reviews and no request", () => {
    expect(deriveReviewState([], false)).toBe("none");
  });

  it("is requested while a review is asked for", () => {
    expect(deriveReviewState([], true)).toBe("requested");
  });

  it("keeps requested after a comment-only review removed the request", () => {
    expect(deriveReviewState([review("1", "COMMENTED", "2026-01-01T00:00:00Z")], false)).toBe(
      "requested",
    );
  });

  it("approved, then changes requested by someone else, is changes_requested", () => {
    const reviews = [
      review("1", "APPROVED", "2026-01-01T00:00:00Z"),
      review("2", "CHANGES_REQUESTED", "2026-01-02T00:00:00Z"),
    ];
    expect(deriveReviewState(reviews, false)).toBe("changes_requested");
  });

  it("a reviewer's later approval replaces their earlier change request", () => {
    const reviews = [
      review("1", "CHANGES_REQUESTED", "2026-01-01T00:00:00Z"),
      review("1", "APPROVED", "2026-01-02T00:00:00Z"),
    ];
    expect(deriveReviewState(reviews, false)).toBe("approved");
  });

  it("a comment never replaces a verdict", () => {
    const reviews = [
      review("1", "APPROVED", "2026-01-01T00:00:00Z"),
      review("1", "COMMENTED", "2026-01-02T00:00:00Z"),
    ];
    expect(deriveReviewState(reviews, false)).toBe("approved");
  });

  it("a dismissed verdict is cleared", () => {
    const reviews = [
      review("1", "CHANGES_REQUESTED", "2026-01-01T00:00:00Z"),
      review("1", "DISMISSED", "2026-01-02T00:00:00Z"),
    ];
    expect(deriveReviewState(reviews, false)).toBe("none");
    expect(deriveReviewState(reviews, true)).toBe("requested");
  });

  it("does not depend on the order GitHub lists the reviews in", () => {
    const reviews = [
      review("1", "APPROVED", "2026-01-02T00:00:00Z"),
      review("1", "CHANGES_REQUESTED", "2026-01-01T00:00:00Z"),
    ];
    expect(deriveReviewState(reviews, false)).toBe("approved");
    expect(deriveReviewState([...reviews].reverse(), false)).toBe("approved");
  });

  it("breaks a timestamp tie by review id", () => {
    const at = "2026-01-01T00:00:00Z";
    const reviews = [review("1", "APPROVED", at, 20), review("1", "CHANGES_REQUESTED", at, 10)];
    expect(deriveReviewState(reviews, false)).toBe("approved");
  });

  it("ignores a pending review that was never submitted", () => {
    const pending: GitHubReviewInput = {
      id: 1,
      reviewerId: "1",
      state: "PENDING",
      submittedAt: null,
    };
    expect(deriveReviewState([pending], false)).toBe("none");
  });
});

describe("the author's own reviews", () => {
  const review = (id: number, reviewerId: string, state: string) => ({
    id,
    reviewerId,
    state,
    submittedAt: `2026-01-01T00:00:0${id}Z`,
  });

  it("ignores a comment the author left replying to a reviewer", () => {
    expect(deriveReviewState([review(1, "10", "COMMENTED")], false, "10")).toBe("none");
  });

  it("still counts a comment by someone else", () => {
    expect(deriveReviewState([review(1, "11", "COMMENTED")], false, "10")).toBe("requested");
  });
});

describe("reviews left by a bot", () => {
  const review = (id: number, state: string, isBot: boolean) => ({
    id,
    reviewerId: String(id),
    state,
    submittedAt: `2026-01-01T00:00:0${id}Z`,
    isBot,
  });

  it("ignores a comment, which every automatic reviewer leaves", () => {
    expect(deriveReviewState([review(1, "COMMENTED", true)], false)).toBe("none");
  });

  it("still counts a person's comment beside it", () => {
    const reviews = [review(1, "COMMENTED", true), review(2, "COMMENTED", false)];
    expect(deriveReviewState(reviews, false)).toBe("requested");
  });

  it("keeps a verdict, which is a decision", () => {
    expect(deriveReviewState([review(1, "APPROVED", true)], false)).toBe("approved");
    expect(deriveReviewState([review(1, "CHANGES_REQUESTED", true)], false)).toBe(
      "changes_requested",
    );
  });
});

describe("a reviewer who is asked to review again", () => {
  const pending = (...reviewerIds: string[]) => new Set(reviewerIds);

  it("clears an earlier change request", () => {
    const reviews = [review("1", "CHANGES_REQUESTED", "2026-01-01T00:00:00Z")];
    expect(deriveReviewState(reviews, false, null, pending("1"))).toBe("none");
    expect(deriveReviewState(reviews, true, null, pending("1"))).toBe("requested");
  });

  it("clears an earlier approval, leaving another reviewer's verdict", () => {
    const reviews = [
      review("1", "APPROVED", "2026-01-01T00:00:00Z"),
      review("2", "APPROVED", "2026-01-02T00:00:00Z"),
    ];
    expect(deriveReviewState(reviews, false, null, pending("1"))).toBe("approved");
    expect(deriveReviewState(reviews, true, null, pending("1", "2"))).toBe("requested");
    expect(deriveReviewState(reviews, false, null, pending("1", "2"))).toBe("none");
  });

  it("does not clear a verdict for someone else", () => {
    const reviews = [review("1", "CHANGES_REQUESTED", "2026-01-01T00:00:00Z")];
    expect(deriveReviewState(reviews, false, null, pending("2"))).toBe("changes_requested");
  });

  it("clears a bot's verdict, while a pending bot alone still does not read requested", () => {
    const reviews = [
      {
        id: 1,
        reviewerId: "9",
        state: "APPROVED",
        submittedAt: "2026-01-01T00:00:00Z",
        isBot: true,
      },
    ];
    expect(deriveReviewState(reviews, false, null, pending("9"))).toBe("none");
  });
});
