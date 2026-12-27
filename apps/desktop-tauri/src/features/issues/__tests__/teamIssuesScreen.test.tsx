import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ROWS,
  WORKSPACE_ID,
  headerNewIssueButton,
  renderShell,
  row,
  seedStore,
  panelOf,
  teamIssuesEntry,
} from "./harness";
import type { DesktopTabsApi } from "@/features/tabs/desktop-tabs-provider";

// jsdom lacks two pointer APIs the menu primitive calls when it opens.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => localStorage.clear());
afterEach(() => vi.useRealTimers());

const issueButton = (title: string) => screen.findByRole("button", { name: title });

describe("the list", () => {
  it("has no axe violations", async () => {
    await renderShell();
    await issueButton("Fix login redirect");
    await expectNoAxeViolations(document.body);
  });

  it("groups the team's live issues by status in category order, with the key or that it is not synced", async () => {
    await renderShell();

    expect(await screen.findByRole("heading", { name: "Engineering" })).toBeInTheDocument();
    await issueButton("Fix login redirect");
    const titles = screen
      .getAllByRole("button", { name: /Fix login|Write the docs|Offline draft/ })
      .map((button) => button.textContent);
    // Started (In Progress) before unstarted (Todo); inside Todo by sort key.
    expect(titles).toEqual(["Fix login redirect", "Write the docs", "Offline draft login"]);
    expect(screen.getByText("RUM-7")).toBeInTheDocument();
    expect(screen.getByText("Not synced yet")).toBeInTheDocument();
    expect(screen.queryByText("Archived login thing")).not.toBeInTheDocument();
    expect(screen.queryByText("Rotate login keys")).not.toBeInTheDocument();
  });

  it("shows skeleton rows, never an empty state, until the team scope has its cursor", async () => {
    const store = await seedStore({ cursors: ["ws"] });
    const view = await renderShell({ store });

    expect(await screen.findByLabelText("Loading issues")).toBeInTheDocument();
    expect(screen.queryByText(/No issues/)).not.toBeInTheDocument();
    expect(screen.queryByText("Fix login redirect")).not.toBeInTheDocument();

    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: "team:t1", seq: 1 } });
    await view.refresh();

    expect(await issueButton("Fix login redirect")).toBeInTheDocument();
    expect(screen.queryByLabelText("Loading issues")).not.toBeInTheDocument();
  });

  it("says a ready team with no issues is empty in list layout", async () => {
    const store = await seedStore({ rows: ROWS.filter((r) => r.table !== "issues") });
    await renderShell({
      store,
      landing: {
        location: { kind: "team-issues", teamId: "t1", layout: "list", peekIssueId: null },
      },
    });
    expect(await screen.findByText("No issues in this team yet.")).toBeInTheDocument();
  });

  it("keeps the empty team's board columns and + buttons instead of the empty message", async () => {
    const store = await seedStore({ rows: ROWS.filter((r) => r.table !== "issues") });
    await renderShell({
      store,
      landing: {
        location: { kind: "team-issues", teamId: "t1", layout: "board", peekIssueId: null },
      },
    });

    const board = await screen.findByRole("region", { name: "Issue board" });
    expect(within(board).getByRole("region", { name: "Todo" })).toBeInTheDocument();
    expect(within(board).getByRole("region", { name: "In Progress" })).toBeInTheDocument();
    expect(within(board).getByRole("region", { name: "Done" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add issue to Todo" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Add issue to Done" })).toBeInTheDocument();
    expect(screen.queryByText("No issues in this team yet.")).not.toBeInTheDocument();
  });
});

const layoutOf = (shell: { tabs(): DesktopTabsApi }) => {
  const location = shell.tabs().active?.location;
  return location?.kind === "team-issues" ? location.layout : null;
};

