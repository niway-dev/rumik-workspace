import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ROWS, chooseNew, headerNewIssueButton, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  // ProseMirror resolves a click's position with these; jsdom has no layout.
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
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
  await user.click(headerNewIssueButton());
  return screen.findByRole("dialog", { name: /New issue/ });
};

describe("new issue (desktop)", () => {
  it("opens with C outside a field, and C is still plain typing in a field", async () => {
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
    expect(await screen.findByRole("dialog", { name: /New issue/ })).toBeVisible();
  });

  it("opens from the New issue button and creates through the engine with an optimistic row", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    const dialog = await openDialog(user);

    // The team's statuses, without the web's private-draft switch (the desktop has no drafts yet).
    await user.click(within(dialog).getByRole("combobox", { name: /^Status:/ }));
    expect(await screen.findByRole("option", { name: "Todo" })).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(
      within(dialog).queryByRole("switch", { name: "Save to private draft" }),
    ).not.toBeInTheDocument();

    await user.type(within(dialog).getByLabelText("Title"), "  Ship the importer  ");
    await user.click(within(dialog).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "High" }));
    await user.click(within(dialog).getByRole("combobox", { name: /^Labels/ }));
    await user.click(await screen.findByRole("option", { name: "Bug" }));
    await user.keyboard("{Escape}");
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

  it("opens from a board column's + in that status and creates the issue there", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });
    await user.keyboard("b");

    await user.click(await screen.findByRole("button", { name: "Add issue to Done" }));
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByRole("combobox", { name: "Status: Done" })).toBeInTheDocument();

    await user.type(within(dialog).getByLabelText("Title"), "Created in Done");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:createIssue",
      args: { teamId: "t1", title: "Created in Done", statusId: "s-done" },
    });
  });

  it("opens the peek of the issue it created and moves focus to its card", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });
    await user.keyboard("b");
    await user.click(await screen.findByRole("button", { name: "Add issue to Todo" }));
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    await user.type(within(dialog).getByLabelText("Title"), "Fresh one");
    await user.keyboard("{Meta>}{Enter}{/Meta}");

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    const id = String(writes(engine)[0]!.args.issueId);
    await waitFor(() => expect(document.querySelector(`[data-board-card="${id}"]`)).toHaveFocus());
    expect(await screen.findByLabelText("Title")).toHaveValue("Fresh one");
  });

  it("starts the New menu's issue in the team's current sprint and creates it there", async () => {
    const user = userEvent.setup();
    // Active today: it began long ago and ends far ahead.
    const store = await seedStore({
      rows: [
        ...ROWS,
        row("sprints", "sp1", "team:t1", {
          teamId: "t1",
          number: 7,
          startsOn: "2000-01-01",
          endsOn: "2099-12-31",
        }),
      ],
    });
    const { engine } = await renderShell({ store });
    await screen.findByRole("button", { name: "Fix login redirect" });
    await chooseNew(user, "issue");
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByRole("combobox", { name: "Sprint: Sprint 7" })).toBeVisible();

    await user.type(within(dialog).getByLabelText("Title"), "Plan the sprint");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:createIssue",
      args: { teamId: "t1", title: "Plan the sprint", sprintId: "sp1" },
    });
  });

  it("shows the offline create as not synced yet, opens it by its id, and swaps in the key once numbered", async () => {
    const user = userEvent.setup();
    const { engine, store, refresh } = await renderShell({ status: { state: "offline" } });
    const dialog = await openDialog(user);
    await user.type(within(dialog).getByLabelText("Title"), "Written on a plane");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));

    const card = await screen.findByRole("button", { name: "Written on a plane" });
    // The key sits beside the title button, in the row.
    expect(card.parentElement).toHaveTextContent("Not synced yet");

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
    ).not.toHaveTextContent("Not synced yet");
  });

  it("sends the description with the create, and the offline peek says it saves on sync", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ status: { state: "offline" } });
    const dialog = await openDialog(user);
    await user.type(within(dialog).getByLabelText("Title"), "With a body");
    await user.click(await within(dialog).findByRole("textbox", { name: "Description" }));
    await user.keyboard("## Steps{Enter}run it");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    const [call] = writes(engine);
    const sent = JSON.parse(call!.args.descriptionJson as string);
    expect(sent.content[0]).toMatchObject({ type: "heading", attrs: { level: 2 } });
    expect(JSON.stringify(sent)).toContain("run it");
    // The optimistic row holds no body: the description rides the outbox item.
    expect(call!.optimistic.data).not.toHaveProperty("descriptionJson");

    await user.click(await screen.findByRole("button", { name: "With a body" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByText("Description saves when the issue syncs.")).toBeInTheDocument();
  });

  it("sends no description when the editor is blank", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    const dialog = await openDialog(user);
    await user.type(within(dialog).getByLabelText("Title"), "No body");
    await user.click(within(dialog).getByRole("button", { name: "Create issue" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(writes(engine)[0]!.args).not.toHaveProperty("descriptionJson");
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
