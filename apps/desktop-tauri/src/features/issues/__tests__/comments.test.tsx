import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { ROWS, renderShell, row, seedStore, WORKSPACE_ID, type FakeComment } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

const ADD_COMMENT = getFunctionName(api.comments.addComment);
const EDIT_COMMENT = getFunctionName(api.comments.editComment);
const DELETE_COMMENT = getFunctionName(api.comments.deleteComment);
const HOUR = 3_600_000;

const comment = (id: string, patch: Partial<FakeComment> = {}): FakeComment => ({
  id,
  author: { kind: "member", id: "m1" },
  createdAt: Date.now() - 3 * HOUR,
  body: `Body of ${id}`,
  ...patch,
});

const openPeek = async (
  user: ReturnType<typeof userEvent.setup>,
  title = "Fix login redirect",
  peekName = "Issue peek",
) => {
  await user.click(await screen.findByRole("button", { name: title }));
  return screen.findByRole("complementary", { name: peekName });
};

describe("comments in the peek (desktop)", () => {
  it("lists the comments of the issue with their authors and age", async () => {
    const user = userEvent.setup();
    await renderShell({
      comments: [
        comment("c1"),
        comment("c2", { author: { kind: "member", id: "gone" } }),
        comment("c3", { author: { kind: "agent", id: "a1" } }),
        comment("c4", { author: { kind: "integration", id: "gh" } }),
        comment("c5", { author: { kind: "system", id: "s" } }),
        comment("c6", { createdAt: Date.now() - 10_000, editedAt: Date.now() }),
        comment("c7", { deletedAt: Date.now(), body: "secret" }),
      ],
    });
    const peek = await openPeek(user);

    const list = await within(peek).findByRole("list");
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(7);
    expect(items[0]).toHaveTextContent("Ada Lovelace3 hours ago");
    expect(items[0]).toHaveTextContent("Body of c1");
    expect(items[1]).toHaveTextContent("Former member");
    expect(items[2]).toHaveTextContent("Agent");
    expect(items[3]).toHaveTextContent("GitHub");
    expect(items[4]).toHaveTextContent("System");
    expect(items[5]).toHaveTextContent("just now · edited");
    expect(items[6]).toHaveTextContent("This comment was deleted.");
    expect(within(peek).queryByText("secret")).not.toBeInTheDocument();
  });

  it("adds a comment with the trimmed text and clears the box", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    const { setComments } = await renderShell({ mutation });
    const peek = await openPeek(user);

    await user.type(
      await within(peek).findByRole("textbox", { name: "Add a comment" }),
      "  Looks good  ",
    );
    await user.click(within(peek).getByRole("button", { name: "Comment" }));

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = mutation.mock.calls[0] as unknown as [never, Record<string, unknown>];
    expect(getFunctionName(ref)).toBe(ADD_COMMENT);
    expect(args).toEqual({
      workspaceId: WORKSPACE_ID,
      operationId: expect.any(String),
      rootKind: "issue",
      rootId: "i1",
      body: "Looks good",
    });
    await waitFor(() =>
      expect(within(peek).getByRole("textbox", { name: "Add a comment" })).toHaveValue(""),
    );

    // The live query pushes the new comment in.
    await setComments([comment("c9", { body: "Looks good", createdAt: Date.now() })]);
    expect(await within(peek).findByText("Looks good")).toBeInTheDocument();
  });

  it("keeps the text and the error when the send fails, and retries with the same operation id", async () => {
    const user = userEvent.setup();
    const mutation = vi
      .fn<(...args: unknown[]) => Promise<unknown>>()
      .mockRejectedValueOnce(new ConvexError({ code: "FORBIDDEN", message: "no" }))
      .mockResolvedValue({});
    await renderShell({ mutation });
    const peek = await openPeek(user);
    const box = await within(peek).findByRole("textbox", { name: "Add a comment" });

    await user.type(box, "Try me");
    await user.click(within(peek).getByRole("button", { name: "Comment" }));

    expect(await within(peek).findByRole("alert")).toHaveTextContent(
      "You don't have permission to do that.",
    );
    expect(box).toHaveValue("Try me");

    await user.click(within(peek).getByRole("button", { name: "Comment" }));
    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(2));
    const operationIds = mutation.mock.calls.map(
      (call) => (call[1] as { operationId: string }).operationId,
    );
    expect(operationIds[0]).toBe(operationIds[1]);
    await waitFor(() => expect(box).toHaveValue(""));
    expect(within(peek).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("keeps the box editable but disables Send with a reason while offline", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    await renderShell({ status: { state: "offline" }, mutation, comments: [comment("c1")] });
    const peek = await openPeek(user);

    const box = await within(peek).findByRole("textbox", { name: "Add a comment" });
    // The box stays editable so the typed text is not lost; only Send is off.
    expect(box).toBeEnabled();
    expect(within(peek).getByText("You're offline. Comments need a connection.")).toBeVisible();
    expect(within(peek).getByRole("button", { name: "Comment" })).toBeDisabled();
    expect(mutation).not.toHaveBeenCalled();
  });

  it("is not offered for an issue the server has not accepted yet", async () => {
    const user = userEvent.setup();
    await renderShell();
    const peek = await openPeek(user, "Offline draft login");

    expect(within(peek).queryByRole("heading", { name: "Comments" })).not.toBeInTheDocument();
  });

  it("renders its labels in Spanish", async () => {
    const user = userEvent.setup();
    await renderShell({
      locale: "es",
      comments: [
        comment("c1"),
        comment("c2", { author: { kind: "agent", id: "a1" } }),
        comment("c3", { deletedAt: 1 }),
      ],
    });
    const peek = await openPeek(user, "Fix login redirect", "Panel de la incidencia");

    expect(await within(peek).findByRole("heading", { name: "Comentarios" })).toBeInTheDocument();
    expect(within(peek).getByRole("textbox", { name: "Añade un comentario" })).toBeInTheDocument();
    expect(within(peek).getByRole("button", { name: "Comentar" })).toBeInTheDocument();
    expect(within(peek).getAllByText(/hace 3 horas/)).toHaveLength(3);
    expect(within(peek).getByText("Agente")).toBeInTheDocument();
    expect(within(peek).getByText("Este comentario fue eliminado.")).toBeInTheDocument();
  });

  it("names inactive comment authors and keeps unknown ids as Former member", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: [
        ...ROWS,
        row("members", "m3", "ws", { displayName: "Suspended Sam", status: "suspended" }),
        row("members", "m4", "ws", { displayName: "Removed Rita", status: "removed" }),
      ],
    });
    await renderShell({
      store,
      comments: [
        comment("c1", { author: { kind: "member", id: "m3" } }),
        comment("c2", { author: { kind: "member", id: "m4" } }),
        comment("c3", { author: { kind: "member", id: "gone" } }),
      ],
    });
    const peek = await openPeek(user);

    const items = within(await within(peek).findByRole("list")).getAllByRole("listitem");
    expect(items[0]).toHaveTextContent("Suspended Sam");
    expect(items[1]).toHaveTextContent("Removed Rita");
    expect(items[2]).toHaveTextContent("Former member");
  });

  it("excludes inactive members from @mention suggestions", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: [
        ...ROWS,
        row("members", "m3", "ws", { displayName: "Suspended Sam", status: "suspended" }),
        row("members", "m4", "ws", { displayName: "Removed Rita", status: "removed" }),
      ],
    });
    await renderShell({ store });
    const peek = await openPeek(user);

    await user.type(await within(peek).findByRole("textbox", { name: "Add a comment" }), "@");
    const list = await screen.findByRole("listbox", { name: "People" });
    expect(within(list).getByRole("option", { name: "Ada Lovelace" })).toBeInTheDocument();
    expect(within(list).queryByRole("option", { name: "Suspended Sam" })).not.toBeInTheDocument();
    expect(within(list).queryByRole("option", { name: "Removed Rita" })).not.toBeInTheDocument();
  });

  describe("editing and deleting your own comments", () => {
    // The `user:` scope tells the replica who the signed-in member is (`m1`, Ada).
    const signedIn = () => seedStore({ scopes: ["ws", "user:m1", "team:t1", "team:t2"] });

    it("offers Edit and Delete on the member's own comment only", async () => {
      const user = userEvent.setup();
      await renderShell({
        store: await signedIn(),
        comments: [comment("c1"), comment("c2", { author: { kind: "agent", id: "a1" } })],
      });
      const peek = await openPeek(user);

      await within(peek).findByText("Body of c1");
      await waitFor(() =>
        expect(within(peek).getAllByRole("button", { name: "Edit" })).toHaveLength(1),
      );
      expect(within(peek).getAllByRole("button", { name: "Delete" })).toHaveLength(1);
    });

    it("saves an edit through comments:editComment", async () => {
      const user = userEvent.setup();
      const mutation = vi.fn(async () => ({}));
      await renderShell({ store: await signedIn(), mutation, comments: [comment("c1")] });
      const peek = await openPeek(user);

      await user.click(await within(peek).findByRole("button", { name: "Edit" }));
      const box = within(peek).getByRole("textbox", { name: "Edit comment" });
      await user.clear(box);
      await user.type(box, "Reworded");
      await user.keyboard("{Control>}{Enter}{/Control}");

      await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
      const [ref, args] = mutation.mock.calls[0] as unknown as [never, Record<string, unknown>];
      expect(getFunctionName(ref)).toBe(EDIT_COMMENT);
      expect(args).toEqual({
        workspaceId: WORKSPACE_ID,
        operationId: expect.any(String),
        commentId: "c1",
        body: "Reworded",
      });
    });

    it("deletes through comments:deleteComment after the inline confirm", async () => {
      const user = userEvent.setup();
      const mutation = vi.fn(async () => ({}));
      await renderShell({ store: await signedIn(), mutation, comments: [comment("c1")] });
      const peek = await openPeek(user);

      await user.click(await within(peek).findByRole("button", { name: "Delete" }));
      expect(mutation).not.toHaveBeenCalled();
      await user.click(within(peek).getByRole("button", { name: "Delete" }));

      await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
      const [ref, args] = mutation.mock.calls[0] as unknown as [never, Record<string, unknown>];
      expect(getFunctionName(ref)).toBe(DELETE_COMMENT);
      expect(args).toEqual({
        workspaceId: WORKSPACE_ID,
        operationId: expect.any(String),
        commentId: "c1",
      });
    });
  });
});