describe("the board and the keys", () => {
  it("switches between list and board with B and L, and keeps the layout in the tab", async () => {
    const user = userEvent.setup();
    const shell = await renderShell();
    await issueButton("Fix login redirect");
    expect(screen.queryByRole("region", { name: "Issue board" })).not.toBeInTheDocument();

    await user.keyboard("b");
    const todo = await screen.findByRole("region", { name: "Todo" });
    // A card's button holds the status glyph too, so its name starts with the status.
    expect(within(todo).getByRole("button", { name: /Write the docs/ })).toBeInTheDocument();
    // Board columns include the empty ones.
    expect(screen.getByRole("region", { name: "Done" })).toBeInTheDocument();
    expect(layoutOf(shell)).toBe("board");

    await user.keyboard("l");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Issue board" })).toBeNull());
    expect(layoutOf(shell)).toBe("list");
  });

  it("ignores L and B while focus is in a text field", async () => {
    const user = userEvent.setup();
    const shell = await renderShell();
    await issueButton("Fix login redirect");

    await user.click(screen.getByRole("searchbox", { name: "Search issues" }));
    await user.keyboard("b");

    expect(screen.queryByRole("region", { name: "Issue board" })).not.toBeInTheDocument();
    expect(layoutOf(shell)).toBe("list");
  });

  it("ignores L and B typed while a menu is open", async () => {
    const user = userEvent.setup();
    const view = await renderShell();
    await user.click(await issueButton("Fix login redirect"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(within(peek).getByRole("combobox", { name: /^Status:/ }));
    const menu = await screen.findByRole("listbox");
    // A key that reaches the window from inside the menu (type-ahead) is the menu's.
    fireEvent.keyDown(within(menu).getAllByRole("option")[0]!, { key: "b" });
    await user.keyboard("b");
    expect(layoutOf(view)).toBe("list");
    await user.keyboard("{Escape}");

    fireEvent.keyDown(document.body, { key: "b" });
    expect(layoutOf(view)).toBe("board");
  });

  it("opens in the stored layout and falls back to the list for any other stored value", async () => {
    localStorage.setItem("rumik.desktop.view", "board");
    const first = await renderShell();
    expect(await screen.findByRole("region", { name: "Todo" })).toBeInTheDocument();
    first.unmount();

    localStorage.setItem("rumik.desktop.view", "kanban");
    await renderShell();
    await issueButton("Fix login redirect");
    expect(screen.queryByRole("region", { name: "Issue board" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "List" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Board" })).toHaveAttribute("aria-pressed", "false");
  });
});

describe("the sidebar and the team", () => {
  it("lists the warm teams with their open count and opens the first by key", async () => {
    await renderShell();

    const nav = await panelOf("issues");
    await within(nav).findByRole("button", { name: /Engineering/ });
    const eng = teamIssuesEntry(nav, /Engineering/);
    const ops = teamIssuesEntry(nav, /Operations/);
    // Open: unstarted or started, not archived. Engineering has 3, Operations 1.
    expect(eng).toHaveTextContent("3");
    expect(ops).toHaveTextContent("1");
    await waitFor(() => expect(eng).toHaveAttribute("aria-current", "page"));
    expect(await screen.findByRole("heading", { name: "Engineering" })).toBeInTheDocument();
  });

  it("keeps the team of the active tab and writes a selection into that tab", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({ landing: { teamId: "t2" } });
    expect(await screen.findByRole("heading", { name: "Operations" })).toBeInTheDocument();
    await issueButton("Rotate login keys");

    await user.click(teamIssuesEntry(document.body, /Engineering/));
    expect(await screen.findByRole("heading", { name: "Engineering" })).toBeInTheDocument();
    expect(shell.tabs().active?.location).toMatchObject({ kind: "team-issues", teamId: "t1" });
  });

  it("orders the teams by key, not by row order", async () => {
    const store = await seedStore({
      rows: ROWS.map((r) =>
        r.table === "teams" && r.id === "t1"
          ? row("teams", "t1", "ws", { key: "ZED", name: "Zed" })
          : r.table === "teams" && r.id === "t2"
            ? row("teams", "t2", "ws", { key: "ABC", name: "Abc" })
            : r,
      ),
    });
    await renderShell({ store });
    expect(await screen.findByRole("heading", { name: "Zed" })).toBeInTheDocument();
    const nav = await panelOf("issues");
    const names = within(nav)
      .getAllByRole("button", { name: /Abc|Zed/ })
      .map((button) => button.textContent);
    expect(names[0]).toMatch(/Abc/);
    expect(names[1]).toMatch(/Zed/);
  });

  it("says access was lost and drops the team from the sidebar when its scope leaves the access state", async () => {
    const store = await seedStore();
    const view = await renderShell({ store });
    await issueButton("Fix login redirect");

    await store.setAccessState({ accessVersion: 2, scopes: ["ws", "team:t2"] });
    await view.refresh();

    expect(await screen.findByText("You no longer have access to this team.")).toBeInTheDocument();
    const nav = await panelOf("issues");
    expect(within(nav).queryByRole("button", { name: /Engineering/ })).not.toBeInTheDocument();
    expect(within(nav).getByRole("button", { name: /Operations/ })).toBeInTheDocument();
  });

  it("shows the no-workspace refusal if the workspace row disappears while the peek is open", async () => {
    const user = userEvent.setup();
    const { engine, store, refresh } = await renderShell();
    await user.click(await issueButton("Write the docs"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    await store.applyBatch({ upserts: [], deletes: [{ table: "workspaces", id: WORKSPACE_ID }] });
    await refresh();

    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "Urgent" }));

    expect(engine.write).not.toHaveBeenCalled();
    expect(within(peek).getByRole("alert")).toHaveTextContent(
      "This workspace is not on this device.",
    );
  });

  it("opens a team without the workspace row, because the tabs are keyed by the profile", async () => {
    const store = await seedStore({ rows: ROWS.filter((r) => r.table !== "workspaces") });
    await renderShell({ store });
    expect(await screen.findByRole("heading", { name: "Engineering" })).toBeInTheDocument();
  });

  it("shows the team as degraded, with creating disabled, until the workspace row syncs", async () => {
    const store = await seedStore({ rows: ROWS.filter((r) => r.table !== "workspaces") });
    const { refresh } = await renderShell({ store });
    await screen.findByRole("heading", { name: "Engineering" });
    const create = headerNewIssueButton();
    expect(create).toBeDisabled();

    await store.applyBatch({ upserts: ROWS.filter((r) => r.table === "workspaces"), deletes: [] });
    await refresh();
    await waitFor(() => expect(headerNewIssueButton()).toBeEnabled());
  });
});

describe("the sync footer", () => {
  it.each([
    [{ state: "idle" as const }, "Synced"],
    [{ state: "syncing" as const }, "Syncing…"],
    [{ state: "offline" as const }, "Offline"],
    [{ state: "offline" as const, pending: 1 }, "Offline — 1 change waiting"],
    [{ state: "error" as const, errorCode: "UNAUTHENTICATED" }, "Signed out"],
    [{ state: "error" as const, errorCode: "INTERNAL" }, "Sync error"],
    [{ state: "idle" as const, rejected: 2 }, "2 changes need attention"],
  ])("maps %j to %s", async (status, label) => {
    await renderShell({ status });
    expect(await screen.findByRole("status")).toHaveTextContent(label);
  });
});

describe("the peek", () => {
  it("peek status change is optimistic", async () => {
    const user = userEvent.setup();
    const { engine, store } = await renderShell({ status: { state: "offline", pending: 1 } });
    await user.click(await issueButton("Write the docs"));

    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByText("RUM-8")).toBeInTheDocument();
    await user.click(within(peek).getByRole("combobox", { name: /^Status:/ }));
    await user.click(await screen.findByRole("option", { name: "In Progress" }));

    // No server answered: the fake engine's `write` only stored the optimistic row.
    expect(engine.write).toHaveBeenCalledTimes(1);
    expect(engine.write).toHaveBeenCalledWith(
      expect.objectContaining({
        fn: "issues:updateIssue",
        scopeKey: "team:t1",
        args: { workspaceId: WORKSPACE_ID, issueId: "i2", patch: { statusId: "s-doing" } },
      }),
    );
    expect((await store.getRow("issues", "i2"))?.data.statusId).toBe("s-doing");
    await waitFor(() =>
      expect(within(peek).getByRole("combobox", { name: /^Status:/ })).toHaveTextContent(
        "In Progress",
      ),
    );
    // The list moved the row to its new group in the same pass: both issues sit under In Progress.
    expect(screen.getAllByRole("img", { name: "In Progress" }).length).toBeGreaterThanOrEqual(2);
    expect(screen.getByRole("status")).toHaveTextContent("Offline — 1 change waiting");
  });

  it("lists the statuses by category and position, not by download order", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: [
        ...ROWS,
        row("statuses", "s-rev", "team:t1", {
          name: "In Review",
          category: "started",
          position: 2.5,
        }),
      ],
    });
    await renderShell({ store });
    await user.click(await issueButton("Write the docs"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(within(peek).getByRole("combobox", { name: /^Status:/ }));

    const items = (await screen.findAllByRole("option")).map((item) => item.textContent);
    expect(items).toEqual(["In Review", "In Progress", "Todo", "Done"]);
  });

  it("closes the peek on Esc, but a menu's own Esc only closes the menu", async () => {
    const user = userEvent.setup();
    await renderShell();
    await user.click(await issueButton("Fix login redirect"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(within(peek).getByRole("combobox", { name: /^Status:/ }));
    const menu = await screen.findByRole("listbox");
    // A real menu holds the focus; jsdom leaves it on the trigger, so move it as the browser does.
    within(menu).getAllByRole("option")[0]!.focus();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).not.toBeInTheDocument());
    expect(screen.getByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();

    within(peek).getByRole("button", { name: "Close peek" }).focus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument();
  });

  it.each(["side", "modal", "full"])(
    "closes the %s peek on Esc while focus is still on the board",
    async (layout) => {
      localStorage.setItem("rumik.peekLayout", layout);
      const user = userEvent.setup();
      await renderShell({
        landing: {
          location: { kind: "team-issues", teamId: "t1", layout: "board", peekIssueId: null },
        },
      });
      await user.click(await screen.findByRole("button", { name: /Fix login redirect/ }));
      const peek = await screen.findByRole("complementary", { name: "Issue peek" });
      expect(peek).not.toContainElement(document.activeElement as HTMLElement);

      await user.keyboard("{Escape}");

      await waitFor(() =>
        expect(screen.queryByRole("complementary", { name: "Issue peek" })).toBeNull(),
      );
    },
  );

  // Board, list and calendar: what holds the issue takes the focus back when the peek closes.
  it.each([
    ["board", () => screen.getByRole("group", { name: /Fix login redirect/ })],
    ["list", () => screen.getByRole("button", { name: "Fix login redirect" })],
    ["calendar", () => screen.getByRole("button", { name: /RUM-7 Fix login redirect/ })],
  ] as const)(
    "returns focus to the issue on the %s when a peek that held it closes",
    async (layout, holder) => {
      const user = userEvent.setup();
      await renderShell({
        landing: { location: { kind: "team-issues", teamId: "t1", layout, peekIssueId: null } },
      });
      await user.click(await screen.findByRole("button", { name: /Fix login redirect/ }));
      const peek = await screen.findByRole("complementary", { name: "Issue peek" });
      within(peek).getByRole("button", { name: "Close peek" }).focus();

      await user.keyboard("{Escape}");

      await waitFor(() => expect(holder()).toHaveFocus());
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).toBeNull();
    },
  );

  it("keeps the peek open when Esc closes a menu outside it", async () => {
    const user = userEvent.setup();
    await renderShell();
    await user.click(await issueButton("Fix login redirect"));
    await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(screen.getByRole("button", { name: /^Filter/ }));
    await waitFor(() =>
      expect(document.querySelector('[data-slot="popover-content"], [role="menu"]')).not.toBeNull(),
    );
    await user.keyboard("{Escape}");

    expect(screen.getByRole("complementary", { name: "Issue peek" })).toBeInTheDocument();
  });

  it("says so when the change could not be saved", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    vi.mocked(engine.write).mockRejectedValueOnce(new Error("disk full"));
    await user.click(await issueButton("Write the docs"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "Urgent" }));

    expect(await within(peek).findByRole("alert")).toHaveTextContent("Could not save the change.");
  });

  it("shows an error and sends no write when the issue row is gone from the store on a priority change", async () => {
    const user = userEvent.setup();
    const { engine, store } = await renderShell();
    await user.click(await issueButton("Write the docs"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    await store.applyBatch({ upserts: [], deletes: [{ table: "issues", id: "i2" }] });

    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "Urgent" }));

    expect(await within(peek).findByRole("alert")).toHaveTextContent(
      "This issue is not on this device.",
    );
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("reverts the title and shows an error when the issue row is gone from the store on a title edit", async () => {
    const user = userEvent.setup();
    const { engine, store } = await renderShell();
    await user.click(await issueButton("Write the docs"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    await store.applyBatch({ upserts: [], deletes: [{ table: "issues", id: "i2" }] });

    const input = within(peek).getByRole("textbox", { name: "Title" });
    await user.clear(input);
    await user.type(input, "Unsaved title{Enter}");

    expect(await within(peek).findByRole("alert")).toHaveTextContent(
      "This issue is not on this device.",
    );
    await waitFor(() => expect(input).toHaveValue("Write the docs"));
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("asks for a body that was not on the device again when the connection returns", async () => {
    const user = userEvent.setup();
    const { engine, setStatus } = await renderShell({ status: { state: "offline" } });
    // The engine throws for a body that is known to exist but was never stored.
    vi.mocked(engine.openBody)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue({
        rev: 1,
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Now here" }] }],
        },
      });
    await user.click(await issueButton("Fix login redirect"));
    expect(await screen.findByText("Description not downloaded yet.")).toBeInTheDocument();

    await act(async () => setStatus({ state: "idle" }));

    expect(await screen.findByText("Now here")).toBeInTheDocument();
  });

  it("completing an issue stamps completedAt on the optimistic row", async () => {
    const user = userEvent.setup();
    const { store } = await renderShell();
    await user.click(await issueButton("Write the docs"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(within(peek).getByRole("combobox", { name: /^Status:/ }));
    await user.click(await screen.findByRole("option", { name: "Done" }));

    await waitFor(async () =>
      expect(typeof (await store.getRow("issues", "i2"))?.data.completedAt).toBe("number"),
    );
  });

  it("completing an issue on the board stamps completedAt from the issue's own team statuses even while another team's issue is peeked", async () => {
    const user = userEvent.setup();
    const { store } = await renderShell({
      landing: {
        location: { kind: "team-issues", teamId: "t1", layout: "board", peekIssueId: "i5" },
      },
    });
    await user.click(await screen.findByRole("button", { name: "Expand Done" }));
    const card = await screen.findByRole("group", { name: /RUM-8/ });
    card.focus();
    await user.keyboard(" {ArrowRight}{ArrowRight} ");

    await waitFor(async () => {
      const updated = await store.getRow("issues", "i2");
      expect(updated?.data.statusId).toBe("s-done");
      expect(typeof updated?.data.completedAt).toBe("number");
    });
  });

  it("writes a priority change through the engine", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    await user.click(await issueButton("Fix login redirect"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "Urgent" }));

    expect(engine.write).toHaveBeenCalledWith(
      expect.objectContaining({
        fn: "issues:updateIssue",
        args: { workspaceId: WORKSPACE_ID, issueId: "i1", patch: { priority: 1 } },
      }),
    );
  });

  it("does not write when the chosen value is the current one", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    await user.click(await issueButton("Fix login redirect"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(within(peek).getByRole("combobox", { name: /^Status:/ }));
    await user.click(await screen.findByRole("option", { name: "In Progress" }));

    expect(engine.write).not.toHaveBeenCalled();
  });

  it("does not write when the chosen priority is the current one", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    await user.click(await issueButton("Fix login redirect"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(within(peek).getByRole("combobox", { name: /^Priority:/ }));
    await user.click(await screen.findByRole("option", { name: "High" }));

    expect(engine.write).not.toHaveBeenCalled();
  });

  it("shows the assignee's name, the labels and the downloaded body", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({
      body: {
        rev: 1,
        content: {
          type: "doc",
          content: [{ type: "paragraph", content: [{ type: "text", text: "Steps to reproduce" }] }],
        },
      },
    });
    await user.click(await issueButton("Fix login redirect"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    expect(within(peek).getByText("Ada Lovelace")).toBeInTheDocument();
    expect(within(peek).getByText("Bug")).toBeInTheDocument();
    expect(await within(peek).findByText("Steps to reproduce")).toBeInTheDocument();
    expect(engine.openBody).toHaveBeenCalledWith("i1");
  });

  it("says the description is not downloaded when it is known but not stored", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    vi.mocked(engine.openBody).mockRejectedValue(new Error("offline"));
    await user.click(await issueButton("Fix login redirect"));
    expect(await screen.findByText("Description not downloaded yet.")).toBeInTheDocument();
  });

  it("opens an unsynced issue by its id and closes the peek", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    await user.click(await issueButton("Offline draft login"));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByText("Not synced yet")).toBeInTheDocument();
    // A create the server has not accepted has no body to download.
    expect(within(peek).getByText("Description saves when the issue syncs.")).toBeInTheDocument();
    expect(engine.openBody).not.toHaveBeenCalled();

    await user.click(within(peek).getByRole("button", { name: "Close peek" }));
    expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument();
  });

  it("closes the peek when the issue is archived or its team is purged", async () => {
    const user = userEvent.setup();
    const { store, refresh } = await renderShell();
    await user.click(await issueButton("Write the docs"));
    await screen.findByRole("complementary", { name: "Issue peek" });

    await store.applyBatch({
      upserts: [
        row("issues", "i2", "team:t1", { teamId: "t1", title: "Write the docs", archivedAt: 9 }),
      ],
      deletes: [],
    });
    await refresh();

    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
  });
});

describe("the peek and access", () => {
  it("closes the peek of an issue whose team leaves the access state before its rows are purged", async () => {
    const user = userEvent.setup();
    const store = await seedStore();
    const view = await renderShell({ store });
    await user.click(teamIssuesEntry(await panelOf("issues"), /Operations/));
    await user.click(await issueButton("Rotate login keys"));
    await screen.findByRole("complementary", { name: "Issue peek" });

    // The access state drops team t2 first; the purge of its rows comes with a later sync.
    await store.setAccessState({ accessVersion: 2, scopes: ["ws", "team:t1"] });
    await view.refresh();

    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
  });
});

describe("search", () => {
  const search = () => screen.getByRole("searchbox", { name: "Search issues" });

  it("search spans warm teams", async () => {
    const { store } = await renderShell();
    await issueButton("Fix login redirect");
    const spy = vi.spyOn(store, "searchIssues");

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fireEvent.change(search(), { target: { value: "login" } });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(149);
    });
    expect(spy).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    vi.useRealTimers();

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith("login");
    // Both teams answer, each result with its team key; the archived issue never does.
    expect(await screen.findByText("Rotate login keys")).toBeInTheDocument();
    expect(screen.getByText("Fix login redirect")).toBeInTheDocument();
    expect(screen.getByText("Offline draft login")).toBeInTheDocument();
    expect(screen.queryByText("Archived login thing")).not.toBeInTheDocument();
    expect(screen.queryByText("Write the docs")).not.toBeInTheDocument();
    const results = screen.getByRole("list", { name: "Search results" });
    expect(within(results).getAllByText("ENG")).toHaveLength(2);
    expect(within(results).getByText("OPS")).toBeInTheDocument();
    // The status of a result comes from its own team's statuses.
    expect(within(results).getByRole("img", { name: "Open" })).toBeInTheDocument();
  });

  it.each(["RUM-7", "rum-7"])("finds an issue by its identifier %s", async (query) => {
    const user = userEvent.setup();
    const { store } = await renderShell();
    await issueButton("Fix login redirect");
    const spy = vi.spyOn(store, "searchIssues");

    await user.type(search(), query);

    const results = await screen.findByRole("list", { name: "Search results" });
    expect(within(results).getByText("Fix login redirect")).toBeInTheDocument();
    expect(within(results).queryByText("Rotate login keys")).not.toBeInTheDocument();
    expect(spy).toHaveBeenCalledWith(query);
  });

  it("matches an identifier once the workspace row syncs, with the query still open", async () => {
    const user = userEvent.setup();
    const isWorkspace = (entry: (typeof ROWS)[number]) => entry.table === "workspaces";
    const store = await seedStore({ rows: ROWS.filter((entry) => !isWorkspace(entry)) });
    const { refresh } = await renderShell({ store });
    await issueButton("Fix login redirect");
    await user.type(search(), "rum-7");
    expect(await screen.findByText("No issues match.")).toBeInTheDocument();

    await store.applyBatch({ upserts: ROWS.filter(isWorkspace), deletes: [] });
    await refresh();

    const results = await screen.findByRole("list", { name: "Search results" });
    expect(within(results).getByText("Fix login redirect")).toBeInTheDocument();
  });

  it("drops archived rows and rows of a scope that is not downloaded from what the store returns", async () => {
    const user = userEvent.setup();
    const { store } = await renderShell();
    await issueButton("Fix login redirect");
    const all = await store.listRows("issues");
    vi.spyOn(store, "searchIssues").mockResolvedValue([
      ...all,
      row("issues", "ghost", "team:t9", {
        teamId: "t9",
        title: "Ghost login",
        number: 1,
        statusId: "x",
      }),
    ]);

    await user.type(search(), "login");

    expect(await screen.findByText("Rotate login keys")).toBeInTheDocument();
    expect(screen.queryByText("Archived login thing")).not.toBeInTheDocument();
    expect(screen.queryByText("Ghost login")).not.toBeInTheDocument();
  });

  it("says it is searching until the first answer, and treats a failed search as no match", async () => {
    const user = userEvent.setup();
    const { store } = await renderShell();
    await issueButton("Fix login redirect");
    const spy = vi
      .spyOn(store, "searchIssues")
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockRejectedValueOnce(new Error("ipc"));

    await user.type(search(), "a");
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    expect(await screen.findByText("Searching…")).toBeInTheDocument();
    expect(screen.queryByText("Write the docs")).not.toBeInTheDocument();

    await user.type(search(), "b");
    expect(await screen.findByText("No issues match.")).toBeInTheDocument();
  });

  it("clears the search and shows the team's list again on Esc", async () => {
    const user = userEvent.setup();
    await renderShell();
    await issueButton("Fix login redirect");

    await user.type(search(), "keys");
    await screen.findByRole("list", { name: "Search results" });
    expect(screen.queryByText("Write the docs")).not.toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(search()).toHaveValue("");
    expect(await issueButton("Write the docs")).toBeInTheDocument();
    expect(screen.queryByRole("list", { name: "Search results" })).not.toBeInTheDocument();
  });

  it("says nothing matched", async () => {
    const user = userEvent.setup();
    await renderShell();
    await issueButton("Fix login redirect");
    await user.type(search(), "zzz");
    expect(await screen.findByText("No issues match.")).toBeInTheDocument();
  });

  it("says the issues are still downloading while no team scope has a cursor", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ cursors: ["ws"] });
    await renderShell({ store });
    await user.type(await screen.findByRole("searchbox", { name: "Search issues" }), "login");
    expect(await screen.findByText("Still downloading your issues…")).toBeInTheDocument();
    expect(screen.queryByText("No issues match.")).not.toBeInTheDocument();
  });

  it("drops a result whose team was purged while the search is open", async () => {
    const user = userEvent.setup();
    const { store, refresh } = await renderShell();
    await issueButton("Fix login redirect");
    await user.type(search(), "login");
    await screen.findByText("Rotate login keys");

    await store.setAccessState({ accessVersion: 2, scopes: ["ws", "team:t1"] });
    await store.purgeScope("team:t2", 2);
    await refresh();

    await waitFor(() => expect(screen.queryByText("Rotate login keys")).not.toBeInTheDocument());
    expect(screen.getByText("Fix login redirect")).toBeInTheDocument();
  });

  it("ignores a slow search that finishes after a newer one", async () => {
    const user = userEvent.setup();
    const { store } = await renderShell();
    await issueButton("Fix login redirect");
    const real = store.searchIssues.bind(store);
    let release: (rows: Awaited<ReturnType<typeof real>>) => void = () => {};
    vi.spyOn(store, "searchIssues")
      .mockImplementationOnce(() => new Promise((resolve) => (release = resolve)))
      .mockImplementation(real);

    await user.type(search(), "x");
    await waitFor(() => expect(store.searchIssues).toHaveBeenCalledTimes(1));
    await user.clear(search());
    await user.type(search(), "keys");
    await screen.findByText("Rotate login keys");

    await act(async () => release(await real("fix")));

    expect(screen.queryByText("Fix login redirect")).not.toBeInTheDocument();
    expect(screen.getByText("Rotate login keys")).toBeInTheDocument();
  });
});

