import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { addComment, toastError } = vi.hoisted(() => ({
  addComment: vi.fn(),
  toastError: vi.fn(),
}));

let comments: unknown[] | undefined = [];
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: { queryKey: unknown[] }) => ({
    data:
      getFunctionName(options.queryKey[1] as never) === "comments:listComments"
        ? comments
        : undefined,
    error: null,
  }),
}));
vi.mock("convex/react", () => ({ useMutation: () => addComment }));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));

import { CommentList } from "../comment-list";

const members = [{ memberId: "m1", displayName: "Ada", status: "active" }];
const NOW = Date.UTC(2026, 11, 12, 12);

beforeEach(() => {
  addComment.mockReset();
  toastError.mockReset();
  addComment.mockResolvedValue(undefined);
  comments = [
    {
      id: "c1",
      author: { kind: "member", id: "m1" },
      createdAt: NOW,
      body: "First comment",
    },
    {
      id: "c2",
      author: { kind: "agent", id: "a1" },
      createdAt: NOW,
      editedAt: NOW,
      body: "Edited by the agent",
    },
    {
      id: "c3",
      author: { kind: "member", id: "gone" },
      createdAt: NOW,
      deletedAt: NOW,
      body: "secret",
    },
  ];
});

const renderList = (readOnly = false) =>
  render(<CommentList workspaceId="w1" issueId="i1" members={members} readOnly={readOnly} />);

describe("CommentList", () => {
  it("shows each comment with its author, an edited mark and a deleted placeholder", () => {
    renderList();

    expect(screen.getByText("Ada")).toBeInTheDocument();
    expect(screen.getByText("First comment")).toBeInTheDocument();
    expect(screen.getByText("Agent")).toBeInTheDocument();
    expect(screen.getByText(/· edited/)).toBeInTheDocument();
    expect(screen.getByText("Former member")).toBeInTheDocument();
    expect(screen.getByText("This comment was deleted.")).toBeInTheDocument();
    expect(screen.queryByText("secret")).toBeNull();
  });

  it("sends the trimmed text to addComment and clears the box", async () => {
    renderList();
    const user = userEvent.setup();
    const box = screen.getByLabelText("Add a comment");

    await user.type(box, "  Looks good  ");
    await user.click(screen.getByRole("button", { name: "Comment" }));

    await waitFor(() => expect(addComment).toHaveBeenCalledTimes(1));
    expect(addComment).toHaveBeenCalledWith({
      workspaceId: "w1",
      operationId: expect.any(String),
      rootKind: "issue",
      rootId: "i1",
      body: "Looks good",
    });
    await waitFor(() => expect(box).toHaveValue(""));
  });

  it("keeps the text, toasts the error and replays the same operation on a retry", async () => {
    addComment.mockRejectedValueOnce(new Error("offline"));
    renderList();
    const user = userEvent.setup();
    const box = screen.getByLabelText("Add a comment");

    await user.type(box, "Retry me");
    await user.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(box).toHaveValue("Retry me");

    await user.click(screen.getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(addComment).toHaveBeenCalledTimes(2));
    const [first, second] = addComment.mock.calls.map((call) => call[0] as { operationId: string });
    expect(second!.operationId).toBe(first!.operationId);
  });

  it("has no composer for a read-only viewer", () => {
    renderList(true);

    expect(screen.queryByLabelText("Add a comment")).toBeNull();
    expect(screen.getByText("First comment")).toBeInTheDocument();
  });
});
