import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { WORKSPACE_ID, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => localStorage.clear());

const doc = (text: string) => ({
  type: "doc",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }],
});

const BANNER = /This issue is no longer available/;

const openPeek = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
  await screen.findByRole("complementary", { name: "Issue peek" });
};

/** Types into the description and stays in the field: the text is unsaved and the editor dirty. */
const typeUnsaved = async (user: ReturnType<typeof userEvent.setup>, text: string) => {
  const editor = await screen.findByRole("textbox", { name: "Description" });
  await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "true"));
  await user.click(editor);
  await user.keyboard(text);
};

const archived = row("issues", "i1", "team:t1", {
  teamId: "t1",
  title: "Fix login redirect",
  number: 7,
  statusId: "s-doing",
  archivedAt: 9,
});

describe("the peek when its issue disappears", () => {
  it("keeps the unsaved description and a banner when the issue is archived", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 4 }));
    const { store, refresh } = await renderShell({
      body: { rev: 3, content: doc("Steps") },
      mutation,
    });
    await openPeek(user);
    await typeUnsaved(user, "typed ");

    await store.applyBatch({ upserts: [archived], deletes: [] });
    await refresh();

    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByRole("alert")).toHaveTextContent(BANNER);
    expect(peek).toHaveTextContent("typed Steps");
    // Nothing of the issue itself is shown, and nothing is written.
    expect(peek).not.toHaveTextContent("Fix login redirect");
    expect(within(peek).queryByRole("textbox")).not.toBeInTheDocument();
    expect(mutation).not.toHaveBeenCalled();

    await user.click(within(peek).getByRole("button", { name: "Close peek" }));
    expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument();
    expect(mutation).not.toHaveBeenCalled();
  });

  it("does not drop the unsaved text on an Escape pressed outside it", async () => {
    const user = userEvent.setup();
    const { store, refresh } = await renderShell({ body: { rev: 3, content: doc("Steps") } });
    await openPeek(user);
    await typeUnsaved(user, "typed ");
    await store.applyBatch({ upserts: [archived], deletes: [] });
    await refresh();
    await screen.findByText(BANNER);
    // The editor that held the focus is gone, so it fell to the page.
    expect(document.body).toHaveFocus();

    await user.keyboard("{Escape}");

    expect(screen.getByRole("complementary", { name: "Issue peek" })).toHaveTextContent(
      "typed Steps",
    );
  });

  it("keeps it when the issue is deleted from the replica", async () => {
    const user = userEvent.setup();
    const { store, refresh } = await renderShell({ body: { rev: 3, content: doc("Steps") } });
    await openPeek(user);
    await typeUnsaved(user, "typed ");

    await store.applyBatch({ upserts: [], deletes: [{ table: "issues", id: "i1" }] });
    await refresh();

    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByRole("alert")).toHaveTextContent(BANNER);
    expect(peek).toHaveTextContent("typed Steps");
  });

  it("keeps it, without the issue data, when the member loses the team's scope", async () => {
    const user = userEvent.setup();
    const store = await seedStore();
    const { refresh } = await renderShell({ store, body: { rev: 3, content: doc("Steps") } });
    await openPeek(user);
    await typeUnsaved(user, "typed ");

    await store.setAccessState({ accessVersion: 2, scopes: ["ws", "team:t2"] });
    await refresh();

    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByRole("alert")).toHaveTextContent(BANNER);
    expect(peek).toHaveTextContent("typed Steps");
    expect(peek).not.toHaveTextContent("Fix login redirect");
    expect(peek).not.toHaveTextContent("ENG-7");
  });

  it("still just closes when the description was not edited", async () => {
    const user = userEvent.setup();
    const { store, refresh } = await renderShell({ body: { rev: 3, content: doc("Steps") } });
    await openPeek(user);
    await screen.findByRole("textbox", { name: "Description" });

    await store.applyBatch({ upserts: [archived], deletes: [] });
    await refresh();

    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
    expect(screen.queryByText(BANNER)).not.toBeInTheDocument();
  });
});

describe("the peek when the workspace row leaves the replica", () => {
  it("keeps the unsaved description visible, read-only, and writes nothing", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ rev: 4 }));
    const { store, refresh } = await renderShell({
      body: { rev: 3, content: doc("Steps") },
      mutation,
    });
    await openPeek(user);
    await typeUnsaved(user, "typed ");

    await store.applyBatch({ upserts: [], deletes: [{ table: "workspaces", id: WORKSPACE_ID }] });
    await refresh();

    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    const editor = within(peek).getByRole("textbox", { name: "Description" });
    expect(editor).toHaveTextContent("typed Steps");
    await waitFor(() => expect(editor).toHaveAttribute("contenteditable", "false"));
    expect(within(peek).queryByText("Loading description…")).not.toBeInTheDocument();
    expect(mutation).not.toHaveBeenCalled();
  });
});
