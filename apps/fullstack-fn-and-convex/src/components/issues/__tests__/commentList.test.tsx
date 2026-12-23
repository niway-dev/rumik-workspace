import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { addComment, editComment, deleteComment, toastError, online } = vi.hoisted(() => ({
  addComment: vi.fn(),
  editComment: vi.fn(),
  deleteComment: vi.fn(),
  toastError: vi.fn(),
  online: { reachable: true },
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
vi.mock("convex/react", () => ({
  useMutation: (ref: never) =>
    ({
      "comments:addComment": addComment,
      "comments:editComment": editComment,
      "comments:deleteComment": deleteComment,
    })[getFunctionName(ref) as string],
}));
vi.mock("sonner", () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock("@/hooks/use-online", () => ({ useCanReachServer: () => online.reachable }));

import { CommentList } from "../comment-list";

const members = [{ memberId: "m1", displayName: "Ada", status: "active" }];
const NOW = Date.UTC(2026, 11, 12, 12);

beforeEach(() => {
  online.reachable = true;
  for (const mutation of [addComment, editComment, deleteComment]) {
    mutation.mockReset();
    mutation.mockResolvedValue(undefined);
  }
  toastError.mockReset();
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

const renderList = (readOnly = false, memberId: string | null = null) =>
  render(
    <CommentList
      workspaceId="w1"
      issueId="i1"
      members={members}
      readOnly={readOnly}
      memberId={memberId}
    />,
  );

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

  it("offers Edit and Delete only on the signed-in member's comments", () => {
    renderList(false, "m1");

    expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Delete" })).toHaveLength(1);
  });

  it("offers neither before the member is known or to a read-only viewer", () => {
    const { unmount } = renderList(false, null);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    unmount();
    renderList(true, "m1");
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("saves an edit through editComment", async () => {
    renderList(false, "m1");
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.type(screen.getByLabelText("Edit comment"), " (fixed)");
    await user.keyboard("{Control>}{Enter}{/Control}");

    await waitFor(() => expect(editComment).toHaveBeenCalledTimes(1));
    expect(editComment).toHaveBeenCalledWith({
      workspaceId: "w1",
      operationId: expect.any(String),
      commentId: "c1",
      body: "First comment (fixed)",
    });
  });

  it("deletes through deleteComment after the inline confirm, and toasts a failure", async () => {
    deleteComment.mockRejectedValueOnce(new Error("nope"));
    renderList(false, "m1");
    const user = userEvent.setup();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await user.click(screen.getByRole("button", { name: "Delete" }));

    await waitFor(() => expect(deleteComment).toHaveBeenCalledTimes(1));
    expect(deleteComment).toHaveBeenCalledWith({
      workspaceId: "w1",
      operationId: expect.any(String),
      commentId: "c1",
    });
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Delete this comment?")).toBeInTheDocument();
  });

  it("disables live comment controls offline while keeping the typed draft", async () => {
    online.reachable = false;
    renderList(false, "m1");
    const user = userEvent.setup();

    expect(screen.getByText("You're offline. Comments need a connection.")).toBeInTheDocument();
    const box = screen.getByLabelText("Add a comment");
    expect(box).toBeEnabled();
    await user.type(box, "Written offline");
    const send = screen.getByRole("button", { name: "Comment" });
    expect(send).toBeDisabled();
    expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    await user.click(send);
    expect(box).toHaveValue("Written offline");
    expect(addComment).not.toHaveBeenCalled();
    expect(editComment).not.toHaveBeenCalled();
    expect(deleteComment).not.toHaveBeenCalled();
  });
});
