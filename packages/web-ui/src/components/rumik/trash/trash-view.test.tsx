import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { TrashItem, TrashOutcome } from "@rumik/domain/scope";
import { DEFAULT_TRASH_COPY, TRASH_PAGE_SIZE, TrashView, type TrashViewProps } from "./trash-view";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;

const item = (id: string, overrides: Partial<TrashItem> = {}): TrashItem => ({
  kind: "issue",
  id,
  key: `RUM-${id}`,
  title: `Title ${id}`,
  where: "Core",
  scopeKey: "team:a",
  private: false,
  archivedAt: NOW - 3 * DAY,
  deletedAt: NOW - 3 * DAY,
  writable: true,
  purgeable: false,
  ...overrides,
});

const archived = (id: string, overrides: Partial<TrashItem> = {}) => {
  const { deletedAt: _deletedAt, ...rest } = item(id, overrides);
  return rest;
};

const ok = async (items: TrashItem[]): Promise<TrashOutcome> => ({
  done: items.length,
  failures: [],
});

function setup(items: TrashItem[] | undefined, props: Partial<TrashViewProps> = {}) {
  const onRestore = vi.fn(props.onRestore ?? ok);
  const onDelete = vi.fn(props.onDelete ?? ok);
  const onPurge = vi.fn(props.onPurge ?? ok);
  render(
    <TrashView
      items={items}
      complete
      now={NOW}
      {...props}
      onRestore={onRestore}
      onDelete={onDelete}
      onPurge={onPurge}
    />,
  );
  return { onRestore, onDelete, onPurge };
}

