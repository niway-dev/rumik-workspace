import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { CommentsView, type CommentsViewProps, type CommentViewItem } from "./comments-view";

const comment = (over: Partial<CommentViewItem> = {}): CommentViewItem => ({
  id: "c1",
  authorName: "Ada",
  createdLabel: "2m ago",
  edited: false,
  deleted: false,
  body: "Looks good",
  ...over,
});

function setup(props: Partial<CommentsViewProps> = {}, send?: () => Promise<void>) {
  let n = 0;
  const onSend = vi.fn<CommentsViewProps["onSend"]>(send ?? (async () => {}));
  render(
    <CommentsView comments={[comment()]} onSend={onSend} newId={() => `op-${++n}`} {...props} />,
  );
  return { onSend };
}

describe("CommentsView", () => {
  it("renders the list with author, time and body", () => {
    setup({
      comments: [comment(), comment({ id: "c2", authorName: "Bo", edited: true, body: "Hi" })],
    });
    expect(screen.getByText("Ada")).toBeInTheDocument();
    expect(screen.getByText("Looks good")).toBeInTheDocument();
    expect(screen.getByText(/2m ago · edited/)).toBeInTheDocument();
  });

  it("uses the edited label override", () => {
    setup({ comments: [comment({ edited: true })], labels: { edited: "editado" } });
    expect(screen.getByText(/· editado/)).toBeInTheDocument();
  });

  it("shows the placeholder for a deleted comment, without its body or edited suffix", () => {
    setup({ comments: [comment({ deleted: true, edited: true, body: "secret" })] });
    expect(screen.getByText("This comment was deleted.")).toBeInTheDocument();
    expect(screen.queryByText("secret")).not.toBeInTheDocument();
    expect(screen.queryByText(/edited/)).not.toBeInTheDocument();
  });

  it("trims the text and keeps one operationId across a failed retry, then a new one", async () => {
    const user = userEvent.setup();
    const { onSend } = setup();
    onSend.mockRejectedValueOnce(new Error("offline"));
    const box = screen.getByLabelText("Add a comment");
    await user.type(box, "  hello  ");
    await user.click(screen.getByRole("button", { name: "Comment" }));
    expect(onSend).toHaveBeenLastCalledWith("hello", "op-1");
    expect(box).toHaveValue("  hello  ");

    await user.click(screen.getByRole("button", { name: "Comment" }));
    expect(onSend).toHaveBeenLastCalledWith("hello", "op-1");
    expect(box).toHaveValue("");

    await user.type(box, "next");
    await user.click(screen.getByRole("button", { name: "Comment" }));
    expect(onSend).toHaveBeenLastCalledWith("next", "op-2");
  });

  it("keeps text typed while a send is in flight", async () => {
    const user = userEvent.setup();
    let finish: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const { onSend } = setup({}, () => pending);
    const box = screen.getByLabelText("Add a comment");
    await user.type(box, "first");
    await user.click(screen.getByRole("button", { name: "Comment" }));
    await user.type(box, " and more");
    finish();
    await waitFor(() => expect(onSend).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(box).toHaveValue("first and more"));
  });

  it("sends on Ctrl+Enter", async () => {
    const user = userEvent.setup();
    const { onSend } = setup();
    await user.type(screen.getByLabelText("Add a comment"), "quick");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSend).toHaveBeenCalledWith("quick", "op-1");
  });

  it("blurs the box on Escape", async () => {
    const user = userEvent.setup();
    setup();
    const box = screen.getByLabelText("Add a comment");
    await user.click(box);
    expect(box).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(box).not.toHaveFocus();
  });

  it("disables the composer and shows the reason", async () => {
    const user = userEvent.setup();
    const { onSend } = setup({ disabledReason: "You are offline" });
    expect(screen.getByLabelText("Add a comment")).toBeDisabled();
    expect(screen.getByRole("button", { name: "Comment" })).toBeDisabled();
    expect(screen.getByText("You are offline")).toBeInTheDocument();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("hides the composer when read only", () => {
    setup({ readOnly: true });
    expect(screen.queryByLabelText("Add a comment")).not.toBeInTheDocument();
    expect(screen.getByText("Looks good")).toBeInTheDocument();
  });
});
