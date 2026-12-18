import { render, screen } from "@testing-library/react";
import { getFunctionName } from "convex/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let live: Record<string, unknown> = {};
const asked = vi.hoisted(() => [] as { name: string; args: unknown }[]);
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => {
    const args = options.queryKey[2];
    asked.push({ name: getFunctionName(options.queryKey[1] as never), args });
    return {
      data: args === "skip" ? undefined : live[getFunctionName(options.queryKey[1] as never)],
    };
  },
}));

import { PullRequestsSection } from "../pull-requests-section";

const pr = (overrides: Record<string, unknown> = {}) => ({
  id: "p1",
  number: 7,
  title: "Fix the board",
  url: "https://github.com/acme/web/pull/7",
  repoFullName: "acme/web",
  state: "open",
  reviewState: "approved",
  trusted: true,
  isFork: false,
  ...overrides,
});

beforeEach(() => {
  asked.length = 0;
  live = {
    "github:listIssuePullRequests": [
      pr(),
      pr({ id: "p2", number: 8, trusted: false, isFork: true }),
    ],
  };
});
afterEach(() => vi.clearAllMocks());

describe("issue peek pull requests (AC16)", () => {
  it("lists the linked pull requests with their review state and the external fork badge", () => {
    render(<PullRequestsSection workspaceId="w1" issueId="i1" skip={false} />);
    expect(screen.getAllByRole("link", { name: "Fix the board" })).toHaveLength(2);
    expect(screen.getAllByText("Approved")).toHaveLength(2);
    expect(screen.getAllByText("External fork")).toHaveLength(1);
    expect(asked.at(-1)?.args).toEqual({ workspaceId: "w1", issueId: "i1" });
  });

  it("asks nothing for an issue the server does not know yet, and renders nothing", () => {
    const { container } = render(<PullRequestsSection workspaceId="w1" issueId="i1" skip />);
    expect(asked.at(-1)?.args).toBe("skip");
    expect(container).toBeEmptyDOMElement();
  });

  it("hides the section when the issue has no pull request", () => {
    live = { "github:listIssuePullRequests": [] };
    const { container } = render(
      <PullRequestsSection workspaceId="w1" issueId="i1" skip={false} />,
    );
    expect(container).toBeEmptyDOMElement();
  });
});