describe("parent and sub-issue relations", () => {
  const relations = () => [
    row("issues", "p1", "team:t1", {
      teamId: "t1",
      title: "Parent epic",
      number: 20,
      statusId: "s-doing",
      priority: 0,
      labelIds: [],
      sortKey: "a0",
    }),
    row("issues", "c1", "team:t1", {
      teamId: "t1",
      title: "Done child",
      number: 21,
      statusId: "s-done",
      priority: 0,
      labelIds: [],
      sortKey: "a1",
      parentIssueId: "p1",
    }),
    row("issues", "c2", "team:t1", {
      teamId: "t1",
      title: "Open child",
      number: 22,
      statusId: "s-todo",
      priority: 0,
      labelIds: [],
      sortKey: "a2",
      parentIssueId: "p1",
    }),
  ];

  it("shows the parent chip on cards and sub-issue progress on board and list", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: [...ROWS.filter((entry) => entry.table !== "issues"), ...relations()],
    });
    await renderShell({
      store,
      landing: {
        location: {
          kind: "team-issues",
          teamId: "t1",
          layout: "board",
          peekIssueId: null,
        },
      },
    });

    const board = await screen.findByRole("region", { name: "Issue board" });
    // The completed child sits in the collapsed Done strip; the open child's card shows the chip.
    expect(within(board).getByText("› Parent epic")).toBeInTheDocument();
    expect(within(board).getByText("1/2")).toBeInTheDocument();

    await user.keyboard("l");
    await screen.findByRole("heading", { name: "Engineering" });
    expect(await screen.findByText("1/2")).toBeInTheDocument();
  });
});
