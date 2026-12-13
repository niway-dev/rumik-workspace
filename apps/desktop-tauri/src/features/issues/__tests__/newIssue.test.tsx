import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderShell, row } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

type WriteCall = {
  fn: string;
  args: Record<string, unknown>;
  scopeKey: string;
  operationId: string;
  optimistic: { rev: number; data: Record<string, unknown> };
};
const writes = (engine: unknown): WriteCall[] =>
  (engine as { write: { mock: { calls: [WriteCall][] } } }).write.mock.calls.map(([call]) => call);

const openDialog = async (user: ReturnType<typeof userEvent.setup>) => {
  await screen.findByRole("button", { name: "Fix login redirect" });
  await user.click(screen.getByRole("button", { name: "New issue" }));
  return screen.findByRole("dialog", { name: /New issue in Engineering/ });
};

describe("new issue (desktop)", () => {
  it("opens with C, but not while focus is in a field", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.click(screen.getByRole("searchbox", { name: "Search issues" }));
    await user.keyboard("c");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("searchbox", { name: "Search issues" })).toHaveValue("c");
    await user.clear(screen.getByRole("searchbox", { name: "Search issues" }));

    await user.click(document.body);
    await user.keyboard("c");
    expect(await screen.findByRole("dialog", { name: /New issue in Engineering/ })).toBeVisible();
  });

  it("opens from the New issue button and creates through the engine with an optimistic row", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    const dialog = await openDialog(user);

    // The team's statuses, without the web's private-draft switch (the desktop has no drafts yet).
    expect(within(dialog).getByRole("option", { name: "Todo" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("switch")).not.toBeInTheDocument();

    await user.type(within(dialog).getByLabelText("Title"), "  Ship the importer  ");
    await user.selectOptions(within(dialog).getByLabelText("Priority"), "2");
    await user.click(within(dialog).getByRole("button", { name: "Bug" }));
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    const [call] = writes(engine);
    expect(writes(engine)).toHaveLength(1);
    expect(call).toMatchObject({
      fn: "issues:createIssue",
      scopeKey: "team:t1",
      args: {
        workspaceId: "w1",
        teamId: "t1",
        title: "Ship the importer",
        priority: 2,
        labelIds: ["l1"],
      },
    });
    expect(typeof call!.args.issueId).toBe("string");
    // The sort key the user saw goes to the server, after the team's last one.
    expect(call!.args.sortKey).toBe(call!.optimistic.data.sortKey);
    expect(String(call!.args.sortKey) > "a3").toBe(true);
    expect(call!.optimistic).toMatchObject({
      rev: 0,
      data: {
        id: call!.args.issueId,
        number: null,
        title: "Ship the importer",
        statusId: "s-todo",
      },
    });
  });

  it("shows the offline create as DRAFT, opens it by its id, and swaps in the key once numbered", async () => {
    const user = userEvent.setup();
    const { engine, store, refresh } = await renderShell({ status: { state: "offline" } });
    const dialog = await openDialog(user);
    await user.type(within(dialog).getByLabelText("Title"), "Written on a plane");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));

    const card = await screen.findByRole("button", { name: "Written on a plane" });
    // The key sits beside the title button, in the row.
    expect(card.parentElement).toHaveTextContent("DRAFT");

    await user.click(card);
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByRole("textbox", { name: "Title" })).toHaveValue("Written on a plane");

    // The server's row (rev 1, numbered) replaces the optimistic one under the same id.
    const { issueId } = writes(engine)[0]!.args as { issueId: string };
    await act(async () => {
      await store.applyBatch({
        upserts: [
          row("issues", issueId, "team:t1", {
            teamId: "t1",
            title: "Written on a plane",
            number: 11,
            statusId: "s-todo",
            priority: 0,
            labelIds: [],
            sortKey: "a4",
          }),
        ],
        deletes: [],
      });
    });
    await refresh();
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Written on a plane" }).parentElement,
      ).toHaveTextContent("RUM-11"),
    );
    expect(
      screen.getByRole("button", { name: "Written on a plane" }).parentElement,
    ).not.toHaveTextContent("DRAFT");
  });

  it("creates one issue on a double submit", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    const dialog = await openDialog(user);
    await user.type(within(dialog).getByLabelText("Title"), "Only once");

    await user.dblClick(within(dialog).getByRole("button", { name: "Create issue" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(writes(engine)).toHaveLength(1);
    expect(await screen.findAllByRole("button", { name: "Only once" })).toHaveLength(1);
  });

  it("keeps the dialog open with the error and the typed title when the write fails", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    (engine.write as unknown as { mockRejectedValueOnce(e: Error): void }).mockRejectedValueOnce(
      new Error("disk full"),
    );
    const dialog = await openDialog(user);
    await user.type(within(dialog).getByLabelText("Title"), "Try again");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));

    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Could not create the issue",
    );
    expect(within(dialog).getByLabelText("Title")).toHaveValue("Try again");

    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // The retry reuses the dialog's ids, so the server replays it instead of creating twice.
    const [first, retry] = writes(engine);
    expect(retry!.operationId).toBe(first!.operationId);
    expect(retry!.args.issueId).toBe(first!.args.issueId);
  });
});
