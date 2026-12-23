import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { getFunctionName } from "convex/server";

const seen = vi.hoisted(() => ({ people: [] as unknown[] }));

vi.mock("@rumik/web-ui", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rumik/web-ui")>();
  const React = await import("react");
  return {
    ...actual,
    CommentsView: (props: { people?: unknown }) => {
      seen.people.push(props.people);
      return React.createElement("div", null, "comments");
    },
  };
});

const NOW = Date.UTC(2026, 11, 12, 12);
const comments = [
  { id: "c1", author: { kind: "member", id: "m1" }, createdAt: NOW, body: "First comment" },
  { id: "c2", author: { kind: "agent", id: "a1" }, createdAt: NOW, body: "Second comment" },
];

vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data:
      getFunctionName(options.queryKey[1] as never) === "comments:listComments"
        ? comments
        : undefined,
    error: null,
  }),
}));
vi.mock("convex/react", () => ({
  useMutation: () => vi.fn(),
}));
vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => true }));

import { CommentList } from "../comment-list";

const members = [{ memberId: "m1", displayName: "Ada", status: "active" }];

describe("CommentList people memoization", () => {
  it("keeps the people prop stable across a parent render so memoized comment bodies hold", () => {
    seen.people.length = 0;
    function Parent() {
      const [n, setN] = useState(0);
      return (
        <>
          <button type="button" onClick={() => setN(n + 1)}>
            bump {n}
          </button>
          <CommentList workspaceId="w1" issueId="i1" members={members} />
        </>
      );
    }
    render(<Parent />);
    expect(screen.getByText("comments")).toBeInTheDocument();
    expect(seen.people).toHaveLength(1);

    fireEvent.click(screen.getByRole("button", { name: /bump/ }));
    expect(seen.people).toHaveLength(2);
    expect(seen.people[1]).toBe(seen.people[0]);
  });
});
