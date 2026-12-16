import { render, screen, waitFor, within } from "@testing-library/react";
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

  it("sends on Ctrl+Enter and on Cmd+Enter", async () => {
    const user = userEvent.setup();
    const { onSend } = setup();
    const box = screen.getByLabelText("Add a comment");
    await user.type(box, "quick");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSend).toHaveBeenLastCalledWith("quick", "op-1");
    await user.type(box, "slow");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(onSend).toHaveBeenLastCalledWith("slow", "op-2");
  });

  it("lets a member write and send with the keyboard alone", async () => {
    const user = userEvent.setup();
    const { onSend } = setup();
    await user.tab();
    expect(screen.getByLabelText("Add a comment")).toHaveFocus();
    await user.keyboard("by keyboard");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSend).toHaveBeenCalledWith("by keyboard", "op-1");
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

  it("shows the formatting toolbar only while the composer has focus", async () => {
    const user = userEvent.setup();
    setup();
    expect(screen.queryByRole("toolbar", { name: "Formatting" })).not.toBeInTheDocument();
    await user.click(screen.getByLabelText("Add a comment"));
    expect(screen.getByRole("toolbar", { name: "Formatting" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("toolbar", { name: "Formatting" })).not.toBeInTheDocument();
  });

  it("wraps the selection in bold from the toolbar and keeps the focus in the box", async () => {
    const user = userEvent.setup();
    setup();
    const box = screen.getByLabelText("Add a comment");
    await user.type(box, "hello");
    await user.keyboard("{Control>}a{/Control}");
    await user.click(screen.getByRole("button", { name: "Bold" }));
    expect(box).toHaveValue("**hello**");
    expect(box).toHaveFocus();
  });

  it("keeps the typed text offline, disables Send and announces why", async () => {
    const user = userEvent.setup();
    const { onSend } = setup({ disabledReason: "You are offline" });
    const box = screen.getByLabelText("Add a comment");
    await user.type(box, "draft while offline");
    expect(box).toHaveValue("draft while offline");
    expect(screen.getByRole("button", { name: "Comment" })).toBeDisabled();
    const reason = screen.getByText("You are offline");
    expect(reason).toHaveAttribute("aria-live", "polite");
    expect(box).toHaveAttribute("aria-describedby", reason.id);
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(onSend).not.toHaveBeenCalled();
    expect(box).toHaveValue("draft while offline");
  });

  it("hides the composer when read only and says so", () => {
    setup({ readOnly: true });
    expect(screen.queryByLabelText("Add a comment")).not.toBeInTheDocument();
    expect(screen.getByText("Looks good")).toBeInTheDocument();
    expect(screen.getByText("You can read comments here but not add one.")).toBeInTheDocument();
  });

  describe("triggers and Markdown", () => {
    const people = [
      { id: "m-ana", label: "Ana Ruiz" },
      { id: "m-bo", label: "Bo Chan" },
    ];
    const documents = [{ id: "d1", label: "Launch spec" }];
    const tags = [{ id: "t1", label: "bug" }];

    it("offers Ana Ruiz for @An and Enter inserts the mention into the sent text", async () => {
      const user = userEvent.setup();
      const { onSend } = setup({ people, documents, tags });
      const box = screen.getByLabelText("Add a comment");
      await user.type(box, "hi @An");
      const list = screen.getByRole("listbox", { name: "People" });
      expect(within(list).getByRole("option", { name: "Ana Ruiz" })).toBeInTheDocument();
      // "Chan" also contains "an", but a prefix match comes first.
      expect(within(list).getAllByRole("option")[0]).toHaveTextContent("Ana Ruiz");
      await user.keyboard("{Enter}");
      expect(box).toHaveValue("hi [@Ana Ruiz](rumik-member:m-ana) ");
      expect(screen.queryByRole("listbox")).toBeNull();
      await user.keyboard("{Control>}{Enter}{/Control}");
      expect(onSend).toHaveBeenCalledWith("hi [@Ana Ruiz](rumik-member:m-ana)", "op-1");
    });

    it("moves with the arrow keys and picks with Tab", async () => {
      const user = userEvent.setup();
      setup({ people });
      const box = screen.getByLabelText("Add a comment");
      await user.type(box, "@");
      await user.keyboard("a");
      expect(screen.getAllByRole("option")).toHaveLength(2);
      await user.keyboard("{ArrowDown}");
      expect(screen.getByRole("option", { selected: true })).toHaveTextContent("Bo Chan");
      expect(box).toHaveAttribute("aria-activedescendant", expect.stringContaining("option"));
      await user.keyboard("{Tab}");
      expect(box).toHaveValue("[@Bo Chan](rumik-member:m-bo) ");
    });

    it("offers documents after [[ and tags after #", async () => {
      const user = userEvent.setup();
      setup({ people, documents, tags });
      const box = screen.getByLabelText("Add a comment");
      // user-event reads "[" as a key descriptor: "[[" types one literal bracket.
      await user.type(box, "see [[[[Lau");
      await user.click(screen.getByRole("option", { name: "Launch spec" }));
      expect(box).toHaveValue("see [[Launch spec]] ");
      await user.type(box, "#bu");
      expect(screen.getByRole("listbox", { name: "Tags" })).toBeInTheDocument();
      await user.keyboard("{Enter}");
      expect(box).toHaveValue("see [[Launch spec]] #bug ");
    });

    it("closes the popover with Esc and keeps the text and the focus", async () => {
      const user = userEvent.setup();
      setup({ people });
      const box = screen.getByLabelText("Add a comment");
      await user.type(box, "@An");
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(box).toHaveValue("@An");
      expect(box).toHaveFocus();
    });

    it("does not offer anything when no list has a match", async () => {
      const user = userEvent.setup();
      setup({ people });
      await user.type(screen.getByLabelText("Add a comment"), "@zzz");
      expect(screen.queryByRole("listbox")).toBeNull();
    });

    it("renders the comment bodies as safe Markdown with mention chips", () => {
      const { container } = render(
        <CommentsView
          comments={[
            comment({
              body: "**hi** [@Ana R.](rumik-member:m-ana) <script>x()</script>",
            }),
          ]}
          people={people}
          onSend={async () => {}}
          newId={() => "op"}
        />,
      );
      expect(container.querySelector("strong")).toHaveTextContent("hi");
      expect(container.querySelector('[data-mention="person"]')).toHaveTextContent("@Ana Ruiz");
      expect(container.querySelector("script")).toBeNull();
      expect(container.textContent).toContain("<script>x()</script>");
    });
  });
});
