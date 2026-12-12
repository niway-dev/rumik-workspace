import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ConvexError } from "convex/values";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { renderShell, WORKSPACE_ID } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => localStorage.clear());

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

const SAVE_BODY = getFunctionName(api.bodies.saveBody);

const openPeek = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
  return screen.findByRole("complementary", { name: "Issue peek" });
};

/** Types at the start of the description (jsdom has no layout, so a click puts the caret there) and leaves the field, which is what saves. */
const typeAndBlur = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
  const editor = await screen.findByRole("textbox", { name: "Description" });
  await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
  await user.click(editor);
  await user.keyboard(text);
  await user.tab();
  return editor;
};

const conflict = () =>
  new ConvexError({ code: "CONFLICT", message: "The body changed since you loaded it." });

describe("description editing (desktop)", () => {
  it("saves on blur with bodies:saveBody and the loaded rev, not through the outbox", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 4 }));
    const { engine } = await renderShell({ body: { rev: 3, content: doc("Steps") }, mutation });
    await openPeek(user);

    await typeAndBlur(user, "More ");

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = mutation.mock.calls[0] as unknown as [never, Record<string, unknown>];
    expect(getFunctionName(ref)).toBe(SAVE_BODY);
    expect(args).toMatchObject({
      workspaceId: WORKSPACE_ID,
      rootKind: "issue",
      rootId: "i1",
      baseRev: 3,
    });
    expect(JSON.stringify(args.content)).toContain("More Steps");
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("does not save when nothing was typed", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 4 }));
    await renderShell({ body: { rev: 3, content: doc("Steps") }, mutation });
    await openPeek(user);

    const editor = await screen.findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await user.click(editor);
    await user.tab();

    expect(mutation).not.toHaveBeenCalled();
  });

  it("starts an empty editable description when the issue has no body yet", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 1 }));
    await renderShell({ body: null, mutation });
    await openPeek(user);

    await typeAndBlur(user, "First words");

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    expect(mutation.mock.calls[0]).toMatchObject([expect.anything(), { baseRev: 0 }]);
  });

  it("keeps the typed text on a CONFLICT and reloads the newer body on request", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw conflict();
    });
    const { engine } = await renderShell({ body: { rev: 3, content: doc("Mine") }, mutation });
    const peek = await openPeek(user);

    const editor = await typeAndBlur(user, "typed ");

    const alert = await within(peek).findByRole("alert");
    expect(alert).toHaveTextContent("Someone changed this description.");
    expect(editor).toHaveTextContent("typed Mine");
    // A second blur while the conflict stands sends no second doomed save.
    await user.click(editor);
    await user.tab();
    expect(mutation).toHaveBeenCalledTimes(1);

    vi.mocked(engine.openBody).mockResolvedValue({ rev: 5, content: doc("Theirs") });
    await user.click(within(alert).getByRole("button", { name: "Reload" }));

    await waitFor(() => expect(editor).toHaveTextContent("Theirs"));
    expect(editor).not.toHaveTextContent("typed");
    expect(engine.openBody).toHaveBeenLastCalledWith("i1", { force: true });
    expect(within(peek).queryByRole("alert")).not.toBeInTheDocument();
    expect(await within(peek).findByText("Your edits were discarded.")).toBeInTheDocument();
  });

  it("keeps the typed text when the reload itself fails", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw conflict();
    });
    const { engine } = await renderShell({ body: { rev: 3, content: doc("Mine") }, mutation });
    const peek = await openPeek(user);
    const editor = await typeAndBlur(user, "typed ");
    const alert = await within(peek).findByRole("alert");

    vi.mocked(engine.openBody).mockRejectedValue(new Error("offline"));
    await user.click(within(alert).getByRole("button", { name: "Reload" }));

    expect(await within(peek).findByText(/Could not reload the description/)).toBeInTheDocument();
    expect(editor).toHaveTextContent("typed Mine");
    expect(within(peek).getByText(/Someone changed this description/)).toBeInTheDocument();
  });

  it("shows another failure's copy without the conflict state", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw new ConvexError({ code: "FORBIDDEN", message: "no" });
    });
    await renderShell({ body: { rev: 3, content: doc("Mine") }, mutation });
    const peek = await openPeek(user);

    await typeAndBlur(user, "typed ");

    expect(await within(peek).findByRole("alert")).toHaveTextContent(
      "You don't have permission to do that.",
    );
    expect(within(peek).queryByRole("button", { name: "Reload" })).not.toBeInTheDocument();
  });

  it("is read-only with a notice offline and sends no save", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 4 }));
    await renderShell({
      status: { state: "offline" },
      body: { rev: 3, content: doc("Cached text") },
      mutation,
    });
    const peek = await openPeek(user);

    const editor = await within(peek).findByRole("textbox", { name: "Description" });
    expect(await within(peek).findByText("Cached text")).toBeInTheDocument();
    expect(editor).toHaveAttribute("contenteditable", "false");
    expect(
      within(peek).getByText(/The description is read-only until you reconnect/),
    ).toBeVisible();

    await user.click(editor);
    await user.tab();
    expect(mutation).not.toHaveBeenCalled();
  });

  it("keeps the editor and the typed text when the connection drops, and saves them on return", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 4 }));
    const { setStatus, engine } = await renderShell({
      body: { rev: 3, content: doc("Steps") },
      mutation,
    });
    const peek = await openPeek(user);
    const editor = await within(peek).findByRole("textbox", { name: "Description" });
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await user.click(editor);
    await user.keyboard("Typed ");

    // The drop re-reads the body, which now fails (a save dropped the stored copy): the editor stays.
    vi.mocked(engine.openBody).mockRejectedValue(new Error("offline"));
    await act(async () => setStatus({ state: "offline" }));
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "false"));
    await user.tab();
    expect(within(peek).getByText(/read-only until you reconnect/)).toBeInTheDocument();
    expect(within(peek).queryByText("Description not downloaded yet.")).not.toBeInTheDocument();
    expect(editor).toHaveTextContent("Typed Steps");
    expect(mutation).not.toHaveBeenCalled();

    await act(async () => setStatus({ state: "idle" }));
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    expect(JSON.stringify((mutation.mock.calls[0] as unknown[])[1])).toContain("Typed Steps");
    expect(within(peek).queryByText(/read-only until you reconnect/)).not.toBeInTheDocument();
  });

  it("drops the stored copy of the body after a save, so the next open fetches", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 4 }));
    const { store } = await renderShell({ body: { rev: 3, content: doc("Steps") }, mutation });
    await store.applyBatch({
      upserts: [{ table: "bodies", id: "i1", scopeKey: "team:t1", rev: 3, data: { id: "i1" } }],
      deletes: [],
    });
    await openPeek(user);

    await typeAndBlur(user, "More ");

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    await waitFor(async () => expect(await store.getRow("bodies", "i1")).toBeNull());
  });
});
