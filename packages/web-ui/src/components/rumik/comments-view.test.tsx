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

  it("lets the reader select a comment body, whoever wrote it", () => {
    setup({
      comments: [comment({ mine: true }), comment({ id: "c2", body: "Run `bun test`" })],
    });
    expect(screen.getByText("Looks good").closest("[data-selectable]")).not.toBeNull();
    expect(screen.getByText("bun test").closest("[data-selectable]")).not.toBeNull();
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

    it("reopens after Esc when the trigger is typed again, and after a send", async () => {
      const user = userEvent.setup();
      setup({ people });
      const box = screen.getByLabelText("Add a comment");
      await user.type(box, "@An");
      await user.keyboard("{Escape}");
      expect(screen.queryByRole("listbox")).toBeNull();
      await user.keyboard("{Backspace}n");
      expect(screen.getByRole("listbox")).toBeInTheDocument();
      await user.keyboard("{Escape}{Control>}{Enter}{/Control}");
      await waitFor(() => expect(box).toHaveValue(""));
      await user.type(box, "@An");
      expect(screen.getByRole("listbox")).toBeInTheDocument();
    });

    it("offers a tag with an accent", async () => {
      const user = userEvent.setup();
      setup({ tags: [{ id: "t2", label: "Diseño" }] });
      const box = screen.getByLabelText("Add a comment");
      await user.type(box, "#Dise");
      await user.keyboard("{Enter}");
      expect(box).toHaveValue("#Diseño ");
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

  describe("editing and deleting your own comments", () => {
    function setupOwn(props: Partial<CommentsViewProps> = {}) {
      let n = 0;
      const onEdit = vi.fn<NonNullable<CommentsViewProps["onEdit"]>>(async () => {});
      const onDelete = vi.fn<NonNullable<CommentsViewProps["onDelete"]>>(async () => {});
      render(
        <CommentsView
          comments={[
            comment({ id: "mine", body: "my words", mine: true }),
            comment({ id: "theirs", authorName: "Bo", body: "their words" }),
          ]}
          onSend={async () => {}}
          onEdit={onEdit}
          onDelete={onDelete}
          newId={() => `op-${++n}`}
          {...props}
        />,
      );
      return { onEdit, onDelete };
    }

    it("offers Edit and Delete only on your own comment", () => {
      setupOwn();
      expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(1);
      expect(screen.getAllByRole("button", { name: "Delete" })).toHaveLength(1);
    });

    it("offers neither on a deleted comment, when read only, or without the handlers", () => {
      const { unmount } = render(
        <CommentsView
          comments={[comment({ mine: true, deleted: true })]}
          onSend={async () => {}}
          onEdit={async () => {}}
          onDelete={async () => {}}
          newId={() => "op"}
        />,
      );
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
      unmount();
      const second = render(
        <CommentsView
          comments={[comment({ mine: true })]}
          onSend={async () => {}}
          newId={() => "op"}
        />,
      );
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
      second.unmount();
      render(
        <CommentsView
          comments={[comment({ mine: true })]}
          readOnly
          onSend={async () => {}}
          onEdit={async () => {}}
          onDelete={async () => {}}
          newId={() => "op"}
        />,
      );
      expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    });

    it("saves an edit with Ctrl+Enter and closes the editor", async () => {
      const user = userEvent.setup();
      const { onEdit } = setupOwn();
      await user.click(screen.getByRole("button", { name: "Edit" }));
      const box = screen.getByLabelText("Edit comment");
      expect(box).toHaveValue("my words");
      expect(box).toHaveFocus();
      await user.clear(box);
      await user.type(box, "better words");
      await user.keyboard("{Control>}{Enter}{/Control}");
      expect(onEdit).toHaveBeenCalledWith("mine", "better words", "op-1");
      await waitFor(() => expect(screen.queryByLabelText("Edit comment")).toBeNull());
      expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    });

    it("cancels an edit with Esc and sends nothing", async () => {
      const user = userEvent.setup();
      const { onEdit } = setupOwn();
      await user.click(screen.getByRole("button", { name: "Edit" }));
      await user.type(screen.getByLabelText("Edit comment"), " extra");
      await user.keyboard("{Escape}");
      expect(onEdit).not.toHaveBeenCalled();
      expect(screen.queryByLabelText("Edit comment")).toBeNull();
      expect(screen.getByText("my words")).toBeInTheDocument();
    });

    it("closes without a write when the text did not change", async () => {
      const user = userEvent.setup();
      const { onEdit } = setupOwn();
      await user.click(screen.getByRole("button", { name: "Edit" }));
      await user.keyboard("{Control>}{Enter}{/Control}");
      expect(onEdit).not.toHaveBeenCalled();
      expect(screen.queryByLabelText("Edit comment")).toBeNull();
    });

    it("keeps the editor and the operation id when a save fails", async () => {
      const user = userEvent.setup();
      const { onEdit } = setupOwn();
      onEdit.mockRejectedValueOnce(new Error("nope"));
      await user.click(screen.getByRole("button", { name: "Edit" }));
      await user.type(screen.getByLabelText("Edit comment"), "!");
      await user.keyboard("{Control>}{Enter}{/Control}");
      await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(1));
      expect(screen.getByLabelText("Edit comment")).toHaveValue("my words!");
      await user.keyboard("{Control>}{Enter}{/Control}");
      await waitFor(() => expect(onEdit).toHaveBeenCalledTimes(2));
      expect(onEdit).toHaveBeenLastCalledWith("mine", "my words!", "op-1");
    });

    it("asks inline before deleting and deletes on confirm", async () => {
      const user = userEvent.setup();
      const { onDelete } = setupOwn();
      await user.click(screen.getByRole("button", { name: "Delete" }));
      expect(onDelete).not.toHaveBeenCalled();
      expect(screen.getByText("Delete this comment?")).toBeInTheDocument();
      await user.click(screen.getByRole("button", { name: "Delete" }));
      expect(onDelete).toHaveBeenCalledWith("mine", "op-1");
    });

    it("keeps the comment when the delete is cancelled", async () => {
      const user = userEvent.setup();
      const { onDelete } = setupOwn();
      await user.click(screen.getByRole("button", { name: "Delete" }));
      await user.click(screen.getByRole("button", { name: "Cancel" }));
      expect(onDelete).not.toHaveBeenCalled();
      expect(screen.queryByText("Delete this comment?")).toBeNull();
      expect(screen.getByText("my words")).toBeInTheDocument();
    });

    it("puts the focus back on Edit after a save or a cancel", async () => {
      const user = userEvent.setup();
      setupOwn();
      await user.click(screen.getByRole("button", { name: "Edit" }));
      await user.keyboard("{Escape}");
      expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus();
      await user.click(screen.getByRole("button", { name: "Edit" }));
      await user.type(screen.getByLabelText("Edit comment"), "!");
      await user.keyboard("{Control>}{Enter}{/Control}");
      await waitFor(() => expect(screen.getByRole("button", { name: "Edit" })).toHaveFocus());
    });

    it("moves the focus into the delete confirm and back to Delete on cancel", async () => {
      const user = userEvent.setup();
      setupOwn();
      await user.click(screen.getByRole("button", { name: "Delete" }));
      expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
      await user.keyboard("{Escape}");
      expect(screen.getByRole("button", { name: "Delete" })).toHaveFocus();
    });

    it("shows why Save is off when the connection drops during an edit", async () => {
      const user = userEvent.setup();
      const props = {
        comments: [comment({ mine: true })],
        onSend: async () => {},
        onEdit: async () => {},
        newId: () => "op",
      };
      const { rerender } = render(<CommentsView {...props} />);
      await user.click(screen.getByRole("button", { name: "Edit" }));
      rerender(<CommentsView {...props} disabledReason="You are offline" />);
      expect(screen.getAllByText("You are offline").length).toBeGreaterThan(0);
      expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    });

    it("disables Edit and Delete while the composer is disabled (offline)", () => {
      setupOwn({ disabledReason: "You are offline" });
      expect(screen.getByRole("button", { name: "Edit" })).toBeDisabled();
      expect(screen.getByRole("button", { name: "Delete" })).toBeDisabled();
    });
  });
});
