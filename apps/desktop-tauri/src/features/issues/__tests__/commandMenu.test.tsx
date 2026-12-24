import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectOverlayContract } from "@rumik/web-ui/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ROWS,
  chooseNew,
  headerNewIssueButton,
  panelOf,
  railButton,
  renderShell,
  seedStore,
} from "./harness";

// jsdom reports no platform, so the shortcuts read as the non-macOS (Ctrl) ones.
// The tab state persists: a test that moves the tab must not leak it into the next.
beforeEach(() => localStorage.clear());

describe("the command menu and the new issue shortcuts (desktop)", () => {
  it("opens the command menu with Ctrl+K and closes it with the same chord", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}k{/Control}");
    const menu = await screen.findByRole("dialog");
    expect(menu).toHaveAttribute("data-command-menu");
    expect(screen.getByText("Create new issue")).toBeVisible();
    expect(screen.getByText("Create new doc")).toBeVisible();
    expect(screen.getByText("Create new note")).toBeVisible();
    expect(screen.queryByText("Search documents")).not.toBeInTheDocument();
    expect(screen.getByText("New note")).toBeVisible();

    await user.keyboard("{Control>}k{/Control}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("opens the New menu with Ctrl+N and its Issue entry opens the composer", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });

    // Ctrl+N opens the menu, with Issue, Doc, Note and Record a meeting on the desktop.
    await user.keyboard("{Control>}n{/Control}");
    for (const item of ["issue", "doc", "note", "record"]) {
      expect(await screen.findByTestId(`new-${item}`)).toBeVisible();
    }
    expect(screen.queryByRole("dialog", { name: /New issue/ })).not.toBeInTheDocument();
    await user.click(screen.getByTestId("new-issue"));
    expect(await screen.findByRole("dialog", { name: /New issue/ })).toBeVisible();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    // The rail's New button opens the same menu.
    await chooseNew(user, "issue");
    expect(await screen.findByRole("dialog", { name: /New issue/ })).toBeVisible();
  });

  it("asks which team on C when several are off screen, then opens that team's composer", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });
    await user.click(await railButton("home"));
    await user.click(within(await panelOf("home")).getByRole("button", { name: "Today" }));
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Fix login redirect" })).not.toBeInTheDocument(),
    );

    // Two teams and none on screen: C opens the rail's New menu team picker, never guessing a team.
    await user.keyboard("c");
    expect(screen.queryByRole("dialog", { name: /New issue/ })).not.toBeInTheDocument();
    const issue = await screen.findByTestId("new-issue");
    issue.focus();
    await user.keyboard("{ArrowRight}");
    expect(await screen.findByTestId("new-issue-team-t1")).toBeVisible();
    expect(screen.getByTestId("new-issue-team-t2")).toBeVisible();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("dialog", { name: /New issue/ })).toBeVisible();
  });

  it("opens the composer directly with C off a team screen when the member has one team", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: ROWS.filter((entry) => !(entry.table === "teams" && entry.id === "t2")),
      scopes: ["ws", "team:t1", "team:t2", "user:m1"],
      cursors: ["ws", "team:t1", "team:t2", "user:m1"],
    });
    await renderShell({ landing: "home", store });
    await screen.findByText(/None of your issues is in a running sprint/);

    await user.keyboard("c");
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByText("ENG")).toBeVisible();
  });

  it("creates in the team of a team screen that is not its issues, without asking which team", async () => {
    const user = userEvent.setup();
    const shell = await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });
    act(() =>
      shell.tabs().dispatch({
        type: "go",
        id: "docs-ops",
        location: { kind: "docs", docId: null, tab: "editor", teamId: "t2" },
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Fix login redirect" })).not.toBeInTheDocument(),
    );

    // Two teams, but the screen names one: the Issue entry is a plain item, not a team choice.
    await user.click(screen.getByTestId("rail-new"));
    await user.click(await screen.findByTestId("new-issue"));
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByText("OPS")).toBeVisible();
    expect(screen.queryByTestId("new-issue-team-t1")).not.toBeInTheDocument();
  });

  it("does not open the command menu over another dialog", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });
    await user.click(headerNewIssueButton());
    await screen.findByRole("dialog", { name: /New issue/ });

    await user.keyboard("{Control>}k{/Control}");
    expect(document.querySelector("[data-command-menu]")).toBeNull();
  });

  it("finds an issue by a word and opens its peek on Enter", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("combobox", { name: "Search or jump to…" });
    await user.keyboard("redirect");
    const result = await screen.findByRole("option", { name: /Fix login redirect/ });
    expect(result).toHaveTextContent("RUM-7");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.querySelector("[data-command-menu]")).toBeNull());
    expect(await screen.findByRole("complementary", { name: "Issue peek" })).toBeVisible();
  });

  it.each(["RUM-7", "rum-7"])("finds an issue by its identifier %s", async (query) => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("combobox", { name: "Search or jump to…" });
    await user.keyboard(query);

    const result = await screen.findByRole("option", { name: /Fix login redirect/ });
    expect(result).toHaveTextContent("RUM-7");
  });

  it("finds an untitled doc by its key and names it Untitled", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: [
        ...ROWS,
        {
          table: "docs",
          id: "d3",
          scopeKey: "ws",
          rev: 1,
          data: { id: "d3", number: 3, title: "", status: "draft", tags: [] },
        },
      ],
    });
    await renderShell({ store });
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("combobox", { name: "Search or jump to…" });
    await user.keyboard("doc-3");

    const result = await screen.findByRole("option", { name: /DOC-3/ });
    expect(result).toHaveTextContent("Untitled");
  });

  it("lists the recent issues before anything is typed", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}k{/Control}");
    const recent = await screen.findByRole("group", { name: "Recent issues" });
    expect(within(recent).getByRole("option", { name: /Fix login redirect/ })).toHaveTextContent(
      "RUM-7",
    );
    expect(screen.queryByRole("group", { name: "Recent docs" })).not.toBeInTheDocument();
  });

  it("runs no action on a fast Enter while the recent issues are being read", async () => {
    const user = userEvent.setup();
    const store = await seedStore();
    await renderShell({ store });
    await screen.findByRole("button", { name: "Fix login redirect" });
    const listRows = store.listRows.bind(store);
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    vi.spyOn(store, "listRows").mockImplementation(async (table, options) => {
      if (table === "issues") await held;
      return listRows(table, options);
    });

    await user.keyboard("{Control>}k{/Control}");
    const field = await screen.findByRole("combobox", { name: "Search or jump to…" });
    await user.keyboard("{Enter}");
    expect(field).toBeInTheDocument();

    act(() => answer());
    const recent = await screen.findByRole("group", { name: "Recent issues" });
    expect(within(recent).getAllByRole("option")[0]).toHaveAttribute("aria-selected", "true");
  });

  it("creates a private doc with the typed title on Ctrl+Enter and opens it", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ key: "DOC-12" }));
    const store = await seedStore({ scopes: ["ws", "team:t1", "team:t2", "user:m1"] });
    const shell = await renderShell({ store, mutation });
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("combobox", { name: "Search or jump to…" });
    await user.keyboard("Fresh idea");
    await screen.findByRole("option", { name: /Create “Fresh idea” as a new private doc/ });
    await user.keyboard("{Control>}{Enter}{/Control}");

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [, input] = mutation.mock.calls[0] as unknown as [unknown, Record<string, unknown>];
    expect(input).toMatchObject({ scopeKey: "user:m1", title: "Fresh idea" });
    expect(input).not.toHaveProperty("untitled");
    await waitFor(() =>
      expect(shell.tabs().active?.location).toMatchObject({ kind: "docs", docId: input.docId }),
    );
  });

  it("says why a private doc was not created, with the keyboard contract", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => {
      throw new Error("refused");
    });
    const store = await seedStore({ scopes: ["ws", "team:t1", "team:t2", "user:m1"] });
    await renderShell({ store, mutation });
    await screen.findByRole("button", { name: "Fix login redirect" });
    await expectOverlayContract({
      source: "apps/desktop-tauri/src/features/issues/desktop-shell.tsx",
      user,
      trigger: () => screen.getByRole("button", { name: "Fix login redirect" }),
      open: async () => {
        await user.keyboard("{Control>}k{/Control}");
        await screen.findByRole("combobox", { name: "Search or jump to…" });
        await user.keyboard("Fresh idea");
        await screen.findByRole("option", { name: /Create “Fresh idea” as a new private doc/ });
        await user.keyboard("{Control>}{Enter}{/Control}");
      },
      overlay: () => screen.queryByRole("alertdialog", { name: "The doc was not created" }),
      modal: true,
    });
  });

  it("says why the create row does nothing while offline", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({}));
    await renderShell({ mutation, status: { state: "offline" } });
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("combobox", { name: "Search or jump to…" });
    await user.keyboard("Fresh idea");
    const create = await screen.findByRole("option", { name: /Create “Fresh idea”/ });
    expect(create).toHaveTextContent("Creating a doc needs a connection.");
    expect(create).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(mutation).not.toHaveBeenCalled();
  });

  it("never lists an earlier query's issue while the new search is pending", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("combobox", { name: "Search or jump to…" });
    await user.keyboard("redirect");
    await screen.findByRole("option", { name: /Fix login redirect/ });
    // Within the debounce window the replica has not answered "redirectzz" yet.
    await user.keyboard("zz");
    expect(screen.queryByRole("option", { name: /Fix login redirect/ })).toBeNull();
  });

  it("never runs an earlier query's doc while the new search is pending", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: [
        ...ROWS,
        {
          table: "docs",
          id: "d3",
          scopeKey: "ws",
          rev: 1,
          data: { id: "d3", number: 3, title: "Tiered sync", status: "draft", tags: [] },
        },
      ],
    });
    const searchDocs = store.searchDocs.bind(store);
    let answer = () => {};
    vi.spyOn(store, "searchDocs").mockImplementation(async (text) => {
      if (text === "tieredx") await new Promise<void>((resolve) => (answer = resolve));
      return searchDocs(text);
    });
    const shell = await renderShell({ store });
    await screen.findByRole("button", { name: "Fix login redirect" });

    await user.keyboard("{Control>}k{/Control}");
    await screen.findByRole("combobox", { name: "Search or jump to…" });
    await user.keyboard("tiered");
    await screen.findByRole("option", { name: /Tiered sync/ });

    await user.keyboard("x");
    expect(screen.queryByRole("option", { name: /Tiered sync/ })).toBeNull();
    expect(screen.queryByText(/No doc, issue or action is called/)).toBeNull();
    const before = shell.tabs().active?.location;
    await user.keyboard("{Enter}");
    expect(shell.tabs().active?.location).toEqual(before);

    act(() => answer());
    await screen.findByText("No doc, issue or action is called “tieredx”.");
  });
});
