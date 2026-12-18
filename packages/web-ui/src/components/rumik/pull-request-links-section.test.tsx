import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  PullRequestLinksSection,
  isSafePullRequestUrl,
  type PullRequestLinkItem,
} from "./pull-request-links-section";

const link = (overrides: Partial<PullRequestLinkItem> = {}): PullRequestLinkItem => ({
  id: "pr-1",
  number: 42,
  title: "Add sign-in",
  url: "https://github.com/acme/web/pull/42",
  repoFullName: "acme/web",
  state: "open",
  reviewState: "none",
  trusted: true,
  ...overrides,
});

describe("isSafePullRequestUrl", () => {
  it("accepts a github.com https URL", () =>
    expect(isSafePullRequestUrl("https://github.com/acme/web/pull/1")).toBe(true));

  it.each([
    "javascript:alert(1)",
    "http://github.com/acme/web/pull/1",
    "https://evil.example/acme/web/pull/1",
    "https://github.com.evil.example/x",
    "https://user:pw@github.com/acme/web/pull/1",
    "/acme/web/pull/1",
    "",
  ])("refuses %s", (url) => expect(isSafePullRequestUrl(url)).toBe(false));

  it("refuses an absent URL", () => expect(isSafePullRequestUrl(undefined)).toBe(false));
});

describe("PullRequestLinksSection (AC16)", () => {
  it("renders nothing while the list loads", () => {
    const { container } = render(<PullRequestLinksSection links={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the number, the title as a link, the state and the repository", () => {
    render(<PullRequestLinksSection links={[link()]} />);
    const anchor = screen.getByRole("link", { name: "Add sign-in" });
    expect(anchor).toHaveAttribute("href", "https://github.com/acme/web/pull/42");
    expect(anchor).toHaveAttribute("rel", expect.stringContaining("noopener"));
    expect(screen.getByText("#42")).toBeInTheDocument();
    expect(screen.getByText("Open")).toBeInTheDocument();
    expect(screen.getByText("acme/web")).toBeInTheDocument();
    expect(screen.queryByText("External fork")).toBeNull();
  });

  it("shows the review pill only when a review state exists", () => {
    const { rerender } = render(<PullRequestLinksSection links={[link()]} />);
    expect(screen.queryByText("Approved")).toBeNull();
    rerender(<PullRequestLinksSection links={[link({ reviewState: "approved" })]} />);
    expect(screen.getByText("Approved")).toBeInTheDocument();
    rerender(<PullRequestLinksSection links={[link({ reviewState: "changes_requested" })]} />);
    expect(screen.getByText("Changes requested")).toBeInTheDocument();
  });

  it("flags an untrusted fork as an external fork", () => {
    render(<PullRequestLinksSection links={[link({ trusted: false })]} />);
    expect(screen.getByText("External fork")).toBeInTheDocument();
  });

  it("renders every state's label", () => {
    render(
      <PullRequestLinksSection
        links={[
          link({ id: "a", state: "draft" }),
          link({ id: "b", state: "merged" }),
          link({ id: "c", state: "closed" }),
        ]}
      />,
    );
    const list = screen.getByRole("list");
    for (const label of ["Draft", "Merged", "Closed"]) {
      expect(within(list).getByText(label)).toBeInTheDocument();
    }
  });

  it("never turns an unsafe URL into an anchor", () => {
    render(<PullRequestLinksSection links={[link({ url: "javascript:alert(1)" })]} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Add sign-in")).toBeInTheDocument();
  });

  it("says there are none, or hides the section when asked", () => {
    const { rerender, container } = render(<PullRequestLinksSection links={[]} />);
    expect(screen.getByText("No linked pull requests.")).toBeInTheDocument();
    rerender(<PullRequestLinksSection links={[]} hideWhenEmpty />);
    expect(container).toBeEmptyDOMElement();
  });

  it("shows the offline reason instead of an empty or missing list", () => {
    render(<PullRequestLinksSection links={undefined} offline />);
    expect(screen.getByText("Pull requests need a connection.")).toBeInTheDocument();
  });

  it("takes labels from the caller", () => {
    render(
      <PullRequestLinksSection
        links={[link({ state: "merged" })]}
        labels={{ title: "Pull requests (es)", state: { merged: "Fusionado" } }}
      />,
    );
    expect(screen.getByText("Fusionado")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Pull requests (es)" })).toBeInTheDocument();
  });
});