const rows = () => screen.queryAllByRole("listitem").map((row) => row.getAttribute("aria-label"));
const row = (label: string) => within(screen.getByRole("listitem", { name: label }));
const openTab = (name: RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const click = async (element: HTMLElement) => {
  await act(async () => {
    fireEvent.click(element);
  });
};

describe("TrashView", () => {
  it("splits deleted from archived, newest first, and filters by type", () => {
    setup([
      item("1", { deletedAt: NOW - 9 * DAY }),
      item("2", { kind: "doc", deletedAt: NOW - DAY }),
      archived("3"),
    ]);

    expect(rows()).toEqual(["RUM-2 Title 2", "RUM-1 Title 1"]);
    fireEvent.change(screen.getByRole("combobox", { name: "Filter by type" }), {
      target: { value: "issue" },
    });
    expect(rows()).toEqual(["RUM-1 Title 1"]);
    openTab(/^Archived 1$/);
    expect(rows()).toEqual(["RUM-3 Title 3"]);
  });

  it("counts the days since deletion and the days left, and marks private items", () => {
    setup([
      item("1"),
      item("2", { deletedAt: NOW - 45 * DAY, private: true }),
      archived("3", { archivedAt: NOW - DAY }),
    ]);

    expect(row("RUM-1 Title 1").getByText("Deleted 3 days ago · 27 days left")).toBeTruthy();
    expect(row("RUM-2 Title 2").getByText("Deleted 45 days ago · 0 days left")).toBeTruthy();
    expect(row("RUM-2 Title 2").getByText("Private")).toBeTruthy();
    expect(row("RUM-1 Title 1").queryByText("Private")).toBeNull();
    openTab(/^Archived/);
    expect(row("RUM-3 Title 3").getByText("Archived 1 day ago")).toBeTruthy();
  });

  it("offers Restore in the Trash, and Restore and Delete on archived items", async () => {
    const h = setup([item("1"), archived("2")]);
    expect(screen.queryByRole("button", { name: "Delete" })).toBeNull();

    openTab(/^Archived/);
    await click(row("RUM-2 Title 2").getByRole("button", { name: "Delete" }));

    expect(h.onDelete.mock.calls[0]![0].map((target) => target.id)).toEqual(["2"]);
  });

  it("restores the selection and keeps the refused rows selected, naming them", async () => {
    const onRestore = async (): Promise<TrashOutcome> => ({
      done: 1,
      failures: [{ kind: "issue", id: "2", label: "RUM-2 Title 2", reason: "Not allowed" }],
    });
    const h = setup([item("1"), item("2")], { onRestore });

    await click(screen.getByRole("checkbox", { name: "Select all shown" }));
    expect(screen.getByText("2 selected")).toBeTruthy();
    await click(screen.getAllByRole("button", { name: "Restore" })[0]!);

    expect(h.onRestore.mock.calls[0]![0]).toHaveLength(2);
    expect(screen.getByRole("alert").textContent).toContain("Could not restore 1 item:");
    expect(screen.getByRole("alert").textContent).toContain("RUM-2 Title 2: Not allowed");
    expect(screen.getByText("1 selected")).toBeTruthy();
  });

  it("keeps the rest of the selection when one row is restored on its own", async () => {
    const { onRestore } = setup([item("1"), item("2"), item("3")]);
    await click(screen.getByRole("checkbox", { name: "Select RUM-1 Title 1" }));
    await click(screen.getByRole("checkbox", { name: "Select RUM-2 Title 2" }));

    await click(row("RUM-3 Title 3").getByRole("button", { name: "Restore" }));

    expect(onRestore.mock.calls[0]![0].map((target) => target.id)).toEqual(["3"]);
    expect(screen.getByText("2 selected")).toBeTruthy();
  });

  it("disables what a read-only item offers and says why", () => {
    setup([item("1", { writable: false })]);
    const scoped = row("RUM-1 Title 1");

    expect(scoped.getByRole("button", { name: "Restore" }).hasAttribute("disabled")).toBe(true);
    expect(scoped.getByText("Read only: you are not in this team.")).toBeTruthy();
    expect(
      screen.getByRole("checkbox", { name: "Select all shown" }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("opens no editor: a row offers Restore instead", async () => {
    const h = setup([item("1")]);

    fireEvent.click(screen.getByRole("button", { name: "Title 1" }));
    expect(screen.getByText("An item in the Trash has no editor.")).toBeTruthy();
    await click(screen.getByRole("button", { name: "Restore to open it" }));

    expect(h.onRestore).toHaveBeenCalledTimes(1);
  });

  it("says it is loading until the replica answers", () => {
    setup(undefined);
    expect(screen.getByText("Loading…")).toBeTruthy();
  });

  it("says each tab is empty, and that the list may be incomplete", () => {
    setup([], { complete: false });
    expect(screen.getByText("The Trash is empty.")).toBeTruthy();
    expect(screen.getByText("Still downloading. The list may be incomplete.")).toBeTruthy();
    openTab(/^Archived/);
    expect(screen.getByText("Nothing is archived.")).toBeTruthy();
  });

  it("pages a long list", () => {
    setup(Array.from({ length: TRASH_PAGE_SIZE + 3 }, (_, index) => item(String(index))));

    expect(rows()).toHaveLength(TRASH_PAGE_SIZE);
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(rows()).toHaveLength(TRASH_PAGE_SIZE + 3);
  });
});

describe("TrashView Delete now", () => {
  const deletable = (id: string, overrides: Partial<TrashItem> = {}) =>
    item(id, { purgeable: true, ...overrides });
  const button = (label: string) => row(label).queryByRole("button", { name: "Delete now" });
  const dialog = () => screen.queryByRole("alertdialog");
  const confirm = () => screen.getByRole("button", { name: "Delete permanently" });

  it("is offered only for what the member may delete, and only in Trash", () => {
    setup([
      deletable("1", { title: "Mine" }),
      item("2", { title: "Not mine" }),
      { ...archived("3", { title: "Old" }), purgeable: false },
    ]);

    expect(button("RUM-1 Mine")).not.toBeNull();
    expect(button("RUM-2 Not mine")).toBeNull();
    openTab(/Archived/);
    expect(button("RUM-3 Old")).toBeNull();
  });

  it("names the item, says it cannot be undone, and deletes nothing until confirmed", async () => {
    const { onPurge } = setup([deletable("1", { title: "Mine" })]);
    await click(button("RUM-1 Mine")!);

    const alert = screen.getByRole("alertdialog", { name: "Delete “RUM-1 Mine” permanently?" });
    expect(alert.textContent).toContain("This cannot be undone.");
    expect(onPurge).not.toHaveBeenCalled();
    await click(screen.getByRole("button", { name: "Cancel" }));
    expect(dialog()).toBeNull();
    expect(onPurge).not.toHaveBeenCalled();

    await click(button("RUM-1 Mine")!);
    await click(confirm());
    expect(onPurge).toHaveBeenCalledTimes(1);
    expect(onPurge.mock.calls[0]![0].map((target) => target.id)).toEqual(["1"]);
    expect(dialog()).toBeNull();
  });

  it("counts a selection, and hides the button when one of it may not be deleted", async () => {
    const { onPurge } = setup([deletable("1"), deletable("2"), item("3")]);
    const bulk = () =>
      within(screen.getByRole("checkbox", { name: "Select all shown" }).parentElement!).queryByRole(
        "button",
        { name: "Delete now" },
      );
    const select = (id: string) =>
      fireEvent.click(screen.getByRole("checkbox", { name: `Select RUM-${id} Title ${id}` }));

    select("1");
    select("2");
    await click(bulk()!);
    screen.getByRole("alertdialog", { name: "Delete 2 items permanently?" });
    await click(confirm());
    expect(onPurge.mock.calls[0]![0].map((target) => target.id).sort()).toEqual(["1", "2"]);

    select("1");
    select("3");
    expect(bulk()).toBeNull();
  });

  it("renders the items that arrive after the loading state", () => {
    const view = (items: TrashItem[] | undefined) => (
      <TrashView items={items} complete now={NOW} onRestore={ok} onDelete={ok} onPurge={ok} />
    );
    const { rerender } = render(view(undefined));
    rerender(view([deletable("1", { title: "Mine" })]));

    expect(button("RUM-1 Mine")).not.toBeNull();
  });

  it("never names an empty list while the dialog closes", async () => {
    const purgeManyTitle = vi.fn(DEFAULT_TRASH_COPY.purgeManyTitle);
    setup([deletable("1"), deletable("2")], {
      copy: { ...DEFAULT_TRASH_COPY, purgeManyTitle },
    });
    fireEvent.click(screen.getByRole("checkbox", { name: "Select all shown" }));
    await click(
      within(screen.getByRole("checkbox", { name: "Select all shown" }).parentElement!).getByRole(
        "button",
        { name: "Delete now" },
      ),
    );
    await click(screen.getByRole("button", { name: "Cancel" }));

    expect(purgeManyTitle.mock.calls.length).toBeGreaterThan(0);
    expect(new Set(purgeManyTitle.mock.calls.map(([count]) => count))).toEqual(new Set([2]));
  });

  it("reports what could not be deleted", async () => {
    setup([deletable("1", { title: "Mine" })], {
      onPurge: async () => ({
        done: 0,
        failures: [{ kind: "issue", id: "1", label: "RUM-1 Mine", reason: "You cannot do this" }],
      }),
    });
    await click(button("RUM-1 Mine")!);
    await click(confirm());

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Could not delete 1 item permanently:");
    expect(alert.textContent).toContain("RUM-1 Mine: You cannot do this");
  });

  it("closes the question when the item leaves the Trash meanwhile", async () => {
    const onPurge = vi.fn(ok);
    const view = (items: TrashItem[]) => (
      <TrashView items={items} complete now={NOW} onRestore={ok} onDelete={ok} onPurge={onPurge} />
    );
    const { rerender } = render(view([deletable("1", { title: "Mine" })]));
    await click(button("RUM-1 Mine")!);
    expect(dialog()).not.toBeNull();

    rerender(view([]));
    expect(dialog()).toBeNull();
    expect(onPurge).not.toHaveBeenCalled();
  });
});
