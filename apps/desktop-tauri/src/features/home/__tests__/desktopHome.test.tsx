import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { consumeNewDocFocus } from "@rumik/web-ui";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import {
  ROWS,
  panelOf,
  railButton,
  renderShell,
  row,
  seedStore,
} from "@/features/issues/__tests__/harness";

const SCOPES = ["ws", "team:t1", "team:t2", "user:m1"];
const USER_SCOPE = "user:m1";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});

// The tab state persists in localStorage: a test that moves the tab must not seed the next one.
beforeEach(() => localStorage.clear());

const activeLocation = (shell: Awaited<ReturnType<typeof renderShell>>) =>
  shell.tabs().active?.location;

const notification = (id: string, data: Record<string, unknown> = {}) =>
  row("notifications", id, USER_SCOPE, {
    workspaceId: "w1",
    recipientMemberId: "m1",
    actorMemberId: "m2",
    kind: "assigned",
    bucket: "waiting",
    issueId: "i1",
    teamId: "t1",
    issueKey: "RUM-7",
    issueTitle: "Fix login redirect",
    createdAt: 1_000,
    updatedAt: 1_000,
    ...data,
  });

const MY_TEAM = row("teamMembers", "tm1", "ws", { teamId: "t1", memberId: "m1" });

const openRunningHome = async (extraRows: typeof ROWS = []) =>
  renderShell({
    landing: "home",
    store: await seedStore({ scopes: SCOPES, rows: [...ROWS, ...extraRows] }),
  });

