import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expectNoAxeViolations } from "@rumik/web-ui/testing";
import { getFunctionName } from "convex/server";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { ROWS, WORKSPACE_ID, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

type WriteCall = { fn: string; args: Record<string, unknown>; scopeKey: string };
const writes = (engine: unknown): WriteCall[] =>
  (engine as { write: { mock: { calls: [WriteCall][] } } }).write.mock.calls.map(([call]) => call);

const CREATE_PROJECT = getFunctionName(api.projects.createProject);
const CREATE_LABEL = getFunctionName(api.labels.createLabel);

const openPeek = async (user: ReturnType<typeof userEvent.setup>, title = "Fix login redirect") => {
  await user.click(await screen.findByRole("button", { name: title }));
  return screen.findByRole("complementary", { name: "Issue peek" });
};

const stepper = (peek: HTMLElement) => within(peek).getByLabelText("Position in the list");
const titleOf = (peek: HTMLElement) => within(peek).getByRole("textbox", { name: "Title" });
/** The search field of the open picker popup, which mounts after the click. */
const pickerSearch = () => screen.findByRole("combobox", { name: /^Search / });

describe("the desktop peek's position and steps", () => {
  it("has no axe violations", async () => {
    const user = userEvent.setup();
    await renderShell();
    await openPeek(user);
    await expectNoAxeViolations(document.body);
  });

  it("shows n / m for the listed issue and steps with the buttons and J / K", async () => {
    const user = userEvent.setup();
    await renderShell();
    const peek = await openPeek(user);

    expect(stepper(peek)).toHaveTextContent("1 / 3");
    expect(within(peek).getByRole("button", { name: "Previous issue" })).toBeDisabled();

    await user.click(within(peek).getByRole("button", { name: "Next issue" }));
    const second = await screen.findByRole("complementary", { name: "Issue peek" });
    await waitFor(() => expect(stepper(second)).toHaveTextContent("2 / 3"));
    expect(titleOf(second)).toHaveValue("Write the docs");

    await user.click(within(second).getByRole("button", { name: "Next issue" }));
    const third = await screen.findByRole("complementary", { name: "Issue peek" });
    await waitFor(() => expect(stepper(third)).toHaveTextContent("3 / 3"));
    expect(within(third).getByRole("button", { name: "Next issue" })).toBeDisabled();

    await user.keyboard("k");
    await waitFor(() =>
      expect(stepper(screen.getByRole("complementary", { name: "Issue peek" }))).toHaveTextContent(
        "2 / 3",
      ),
    );

    await user.keyboard("k");
    await waitFor(() =>
      expect(titleOf(screen.getByRole("complementary", { name: "Issue peek" }))).toHaveValue(
        "Fix login redirect",
      ),
    );
    expect(stepper(screen.getByRole("complementary", { name: "Issue peek" }))).toHaveTextContent(
      "1 / 3",
    );
  });

  it("types J into a focused field instead of stepping", async () => {
    const user = userEvent.setup();
    await renderShell();
    const peek = await openPeek(user);
    await user.click(titleOf(peek));
    await user.keyboard("j");
    const current = screen.getByRole("complementary", { name: "Issue peek" });
    expect(titleOf(current)).toHaveValue("Fix login redirectj");
    expect(stepper(current)).toHaveTextContent("1 / 3");
  });
});

describe("the desktop peek's sub-issues", () => {
  it("does not step with J or K while a search is shown, since the list is hidden", async () => {
    const user = userEvent.setup();
    await renderShell();
    const peek = await openPeek(user);
    expect(stepper(peek)).toHaveTextContent("1 / 3");

    await user.type(screen.getByLabelText("Search issues"), "docs");
    await screen.findByText("Write the docs");
    act(() => (document.activeElement as HTMLElement | null)?.blur());

    await user.keyboard("j");
    expect(titleOf(screen.getByRole("complementary", { name: "Issue peek" }))).toHaveValue(
      "Fix login redirect",
    );
  });

  it("lists the children of the peeked issue and opens one in the peek", async () => {
    const user = userEvent.setup();
    const child = row("issues", "i6", "team:t1", {
      teamId: "t1",
      title: "Child task",
      number: 11,
      statusId: "s-todo",
      parentIssueId: "i1",
      sortKey: "a9",
    });
    const store = await seedStore({ rows: [...ROWS, child] });
    await renderShell({ store });
    const peek = await openPeek(user);

    const section = within(peek).getByRole("region", { name: "Sub-issues" });
    expect(within(section).getByRole("button", { name: /Child task/ })).toBeInTheDocument();

    await user.click(within(section).getByRole("button", { name: /Child task/ }));
    const opened = await screen.findByRole("complementary", { name: "Issue peek" });
    await waitFor(() => expect(titleOf(opened)).toHaveValue("Child task"));
  });

  it("orders the children by fractional sort key code units, not locale", async () => {
    const user = userEvent.setup();
    const child = (id: string, title: string, sortKey: string) =>
      row("issues", id, "team:t1", {
        teamId: "t1",
        title,
        number: 11,
        statusId: "s-todo",
        parentIssueId: "i1",
        sortKey,
      });
    const store = await seedStore({
      rows: [...ROWS, child("i6", "Zed child", "Zz"), child("i7", "Alpha child", "a0")],
    });
    await renderShell({ store });
    const peek = await openPeek(user);

    const section = within(peek).getByRole("region", { name: "Sub-issues" });
    const buttons = within(section)
      .getAllByRole("button")
      .map((button) => button.textContent ?? "");
    expect(buttons.findIndex((text) => text.includes("Zed child"))).toBeLessThan(
      buttons.findIndex((text) => text.includes("Alpha child")),
    );
  });
});

describe("creating a project or a label from the desktop peek", () => {
  it("creates a project through the Convex mutation and selects the id it returns", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ projectId: "p9" }));
    const { engine } = await renderShell({ mutation });
    const peek = await openPeek(user);

    await user.click(within(peek).getByRole("combobox", { name: "Project: No project" }));
    await user.type(await pickerSearch(), "Fresh");
    await user.click(await screen.findByRole("option", { name: 'Create "Fresh"' }));

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = mutation.mock.calls[0] as unknown as [never, Record<string, unknown>];
    expect(getFunctionName(ref)).toBe(CREATE_PROJECT);
    expect(args).toEqual({
      workspaceId: WORKSPACE_ID,
      operationId: expect.any(String),
      scopeKey: "team:t1",
      name: "Fresh",
    });
    // The replica does not hold p9 yet: the picker keeps the option it created.
    await waitFor(() =>
      expect(within(peek).getByRole("combobox", { name: "Project: Fresh" })).toBeInTheDocument(),
    );
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i1", patch: { projectId: "p9" } },
    });
  });

  it("creates a label and adds it to the picked labels", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ labelId: "l9" }));
    await renderShell({ mutation });
    const peek = await openPeek(user);

    await user.click(within(peek).getByRole("combobox", { name: /^Labels: Bug/ }));
    await user.type(await pickerSearch(), "Fresh");
    await user.click(await screen.findByRole("option", { name: 'Create "Fresh"' }));

    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    const [ref, args] = mutation.mock.calls[0] as unknown as [never, Record<string, unknown>];
    expect(getFunctionName(ref)).toBe(CREATE_LABEL);
    expect(args).toMatchObject({ workspaceId: WORKSPACE_ID, scopeKey: "team:t1", name: "Fresh" });
    await waitFor(() =>
      expect(
        within(peek).getByRole("combobox", { name: /^Labels: Bug, Fresh/ }),
      ).toBeInTheDocument(),
    );
  });

  it("stops listing a label created here once the replica holds it archived", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ labelId: "l9" }));
    const { store, refresh } = await renderShell({ mutation });
    const peek = await openPeek(user);

    await user.click(within(peek).getByRole("combobox", { name: /^Labels: Bug/ }));
    await user.type(await pickerSearch(), "Fresh");
    await user.click(await screen.findByRole("option", { name: 'Create "Fresh"' }));
    await waitFor(() => expect(mutation).toHaveBeenCalledTimes(1));
    await user.keyboard("{Escape}");

    await store.applyBatch({
      upserts: [row("labels", "l9", "team:t1", { name: "Fresh", color: "#6b7280", archivedAt: 9 })],
      deletes: [],
    });
    await refresh();

    // A reopened peek mounts its pickers afresh: the archived label is not offered again.
    await user.click(within(peek).getByRole("button", { name: "Close peek" }));
    const reopened = await openPeek(user);
    await user.click(within(reopened).getByRole("combobox", { name: /^Labels:/ }));
    await user.type(await pickerSearch(), "Fresh");
    await screen.findByRole("option", { name: 'Create "Fresh"' });
    expect(screen.queryByRole("option", { name: "Fresh" })).not.toBeInTheDocument();
  });

  it("shows Needs a connection on the create row offline and sends nothing", async () => {
    const user = userEvent.setup();
    const mutation = vi.fn(async () => ({ projectId: "p9" }));
    await renderShell({ mutation, status: { state: "offline" } });
    const peek = await openPeek(user);

    await user.click(within(peek).getByRole("combobox", { name: "Project: No project" }));
    await user.type(await pickerSearch(), "Fresh");
    const createRow = await screen.findByRole("option", { name: /Create "Fresh"/ });
    expect(createRow).toHaveTextContent("Needs a connection");
    expect(createRow).toHaveAttribute("aria-disabled", "true");
    fireEvent.keyDown(createRow, { key: "Enter" });
    expect(mutation).not.toHaveBeenCalled();
  });
});

describe("the desktop peek's copy link", () => {
  it("copies the web address of the issue in its team's list", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: ROWS.map((entry) =>
        entry.table === "workspaces"
          ? row("workspaces", WORKSPACE_ID, "ws", {
              name: "Acme",
              issuePrefix: "RUM",
              slug: "acme",
            })
          : entry,
      ),
    });
    await renderShell({ store });
    const peek = await openPeek(user);

    await user.click(within(peek).getByRole("button", { name: "Copy link" }));
    await waitFor(() => expect(within(peek).getByRole("status")).toHaveTextContent("Link copied"));
    expect(await navigator.clipboard.readText()).toMatch(
      /\/w\/acme\/team\/ENG\/issues\?peek=RUM-7$/,
    );
  });
});
