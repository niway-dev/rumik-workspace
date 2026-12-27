import { fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ROWS, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

type WriteCall = { fn: string; args: Record<string, unknown> };
const writes = (engine: unknown): WriteCall[] =>
  (engine as { write: { mock: { calls: [WriteCall][] } } }).write.mock.calls.map(([call]) => call);

const openRowMenu = async (title: string) => {
  fireEvent.contextMenu(await screen.findByText(title));
  return screen.findByRole("menu");
};

const openSubmenu = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
  const trigger = await screen.findByRole("menuitem", { name });
  trigger.focus();
  await user.keyboard("{ArrowRight}");
};

describe.each(["list", "board"] as const)("right-click menu on the desktop %s", (layout) => {
  const open = (store?: Awaited<ReturnType<typeof seedStore>>) =>
    renderShell({
      ...(store === undefined ? {} : { store }),
      landing: {
        location: { kind: "team-issues", teamId: "t1", layout, peekIssueId: null },
      },
    });

  it("offers the properties, Copy, Move to team, Archive and Delete, and archives the clicked issue", async () => {
    const user = userEvent.setup();
    const { engine } = await open();

    const menu = await openRowMenu("Write the docs");
    expect(
      screen
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("aria-label") ?? item.textContent),
    ).toEqual([
      "Status",
      "Priority",
      "Assignee",
      "Labels",
      "Copy",
      "Move to team",
      "Archive issue",
      "Delete issue",
    ]);
    expect(menu).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Archive issue" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:archiveIssue",
      args: { issueId: "i2" },
    });
  });

  it("puts Copy ID and Copy branch name in Copy, and the teams in Move to team", async () => {
    const user = userEvent.setup();
    await open();

    await openRowMenu("Write the docs");
    await openSubmenu(user, "Copy");
    expect(await screen.findByRole("menuitem", { name: "Copy ID" })).toBeVisible();
    expect(screen.getByRole("menuitem", { name: "Copy branch name" })).toBeVisible();
    await user.keyboard("{Escape}");
    await user.keyboard("{Escape}");
    await openRowMenu("Write the docs");
    await openSubmenu(user, "Move to team");
    expect(await screen.findByRole("menuitem", { name: "Operations (OPS)" })).toBeVisible();
  });

  it("copies the ID of the clicked issue and says so in a toast", async () => {
    const user = userEvent.setup();
    await open();

    await openRowMenu("Write the docs");
    await openSubmenu(user, "Copy");
    await user.click(await screen.findByRole("menuitem", { name: "Copy ID" }));

    expect(await screen.findByText("Copied RUM-8")).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe("RUM-8");
  });

  it("changes Status from the property submenu, keeping a rank on the board", async () => {
    const user = userEvent.setup();
    const { engine } = await open();
    await openRowMenu("Write the docs");
    await openSubmenu(user, "Status");
    if (layout === "board") {
      expect(await screen.findByRole("menuitem", { name: "Top of this column" })).toBeVisible();
    }
    await user.click(await screen.findByRole("menuitemradio", { name: "Done" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({ fn: "issues:updateIssue" });
    expect(writes(engine)[0]!.args.patch).toMatchObject({ statusId: "s-done" });
    if (layout === "board") {
      expect(typeof (writes(engine)[0]!.args.patch as { sortKey?: unknown }).sortKey).toBe(
        "string",
      );
    }
  });

  it("changes Priority and Assignee from the property submenus", async () => {
    const user = userEvent.setup();
    const { engine } = await open();
    await openRowMenu("Write the docs");
    await openSubmenu(user, "Priority");
    await user.click(await screen.findByRole("menuitemradio", { name: "High" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]!.args.patch).toEqual({ priority: 2 });

    await openRowMenu("Write the docs");
    await openSubmenu(user, "Assignee");
    await user.click(await screen.findByRole("menuitemradio", { name: "Grace Hopper" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(2));
    expect(writes(engine)[1]!.args.patch).toEqual({ assigneeMemberId: "m2" });
  });
});

describe("row menu labels and failures on the desktop", () => {
  const labelled = async () =>
    seedStore({
      scopes: ["ws", "team:t1", "team:t2"],
      rows: [
        ...ROWS,
        row("labels", "l2", "ws", { name: "Docs", color: "#3e63dd" }),
        ...ROWS.filter((entry) => entry.id === "i2").map((entry) => ({
          ...entry,
          data: { ...entry.data, labelIds: ["l9"] },
        })),
      ],
    });

  it("toggles labels with checks, keeps an unlisted label and both quick toggles", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({
      store: await labelled(),
      landing: {
        location: { kind: "team-issues", teamId: "t1", layout: "list", peekIssueId: null },
      },
    });
    const original = vi.mocked(engine.write).getMockImplementation()!;
    let releaseFirst = async () => {};
    vi.mocked(engine.write).mockImplementationOnce(
      (input) =>
        new Promise<void>((resolve) => {
          releaseFirst = async () => {
            await original(input);
            resolve();
          };
        }),
    );

    await openRowMenu("Write the docs");
    await openSubmenu(user, "Labels");
    expect(await screen.findByRole("menuitemcheckbox", { name: "Bug" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Docs" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Bug" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(2));

    expect(writes(engine)[0]!.args.patch).toEqual({ labelIds: ["l9", "l2"] });
    expect(writes(engine)[1]!.args.patch).toEqual({ labelIds: ["l9", "l1", "l2"] });
    await releaseFirst();
  });

  it("shows a failed property save in a toast", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    vi.mocked(engine.write).mockRejectedValueOnce(new Error("disk full"));
    await openRowMenu("Write the docs");
    await openSubmenu(user, "Priority");
    await user.click(await screen.findByRole("menuitemradio", { name: "High" }));
    expect(await screen.findByText("Could not save the change.")).toBeInTheDocument();
  });

  it("edits an unsynced issue live while Draft mode is off", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    await openRowMenu("Offline draft login");
    await openSubmenu(user, "Priority");
    await user.click(await screen.findByRole("menuitemradio", { name: "High" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i4", patch: { priority: 2 } },
    });
  });

  it("refuses property edits on an unsynced issue in Draft mode with the reason", async () => {
    const USER_SCOPE = "user:m1";
    const store = await seedStore({ scopes: ["ws", "team:t1", "team:t2", USER_SCOPE] });
    await renderShell({ store });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("switch", { name: "My drafts" }));
    await openRowMenu("Offline draft login");
    for (const name of ["Status", "Priority", "Assignee", "Labels"]) {
      const item = await screen.findByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription("This issue is still syncing.");
    }
  });

  it("marks the drafted property value in the row menu", async () => {
    const USER_SCOPE = "user:m1";
    const store = await seedStore({
      scopes: ["ws", "team:t1", "team:t2", USER_SCOPE],
      rows: [
        ...ROWS,
        row("changesets", "c1", USER_SCOPE, {
          status: "open",
          name: "Draft",
          ownerMemberId: "m1",
          opCount: 1,
          updatedAt: 10,
        }),
        row("changesetOps", "o1", USER_SCOPE, {
          changesetId: "c1",
          seq: 1,
          opType: "update",
          targetKind: "issue",
          targetId: "i2",
          targetScopeKey: "team:t1",
          baseRev: 1,
          patch: { priority: 2 },
        }),
      ],
    });
    await renderShell({ store });
    const user = userEvent.setup();
    await openRowMenu("Write the docs");
    await openSubmenu(user, "Priority");
    expect(await screen.findByRole("menuitemradio", { name: "High" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("menuitemradio", { name: "No priority" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("renders the property menus and refusal in Spanish", async () => {
    const USER_SCOPE = "user:m1";
    const store = await seedStore({ scopes: ["ws", "team:t1", "team:t2", USER_SCOPE] });
    await renderShell({ store, locale: "es" });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("switch", { name: "Mis borradores" }));
    await openRowMenu("Offline draft login");
    for (const name of ["Estado", "Prioridad", "Responsable", "Etiquetas"]) {
      const item = await screen.findByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription("Esta incidencia aún se está sincronizando.");
    }
  });

  it("disables the properties with the draft reason for a draft-created card", async () => {
    const USER_SCOPE = "user:m1";
    const store = await seedStore({
      scopes: ["ws", "team:t1", "team:t2", USER_SCOPE],
      rows: [
        ...ROWS,
        row("changesets", "c1", USER_SCOPE, {
          status: "open",
          name: "Draft",
          ownerMemberId: "m1",
          opCount: 1,
          updatedAt: 10,
        }),
        row("changesetOps", "o1", USER_SCOPE, {
          changesetId: "c1",
          seq: 1,
          opType: "create",
          targetKind: "issue",
          targetId: "d1",
          targetScopeKey: "team:t1",
          patch: { issueId: "d1", teamId: "t1", title: "Plan the migration", statusId: "s-todo" },
        }),
      ],
    });
    await renderShell({ store });
    fireEvent.contextMenu(await screen.findByText("Plan the migration"));
    for (const name of ["Status", "Priority", "Assignee", "Labels"]) {
      const item = await screen.findByRole("menuitem", { name });
      expect(item).toHaveAttribute("aria-disabled", "true");
      expect(item).toHaveAccessibleDescription(
        "This card is only in your private draft. Publish the draft to edit it.",
      );
    }
    expect(await screen.findByRole("menuitem", { name: "Status" })).toBeVisible();
  });
});