describe("the desktop Home", () => {
  it("has no axe violations", async () => {
    await openRunningHome();
    await screen.findAllByRole("heading");
    await expectNoAxeViolations(document.body);
  });

  it("does not build a due date formatter per row", async () => {
    const Real = Intl.DateTimeFormat;
    let dayLabelFormatters = 0;
    Intl.DateTimeFormat = class extends Real {
      constructor(locales?: Intl.LocalesArgument, options?: Intl.DateTimeFormatOptions) {
        super(locales, options);
        if (options?.weekday === "short" && options.day === "numeric" && !options.month) {
          dayLabelFormatters += 1;
        }
      }
    } as typeof Intl.DateTimeFormat;
    try {
      const issues = Array.from({ length: 30 }, (_, index) =>
        row("issues", `due${index}`, "team:t1", {
          teamId: "t1",
          number: 100 + index,
          statusId: "s-todo",
          priority: 0,
          labelIds: [],
          title: `Dated ${index}`,
          assigneeMemberId: "m1",
          dueDate: "2027-03-15",
          updatedAt: 1,
        }),
      );
      await renderShell({
        landing: { location: { kind: "home", filter: "assigned" } },
        store: await seedStore({ scopes: SCOPES, rows: [...ROWS, ...issues] }),
      });
      await screen.findByRole("button", { name: "Dated 0" });
      expect(dayLabelFormatters).toBeLessThanOrEqual(1);
    } finally {
      Intl.DateTimeFormat = Real;
    }
  });

  it("hides the area panel on Home and keeps it on My day", async () => {
    const shell = await openRunningHome();
    await screen.findByRole("heading", { name: /Good (morning|afternoon|evening)/ });
    const panel = document.querySelector<HTMLElement>('aside[data-area="home"]');
    expect(panel).not.toBeNull();
    expect(panel).not.toBeVisible();

    await act(async () => {
      shell.tabs().dispatch({
        type: "go",
        id: "today",
        location: { kind: "my-day", view: "today" },
      });
    });
    expect(await panelOf("home")).toBeVisible();
  });

  it("shows an empty state per block once the scopes are ready and nothing is in a sprint", async () => {
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS.filter((entry) => entry.table !== "issues"),
        row("memberPrefs", "m1", USER_SCOPE, {
          memberId: "m1",
          gettingStarted: {
            role: "engineering",
            done: [],
            skipped: [],
            hidden: true,
            boardTipsDone: false,
            startedAt: 1,
          },
        }),
      ],
    });
    await renderShell({ landing: "home", store });

    expect(
      await screen.findByText("Nothing assigned to you. Take one of these, or press C."),
    ).toBeInTheDocument();
    expect(screen.getByText("Nothing waiting on you")).toBeInTheDocument();
    expect(screen.getByText("Your notes and drafts show up here.")).toBeInTheDocument();
    expect(screen.getByText("No sprint is running.")).toBeInTheDocument();
  });

  it("switches lists with the tabs and opens a saved tab's filter on Assigned or Created", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({
      landing: { location: { kind: "home", filter: "assigned" } },
      store: await seedStore({ scopes: SCOPES }),
    });
    const main = await screen.findByRole("main");
    expect(await within(main).findByRole("tab", { name: /Assigned/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await within(main).findByRole("button", { name: "Fix login redirect" })).toBeVisible();
    expect(activeLocation(shell)).toEqual({ kind: "home", filter: "assigned" });

    await user.click(within(main).getByRole("tab", { name: /Today/ }));
    expect(within(main).getByRole("tab", { name: /Today/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );

    shell.unmount();
    localStorage.clear();
    const created = await renderShell({
      landing: { location: { kind: "home", filter: "created" } },
      store: await seedStore({ scopes: SCOPES }),
    });
    const main2 = await screen.findByRole("main");
    expect(await within(main2).findByRole("tab", { name: /Created/ })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(activeLocation(created)).toEqual({ kind: "home", filter: "created" });
  });

  it("opens an issue row's peek over Home and closes it with the Home rail click", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({
      landing: { location: { kind: "home", filter: "assigned" } },
      store: await seedStore({ scopes: SCOPES }),
    });
    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByDisplayValue("Fix login redirect")).toBeInTheDocument();
    expect(activeLocation(shell)).toEqual({
      kind: "home",
      filter: "assigned",
      peekIssueId: "i1",
    });

    await user.click(await railButton("home"));
    await waitFor(() =>
      expect(screen.queryByRole("complementary", { name: "Issue peek" })).not.toBeInTheDocument(),
    );
    expect(activeLocation(shell)).toEqual({ kind: "home" });
    expect(
      within(await screen.findByRole("main")).getByRole("tab", { name: /Today/ }),
    ).toHaveAttribute("aria-selected", "true");
  });

  it("opens the peek in full from its corner arrow", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({
      landing: { location: { kind: "home", filter: "assigned" } },
      store: await seedStore({ scopes: SCOPES }),
    });
    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    await user.click(within(peek).getByRole("button", { name: "Open in full" }));
    await waitFor(() =>
      expect(activeLocation(shell)).toMatchObject({
        kind: "team-issues",
        teamId: "t1",
        peekIssueId: "i1",
      }),
    );
  });

  it("marks an inbox line read, then opens its issue peek over Home", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({
      landing: "home",
      store: await seedStore({ scopes: SCOPES, rows: [...ROWS, notification("n1")] }),
    });
    const main = await screen.findByRole("main");
    expect(
      within(main).getByRole("button", {
        name: /Unread, Grace Hopper assigned you/,
      }),
    ).toBeVisible();
    const line = await within(main).findByRole("button", { name: /Grace Hopper assigned you/ });
    await user.click(line);
    await waitFor(() =>
      expect(
        (shell.engine.write as unknown as { mock: { calls: [unknown][] } }).mock.calls.some(
          ([input]) => (input as { fn?: string }).fn === "notifications:markRead",
        ),
      ).toBe(true),
    );
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).getByDisplayValue("Fix login redirect")).toBeInTheDocument();
    await waitFor(() =>
      expect(
        within(main).queryByRole("button", {
          name: /Unread, Grace Hopper assigned you/,
        }),
      ).not.toBeInTheDocument(),
    );
    expect(activeLocation(shell)).toEqual({ kind: "home", peekIssueId: "i1" });
  });

  it("opens the Inbox screen instead of a peek for an issue from a team not in the replica", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: ["ws", USER_SCOPE],
      cursors: ["ws", USER_SCOPE],
      rows: [
        ...ROWS.map((entry) =>
          entry.id === "m1" ? { ...entry, data: { ...entry.data, role: "owner" } } : entry,
        ),
        row("teams", "t9", "ws", { key: "FAR", name: "Far away" }),
        notification("n1", {
          teamId: "t9",
          issueId: "i9",
          issueKey: "FAR-1",
          issueTitle: "Elsewhere",
        }),
      ],
    });
    const shell = await renderShell({ landing: "home", store });
    const line = await screen.findByRole("button", { name: /Grace Hopper assigned you/ });
    await user.click(line);
    await waitFor(() => expect(activeLocation(shell)).toEqual({ kind: "inbox" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Inbox" })).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "Issue peek" })).toBeNull();
  });

  it("opens the new issue form over Home from the header with one team", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: ROWS.filter((entry) => !(entry.table === "teams" && entry.id === "t2")),
      scopes: SCOPES,
    });
    const shell = await renderShell({ landing: "home", store });
    const main = await screen.findByRole("main");
    await user.click(within(main).getByRole("button", { name: /New issue/ }));
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByText("ENG")).toBeVisible();
    expect(activeLocation(shell)).toEqual({ kind: "home" });
  });

  it("asks for the team in the New menu with several teams and opens the form over Home", async () => {
    const user = userEvent.setup();
    const shell = await openRunningHome();
    await screen.findByRole("main");
    await user.keyboard("c");
    expect(screen.queryByRole("dialog", { name: /New issue/ })).not.toBeInTheDocument();
    const issue = await screen.findByTestId("new-issue");
    issue.focus();
    await user.keyboard("{ArrowRight}");
    await user.click(await screen.findByTestId("new-issue-team-t2"));
    const dialog = await screen.findByRole("dialog", { name: /New issue/ });
    expect(within(dialog).getByText("OPS")).toBeVisible();
    expect(activeLocation(shell)).toEqual({ kind: "home" });
  });

  it("opens the command menu's New issue over Home with several teams through the New menu", async () => {
    const user = userEvent.setup();
    const shell = await openRunningHome();
    await screen.findByRole("main");
    await user.keyboard("{Control>}k{/Control}");
    await user.click(await screen.findByRole("option", { name: /Create new issue/ }));
    const issue = await screen.findByTestId("new-issue");
    issue.focus();
    await user.keyboard("{ArrowRight}");
    await user.click(await screen.findByTestId("new-issue-team-t1"));
    expect(await screen.findByRole("dialog", { name: /New issue/ })).toBeVisible();
    expect(activeLocation(shell)).toEqual({ kind: "home" });
  });

  it("disables New issue with no team: header, New menu and command menu", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: ["ws", USER_SCOPE],
      cursors: ["ws", USER_SCOPE],
      rows: [ROWS[0]!, ROWS[3]!, ROWS[4]!],
    });
    const shell = await renderShell({ landing: "home", store });
    const main = await screen.findByRole("main");
    expect(within(main).getByRole("button", { name: /New issue/ })).toBeDisabled();
    await user.click(await screen.findByTestId("rail-new"));
    expect(await screen.findByTestId("new-issue")).toHaveAttribute("aria-disabled", "true");
    await user.keyboard("{Escape}");
    await user.keyboard("{Control>}k{/Control}");
    const option = await screen.findByRole("option", { name: /Create new issue/ });
    expect(option).toHaveAttribute("aria-disabled", "true");
    expect(option).toHaveTextContent("Join a team to create issues");
    await user.keyboard("{Escape}");
    await user.keyboard("c");
    expect(await screen.findByTestId("new-issue")).toHaveAttribute("aria-disabled", "true");
    expect(screen.queryByRole("dialog", { name: /New issue/ })).not.toBeInTheDocument();
    expect(activeLocation(shell)).toEqual({ kind: "home" });
  });

  it("opens the Calendar on the running sprint and the team's Sprints when none is running", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS,
        row("sprints", "sp1", "team:t1", {
          teamId: "t1",
          number: 4,
          startsOn: "2000-01-01",
          endsOn: "2099-12-31",
        }),
      ],
    });
    const shell = await renderShell({ landing: "home", store });
    const main = await screen.findByRole("main");
    expect(await within(main).findByText("Sprint 4")).toBeInTheDocument();
    await user.click(within(main).getByRole("button", { name: "Calendar" }));
    await waitFor(() => expect(activeLocation(shell)).toEqual({ kind: "calendar" }));
    const panel = await panelOf("calendar");
    expect(await within(panel).findByRole("button", { name: /Sprint 4/ })).toHaveAttribute(
      "aria-current",
      "page",
    );

    shell.unmount();
    localStorage.clear();
    const shell2 = await openRunningHome();
    const main2 = await screen.findByRole("main");
    await user.click(within(main2).getByRole("button", { name: /Plan a sprint/ }));
    await waitFor(() => expect(activeLocation(shell2)).toEqual({ kind: "sprints", teamId: "t1" }));
  });

  it("lists drafts and notes under Private and opens a note", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS.filter((entry) => entry.table !== "issues"),
        row("notes", "n1", USER_SCOPE, {
          title: "Standup thoughts",
          mode: "quick",
          tags: [],
          createdAt: 1_000,
          updatedAt: 2_000,
        }),
      ],
    });
    const shell = await renderShell({ landing: "home", store });

    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("button", { name: /Standup thoughts/ }));
    await waitFor(() => expect(activeLocation(shell)).toEqual({ kind: "notes", noteId: "n1" }));
  });

  it("creates a quick note with createNote and lists it first in Private", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS,
        row("notes", "n1", USER_SCOPE, {
          title: "Older note",
          mode: "quick",
          tags: [],
          createdAt: 1_000,
          updatedAt: 2_000,
        }),
      ],
    });
    const shell = await renderShell({ landing: "home", store });
    const main = await screen.findByRole("main");
    const field = await within(main).findByRole("textbox", {
      name: "Quick note, only you can see it",
    });
    await user.type(field, "Remember the tray icon{Enter}");
    await waitFor(() =>
      expect(shell.engine.write).toHaveBeenCalledWith(
        expect.objectContaining({ fn: "notes:createNote" }),
      ),
    );
    const list = await screen.findByRole("tabpanel", { name: /Private/ });
    expect(
      await within(list).findByRole("button", { name: /Remember the tray icon/ }),
    ).toBeVisible();
    expect(await within(list).findByRole("button", { name: /Older note/ })).toBeVisible();
    const rows = within(list).getAllByRole("button");
    expect(rows[0]).toHaveTextContent("Remember the tray icon");
    await waitFor(() => expect(field).toHaveValue(""));
  });

  it("keeps the quick note text when saving fails", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({
      landing: "home",
      store: await seedStore({ scopes: SCOPES }),
    });
    vi.mocked(shell.engine.write).mockRejectedValue(new Error("refused"));
    const main = await screen.findByRole("main");
    const field = await within(main).findByRole("textbox", {
      name: "Quick note, only you can see it",
    });
    await user.type(field, "Do not lose this{Enter}");
    await waitFor(() => expect(document.querySelector("[data-sonner-toast]")).not.toBeNull());
    expect(field).toHaveValue("Do not lose this");
  });

  it("starts the record action from the quick note's mic", async () => {
    const user = userEvent.setup();
    const shell = await renderShell({
      landing: "home",
      store: await seedStore({ scopes: SCOPES }),
    });
    const main = await screen.findByRole("main");
    await user.click(within(main).getByRole("button", { name: /Record/ }));
    await waitFor(() =>
      expect(shell.engine.write).toHaveBeenCalledWith(
        expect.objectContaining({ fn: "notes:createNote" }),
      ),
    );
  });

  it("draws placeholders, and no empty state, until the scopes are ready", async () => {
    await renderShell({
      landing: "home",
      store: await seedStore({ scopes: SCOPES, cursors: ["ws"] }),
    });
    const main = await screen.findByRole("main");
    expect(await within(main).findByRole("status", { name: /loading/i })).toHaveAttribute(
      "aria-busy",
      "true",
    );
    expect(within(main).queryByText("No sprint is running.")).toBeNull();
    expect(within(main).queryByText("Nothing waiting on you")).toBeNull();
  });

  it("offers no New issue or Plan a sprint start item without a team", async () => {
    const store = await seedStore({
      scopes: ["ws", USER_SCOPE],
      cursors: ["ws", USER_SCOPE],
      rows: [ROWS[0]!, ROWS[3]!, ROWS[4]!],
    });
    await renderShell({ landing: "home", store });
    const main = await screen.findByRole("main");
    expect(await within(main).findByRole("button", { name: /Write a doc/ })).toBeInTheDocument();
    expect(within(main).queryByRole("button", { name: /Create the first issue/ })).toBeNull();
    expect(within(main).queryByRole("button", { name: /Plan a sprint/ })).toBeNull();
  });

  it("creates a private doc from New doc with the cursor in the title, and reports offline", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async (..._args: unknown[]) => ({ key: "DOC-12" }));
    const shell = await renderShell({
      landing: "home",
      mutation,
      store: await seedStore({ scopes: SCOPES }),
    });
    const main = await screen.findByRole("main");
    await user.click(within(main).getByRole("button", { name: "New doc" }));
    await waitFor(() =>
      expect(
        mutation.mock.calls.some(([ref]) => getFunctionName(ref as never) === "docs:createDoc"),
      ).toBe(true),
    );
    const call = mutation.mock.calls.find(
      ([ref]) => getFunctionName(ref as never) === "docs:createDoc",
    )!;
    expect(call[1]).toMatchObject({ scopeKey: USER_SCOPE, title: "", untitled: true });
    await waitFor(() =>
      expect(activeLocation(shell)).toMatchObject({
        kind: "docs",
        docId: (call[1] as { docId: string }).docId,
        tab: "editor",
      }),
    );
    expect(consumeNewDocFocus((call[1] as { docId: string }).docId)).toBe(true);

    shell.unmount();
    localStorage.clear();
    await renderShell({
      landing: "home",
      status: { state: "offline" },
      store: await seedStore({ scopes: SCOPES }),
    });
    const main2 = await screen.findByRole("main");
    await user.click(within(main2).getByRole("button", { name: "New doc" }));
    expect(
      await screen.findByRole("alertdialog", { name: "The doc was not created" }),
    ).toHaveTextContent("You are offline. Creating and importing docs needs a connection.");
  });

  it("shows the sync state and rejected drawer in the Home header", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ scopes: SCOPES });
    const view = await renderShell({ landing: "home", store });
    const rejected = {
      operationId: "op-1",
      fn: "issues:createIssue",
      args: { workspaceId: "w1", title: "Fix the flaky login test", operationId: "op-1" },
      scopeKey: "team:t1",
      createdAt: 1,
      attempts: 0,
    };
    await view.store.enqueue(rejected);
    await view.store.reject(rejected, "ACCESS_LOST", "You lost access to this scope.", 5);
    view.setStatus({ rejected: 1 });
    const main = await screen.findByRole("main");
    const status = await within(main).findByRole("button", { name: /1 change needs attention/ });
    await user.click(status);
    const drawer = await screen.findByRole("dialog");
    expect(within(drawer).getByText("Create issue")).toBeInTheDocument();
    expect(within(drawer).getByText("You lost access to this team.")).toBeInTheDocument();
  });

  it("shows pins and unpins them in the Pinned tab, and a My active work pin opens Assigned", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS,
        row("memberPrefs", "m1", USER_SCOPE, {
          memberId: "m1",
          pins: [{ kind: "preset", id: "my-active-work" }],
        }),
      ],
    });
    const shell = await renderShell({ landing: "home", store });
    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("tab", { name: /Pinned/ }));
    expect(await within(main).findByRole("button", { name: "My active work" })).toBeVisible();
    await user.click(within(main).getByRole("button", { name: "My active work" }));
    await waitFor(() =>
      expect(activeLocation(shell)).toEqual({ kind: "home", filter: "assigned" }),
    );
    expect(
      await within(await screen.findByRole("main")).findByRole("tab", { name: /Assigned/ }),
    ).toHaveAttribute("aria-selected", "true");

    await user.click(screen.getByRole("tab", { name: /Pinned/ }));
    await user.click(await screen.findByRole("button", { name: "Unpin My active work" }));
    await waitFor(() =>
      expect(
        (shell.engine.write as unknown as { mock: { calls: [unknown][] } }).mock.calls.some(
          ([input]) => (input as { fn?: string }).fn === "memberPrefs:updateMemberPrefs",
        ),
      ).toBe(true),
    );
  });

  it("puts the staged-changes entry first in Private and opens its team's issues", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS,
        row("changesets", "cs1", USER_SCOPE, {
          status: "open",
          source: "app",
          name: "Login fixes",
          updatedAt: 50,
        }),
        row("changesetOps", "op1", USER_SCOPE, {
          changesetId: "cs1",
          seq: 1,
          opType: "update",
          targetKind: "issue",
          targetId: "i2",
          targetScopeKey: "team:t1",
          baseRev: 1,
          createdAt: 50,
          patch: { title: "Write the docs" },
        }),
        row("notes", "n1", USER_SCOPE, {
          title: "Note after draft",
          mode: "quick",
          tags: [],
          createdAt: 1_000,
          updatedAt: 3_000,
        }),
      ],
    });
    const shell = await renderShell({ landing: "home", store });
    const main = await screen.findByRole("main");
    const staged = await within(main).findByRole("button", { name: /Login fixes/ });
    const privatePanel = main.querySelector<HTMLElement>("#home-private-panel")!;
    const rows = within(privatePanel).getAllByRole("button");
    expect(rows[0]).toBe(staged);
    await user.click(staged);
    await waitFor(() =>
      expect(activeLocation(shell)).toMatchObject({ kind: "team-issues", teamId: "t1" }),
    );
  });

  it("shows the unpublished strip on Home and has no publish section there", async () => {
    const store = await seedStore({
      scopes: SCOPES,
      rows: [
        ...ROWS,
        row("docs", "d1", "ws", {
          number: 1,
          title: "Plan Q1",
          status: "published",
          ownerMemberId: "m1",
          tags: [],
        }),
        row("changesets", "cs1", USER_SCOPE, {
          status: "open",
          source: "file",
          name: "DOC-1 Plan Q1",
          updatedAt: Date.now() - 60_000,
        }),
        row("changesetOps", "op1", USER_SCOPE, {
          changesetId: "cs1",
          seq: 1,
          opType: "update",
          targetKind: "doc",
          targetId: "d1",
          targetScopeKey: "ws",
          baseRev: 1,
          createdAt: Date.now() - 60_000,
          patch: {
            contentJson: JSON.stringify({ type: "doc", content: [] }),
            baseContentJson: JSON.stringify({ type: "doc", content: [] }),
          },
        }),
      ],
    });
    await renderShell({ landing: "home", store });
    expect(
      await screen.findByRole("complementary", { name: "Unpublished changes" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Don't forget to publish" })).toBeNull();
  });
});

describe("Take on the desktop Home", () => {
  const takeMutation = () => {
    const mutation = vi.fn(async (ref: unknown) => {
      if (getFunctionName(ref as never) === "issues:takeIssue") return { taken: true };
      return {};
    });
    return mutation;
  };

  it("is disabled offline with the reason", async () => {
    const user = userEvent.setup();
    const mutation = takeMutation();
    await renderShell({
      landing: "home",
      mutation,
      status: { state: "offline" },
      store: await seedStore({ scopes: SCOPES, rows: [...ROWS, MY_TEAM] }),
    });
    const main = await screen.findByRole("main");
    const take = await within(main).findByRole("button", { name: "Take RUM-8" });
    expect(take).toBeDisabled();
    expect(take).toHaveAttribute("title", "This needs a connection.");
    expect(within(main).getAllByText("This needs a connection.").length).toBeGreaterThan(0);
    await user.click(take);
    expect(mutation).not.toHaveBeenCalled();
  });

  it("shows the issue in Today at once, highlighted, with Undo that restores it", async () => {
    const user = userEvent.setup();
    const mutation = takeMutation();
    const store = await seedStore({ scopes: SCOPES, rows: [...ROWS, MY_TEAM] });
    const shell = await renderShell({ landing: "home", mutation, store });
    const main = await screen.findByRole("main");
    const take = await within(main).findByRole("button", { name: "Take RUM-8" });
    await user.click(take);

    const todayPanel = await within(main).findByRole("tabpanel", { name: /Today/ });
    expect(await within(todayPanel).findByRole("button", { name: "Write the docs" })).toBeVisible();
    expect(await screen.findByText("Took RUM-8")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Undo" })).toBeInTheDocument();
    expect(mutation).toHaveBeenCalledWith(
      api.issues.takeIssue,
      expect.objectContaining({ issueId: "i2" }),
    );

    await user.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() =>
      expect(
        (shell.engine.write as unknown as { mock: { calls: [unknown][] } }).mock.calls.some(
          ([input]) => (input as { fn?: string }).fn === "issues:updateIssue",
        ),
      ).toBe(true),
    );
    const update = (
      shell.engine.write as unknown as {
        mock: { calls: [{ fn: string; args: { patch: Record<string, unknown> } }][] };
      }
    ).mock.calls.find(([input]) => input.fn === "issues:updateIssue")![0];
    expect(update.args.patch).toEqual({ assigneeMemberId: null, sprintId: null });
    await waitFor(() =>
      expect(within(main).getByRole("button", { name: "Take RUM-8" })).toBeVisible(),
    );
    expect(within(todayPanel).queryByRole("button", { name: "Write the docs" })).toBeNull();
  });

  it("does not send Undo when someone else took the issue in the meantime", async () => {
    const user = userEvent.setup();
    const mutation = takeMutation();
    const store = await seedStore({ scopes: SCOPES, rows: [...ROWS, MY_TEAM] });
    const shell = await renderShell({ landing: "home", mutation, store });
    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("button", { name: "Take RUM-8" }));
    await screen.findByText("Took RUM-8");
    const rowNow = await store.getRow("issues", "i2");
    await store.applyBatch({
      upserts: [{ ...rowNow!, data: { ...rowNow!.data, assigneeMemberId: "m2" } }],
      deletes: [],
    });
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await act(async () => {
      await Promise.resolve();
    });
    const panel = await within(main).findByRole("tabpanel", { name: /Today/ });
    expect(within(panel).queryByRole("button", { name: "Write the docs" })).toBeNull();
    expect(
      (shell.engine.write as unknown as { mock: { calls: [unknown][] } }).mock.calls.some(
        ([input]) => (input as { fn?: string }).fn === "issues:updateIssue",
      ),
    ).toBe(false);
  });

  it("restores the row and shows who has it when the Take is lost", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async (ref: unknown) => {
      if (getFunctionName(ref as never) === "issues:takeIssue") {
        return { taken: false, assigneeMemberId: "m2" };
      }
      return {};
    });
    await renderShell({
      landing: "home",
      mutation,
      store: await seedStore({ scopes: SCOPES, rows: [...ROWS, MY_TEAM] }),
    });
    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("button", { name: "Take RUM-8" }));
    expect(await within(main).findByText("Grace Hopper has it")).toBeInTheDocument();
    expect(within(main).queryByRole("button", { name: "Take RUM-8" })).toBeNull();
    const todayPanel = await within(main).findByRole("tabpanel", { name: /Today/ });
    expect(within(todayPanel).queryByRole("button", { name: "Write the docs" })).toBeNull();
    await waitFor(() => expect(screen.queryByText("Took RUM-8")).toBeNull());
  });

  const updateCalls = (shell: Awaited<ReturnType<typeof renderShell>>) =>
    (
      shell.engine.write as unknown as {
        mock: { calls: [{ fn: string; args: { patch: Record<string, unknown> } }][] };
      }
    ).mock.calls.filter(([input]) => input.fn === "issues:updateIssue");

  const assignInReplica = async (
    shell: Awaited<ReturnType<typeof renderShell>>,
    store: Awaited<ReturnType<typeof seedStore>>,
    assigneeMemberId: string | null,
  ) => {
    const current = (await store.getRow("issues", "i2"))!;
    await store.applyBatch({
      upserts: [{ ...current, data: { ...current.data, assigneeMemberId } }],
      deletes: [],
    });
    await act(async () => shell.setStatus({}));
  };

  const deferredTake = () => {
    let resolve!: (value: unknown) => void;
    const mutation = vi.fn((ref: unknown) => {
      if (getFunctionName(ref as never) !== "issues:takeIssue") return Promise.resolve({});
      return new Promise((done) => {
        resolve = done;
      });
    });
    return { mutation, resolve: (value: unknown) => act(async () => resolve(value)) };
  };

  it("drops a taken row once the replica says someone else holds the issue", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ scopes: SCOPES, rows: [...ROWS, MY_TEAM] });
    const shell = await renderShell({ landing: "home", mutation: takeMutation(), store });
    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("button", { name: "Take RUM-8" }));
    const todayPanel = await within(main).findByRole("tabpanel", { name: /Today/ });
    expect(await within(todayPanel).findByRole("button", { name: "Write the docs" })).toBeVisible();

    await assignInReplica(shell, store, "m2");
    await waitFor(() =>
      expect(within(todayPanel).queryByRole("button", { name: "Write the docs" })).toBeNull(),
    );

    await assignInReplica(shell, store, null);
    expect(await within(main).findByRole("button", { name: "Take RUM-8" })).toBeEnabled();
  });

  it("releases the issue when Undo is pressed before the Take answers", async () => {
    const user = userEvent.setup();
    const { mutation, resolve } = deferredTake();
    const shell = await renderShell({
      landing: "home",
      mutation,
      store: await seedStore({ scopes: SCOPES, rows: [...ROWS, MY_TEAM] }),
    });
    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("button", { name: "Take RUM-8" }));
    await user.click(await screen.findByRole("button", { name: "Undo" }));
    const todayPanel = await within(main).findByRole("tabpanel", { name: /Today/ });
    expect(within(todayPanel).queryByRole("button", { name: "Write the docs" })).toBeNull();
    expect(updateCalls(shell)).toHaveLength(0);

    await resolve({ taken: true });
    await waitFor(() => expect(updateCalls(shell)).toHaveLength(1));
    expect(updateCalls(shell)[0]![0].args.patch).toEqual({
      assigneeMemberId: null,
      sprintId: null,
    });
    expect(within(todayPanel).queryByRole("button", { name: "Write the docs" })).toBeNull();
  });

  it("keeps who has it after the replica syncs the winner", async () => {
    const user = userEvent.setup();
    const { mutation, resolve } = deferredTake();
    const store = await seedStore({ scopes: SCOPES, rows: [...ROWS, MY_TEAM] });
    const shell = await renderShell({ landing: "home", mutation, store });
    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("button", { name: "Take RUM-8" }));
    await assignInReplica(shell, store, "m2");
    await resolve({ taken: false, assigneeMemberId: "m2" });
    expect(await within(main).findByText("Grace Hopper has it")).toBeInTheDocument();
  });

  it("keeps an in-flight Take and its Undo across a Home rail click", async () => {
    const user = userEvent.setup();
    const { mutation, resolve } = deferredTake();
    const shell = await renderShell({
      landing: "home",
      mutation,
      store: await seedStore({ scopes: SCOPES, rows: [...ROWS, MY_TEAM] }),
    });
    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("button", { name: "Take RUM-8" }));
    await user.click(within(main).getByRole("tab", { name: /Assigned/ }));
    await user.click(await railButton("home"));
    await waitFor(() =>
      expect(within(main).getByRole("tab", { name: /Today/ })).toHaveAttribute(
        "aria-selected",
        "true",
      ),
    );
    expect(within(main).getByRole("button", { name: "Take RUM-8" })).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    await resolve({ taken: true });
    await waitFor(() => expect(updateCalls(shell)).toHaveLength(1));
  });

  it("shows a pending state while the take stays pending and appears in Today at once", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn((ref: unknown) => {
      if (getFunctionName(ref as never) === "issues:takeIssue") return new Promise(() => {});
      return Promise.resolve({});
    });
    await renderShell({
      landing: "home",
      mutation,
      store: await seedStore({ scopes: SCOPES, rows: [...ROWS, MY_TEAM] }),
    });
    const main = await screen.findByRole("main");
    await user.click(await within(main).findByRole("button", { name: "Take RUM-8" }));
    const pendingButton = await within(main).findByRole("button", { name: "Take RUM-8" });
    expect(pendingButton).toBeDisabled();
    expect(pendingButton).toHaveAttribute("aria-busy", "true");
    expect(pendingButton).toHaveTextContent("Taking…");
    const todayPanel = await within(main).findByRole("tabpanel", { name: /Today/ });
    expect(await within(todayPanel).findByRole("button", { name: "Write the docs" })).toBeVisible();
  });
});
