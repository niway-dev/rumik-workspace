import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { IssueActionsMenuProps } from "./issue-actions-menu";
import type { IssueProperties } from "./issue-property-menu";
import { useIssuePropertyShortcuts } from "./issue-property-shortcuts";

function props(onChange: () => void = vi.fn()): IssueProperties {
  return {
    status: {
      options: [
        { value: "todo", label: "Todo" },
        { value: "done", label: "Done" },
      ],
      value: "todo",
      onChange,
    },
    priority: {
      options: [
        { value: "0", label: "No priority" },
        { value: "2", label: "High" },
      ],
      value: "2",
      onChange,
    },
    assignee: {
      options: [
        { value: "", label: "Unassigned" },
        { value: "m1", label: "Ada" },
      ],
      value: "m1",
      onChange,
    },
    labels: { options: [], value: [], onChange },
  };
}

function actions(
  properties: IssueProperties,
  propertiesBlock: string | null = null,
): IssueActionsMenuProps {
  return {
    moveTargets: [],
    onArchive: vi.fn(),
    onMove: vi.fn(),
    properties,
    propertiesBlock,
  };
}

type HarnessProps = {
  selectedCount?: number;
  selectedIds?: readonly string[];
  selectionProperties?: IssueProperties | null;
  propertiesBlock?: string | null;
  enabled?: boolean;
  blocked?: boolean;
  focusedKinds?: readonly ("row" | "card")[];
  onStatus?: () => void;
  children?: ReactNode;
};

function Harness({
  selectedCount = 0,
  selectedIds,
  selectionProperties = null,
  propertiesBlock = null,
  enabled = true,
  blocked = false,
  focusedKinds,
  onStatus = vi.fn(),
  children,
}: HarnessProps) {
  const [openMenu, setOpenMenu] = useState(false);
  const rowStatus = { ...props(onStatus).status!, onChange: onStatus };
  const menu = useIssuePropertyShortcuts({
    enabled,
    blocked,
    selectedCount,
    ...(selectedIds === undefined ? {} : { selectedIds: new Set(selectedIds) }),
    ...(selectionProperties === null ? {} : { selectionProperties: () => selectionProperties }),
    actionsOf: () => actions({ ...props(), status: rowStatus }, propertiesBlock),
    ...(focusedKinds === undefined ? {} : { focusedKinds }),
  });
  return (
    <div>
      <div data-issue-row="i1">
        <button type="button" data-issue-title onClick={() => undefined}>
          Row issue
        </button>
      </div>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- stands in for a board card. */}
      <div data-board-card="i2" role="group" aria-label="Card issue" tabIndex={0}>
        Card issue
      </div>
      {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- stands in for a calendar card. */}
      <div data-calendar-card="i3" tabIndex={0}>
        Calendar issue
      </div>
      <button type="button" data-bulk-property="status">
        Status: Todo
      </button>
      <button type="button" data-bulk-property="priority">
        Priority: High
      </button>
      <button type="button" data-bulk-property="assignee">
        Assignee: Ada
      </button>
      <input aria-label="field" />
      <button type="button" onClick={() => setOpenMenu(true)}>
        Dialog opener
      </button>
      {openMenu ? (
        <div role="dialog" aria-label="Dialog">
          <button type="button">Dialog button</button>
        </div>
      ) : null}
      {children}
      {menu}
    </div>
  );
}

const row = () => screen.getByRole("button", { name: "Row issue" });
const card = () => screen.getByRole("group", { name: "Card issue" });
const focus = (el: HTMLElement) => act(() => el.focus());

function DelayedMoveRow() {
  const [group, setGroup] = useState<"todo" | "gone" | "done">("todo");
  const menu = useIssuePropertyShortcuts({
    enabled: true,
    selectedCount: 0,
    actionsOf: () =>
      actions({
        ...props(),
        status: { ...props().status!, onChange: () => setGroup("gone") },
      }),
  });
  return (
    <div>
      {group === "gone" ? null : (
        <section data-group={group}>
          <div data-issue-row="i1">
            <button type="button" data-issue-title>
              Moving issue
            </button>
          </div>
        </section>
      )}
      <button type="button" onClick={() => setGroup("done")}>
        Bring back
      </button>
      {menu}
    </div>
  );
}

describe("issue property shortcuts", () => {
  it.each([
    ["s", "Status", "Done", ["No priority", "High", "Unassigned", "Ada"]],
    ["p", "Priority", "No priority", ["Todo", "Done", "Unassigned", "Ada"]],
    ["a", "Assignee", "Unassigned", ["Todo", "Done", "No priority", "High"]],
  ])(
    "opens only %s's property on the focused row and applies it",
    async (key, menu, pick, absent) => {
      const onStatus = vi.fn();
      render(<Harness onStatus={onStatus} />);
      focus(row());
      fireEvent.keyDown(row(), { key });

      const opened = await screen.findByRole("menu", { name: menu });
      expect(opened).toBeInTheDocument();
      expect(screen.getAllByRole("menu")).toHaveLength(1);
      for (const name of absent) {
        expect(screen.queryByRole("menuitemradio", { name })).toBeNull();
      }
      await userEvent.click(screen.getByRole("menuitemradio", { name: pick }));

      if (key === "s") expect(onStatus).toHaveBeenCalledWith("done");
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      await waitFor(() => expect(row()).toHaveFocus());
    },
  );

  it.each([
    ["s", "Status", "Done"],
    ["p", "Priority", "No priority"],
    ["a", "Assignee", "Unassigned"],
  ])("opens only %s's property on the focused card", async (key, menu, pick) => {
    render(<Harness />);
    focus(card());
    fireEvent.keyDown(card(), { key });
    await screen.findByRole("menu", { name: menu });
    await userEvent.click(screen.getByRole("menuitemradio", { name: pick }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(card()).toHaveFocus());
  });

  it("acts on the selection and anchors to the matching bulk control without a focused row", async () => {
    const onSelection = vi.fn();
    render(<Harness selectedCount={2} selectionProperties={props(onSelection)} />);
    focus(screen.getByRole("button", { name: "Assignee: Ada" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Assignee: Ada" }), { key: "a" });
    const opened = await screen.findByRole("menu", { name: "Assignee" });
    expect(opened).toBeInTheDocument();
    expect(screen.getByRole("menuitemradio", { name: "Unassigned" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Unassigned" }));
    expect(onSelection).toHaveBeenCalledWith("");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Assignee: Ada" })).toHaveFocus(),
    );
  });

  it("anchors a selection menu to the focused row when there is one, but still acts on the selection", async () => {
    const onSelection = vi.fn();
    const onIssue = vi.fn();
    render(
      <Harness selectedCount={2} selectionProperties={props(onSelection)} onStatus={onIssue} />,
    );
    focus(row());
    fireEvent.keyDown(row(), { key: "p" });
    await screen.findByRole("menu", { name: "Priority" });
    await userEvent.click(screen.getByRole("menuitemradio", { name: "No priority" }));
    expect(onSelection).toHaveBeenCalledWith("0");
    expect(onIssue).not.toHaveBeenCalled();
    await waitFor(() => expect(row()).toHaveFocus());
  });

  it("does nothing while typing, in a dialog, or with a menu open", async () => {
    render(<Harness />);
    const field = screen.getByLabelText("field");
    focus(field);
    for (const key of ["s", "p", "a"]) fireEvent.keyDown(field, { key });
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Dialog opener" }));
    const dialogButton = screen.getByRole("button", { name: "Dialog button" });
    focus(dialogButton);
    fireEvent.keyDown(dialogButton, { key: "s" });
    expect(screen.queryByRole("menu")).toBeNull();

    render(
      <div role="menu" aria-label="Existing menu">
        <button type="button" role="menuitem">
          Existing
        </button>
      </div>,
    );
    const item = screen.getByRole("menuitem", { name: "Existing" });
    focus(item);
    fireEvent.keyDown(item, { key: "s" });
    expect(screen.getAllByRole("menu")).toHaveLength(1);
  });

  it("ignores modified keys and lets Mod+A stay a selection key", () => {
    render(<Harness />);
    focus(row());
    for (const key of ["s", "p", "a"]) {
      fireEvent.keyDown(row(), { key, metaKey: true });
      fireEvent.keyDown(row(), { key, ctrlKey: true });
      fireEvent.keyDown(row(), { key, altKey: true });
    }
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("does not open on S when G then S completes the Settings chord", async () => {
    render(<Harness />);
    focus(row());
    fireEvent.keyDown(row(), { key: "g" });
    fireEvent.keyDown(row(), { key: "s" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.keyDown(row(), { key: "s" });
    expect(await screen.findByRole("menu", { name: "Status" })).toBeInTheDocument();
  });

  it("does nothing without a selection or focus, on a calendar card, or when blocked", () => {
    const { rerender } = render(<Harness />);
    focus(document.body);
    fireEvent.keyDown(document.body, { key: "s" });
    expect(screen.queryByRole("menu")).toBeNull();

    const cal = screen.getByText("Calendar issue");
    focus(cal);
    fireEvent.keyDown(cal, { key: "s" });
    expect(screen.queryByRole("menu")).toBeNull();

    focus(row());
    rerender(<Harness enabled={false} />);
    fireEvent.keyDown(row(), { key: "s" });
    expect(screen.queryByRole("menu")).toBeNull();

    rerender(<Harness propertiesBlock="You are not in this team." />);
    fireEvent.keyDown(row(), { key: "s" });
    expect(screen.queryByRole("menu")).toBeNull();

    rerender(<Harness blocked />);
    fireEvent.keyDown(row(), { key: "p" });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("returns focus to the row after a status change moves it to another group", async () => {
    function MovingRow() {
      const [group, setGroup] = useState<"todo" | "done">("todo");
      const menu = useIssuePropertyShortcuts({
        enabled: true,
        selectedCount: 0,
        actionsOf: () =>
          actions({
            ...props(),
            status: { ...props().status!, onChange: () => setGroup("done") },
          }),
      });
      return (
        <div>
          {group === "todo" ? (
            <section data-group="todo">
              <div data-issue-row="i1">
                <button type="button" data-issue-title>
                  Moving issue
                </button>
              </div>
            </section>
          ) : (
            <section data-group="done">
              <div data-issue-row="i1">
                <button type="button" data-issue-title>
                  Moving issue
                </button>
              </div>
            </section>
          )}
          {menu}
        </div>
      );
    }
    render(<MovingRow />);
    const title = screen.getByRole("button", { name: "Moving issue" });
    focus(title);
    fireEvent.keyDown(title, { key: "s" });
    await screen.findByRole("menu", { name: "Status" });
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Done" }));
    await waitFor(() =>
      expect(document.querySelector('[data-group="done"] [data-issue-title]')).toHaveFocus(),
    );
  });

  it("closes an open menu when its selection is cleared or its ids change", async () => {
    const onSelection = vi.fn();
    const selectionProperties = props(onSelection);
    const { rerender } = render(
      <Harness
        selectedCount={2}
        selectedIds={["i1", "i2"]}
        selectionProperties={selectionProperties}
      />,
    );
    focus(row());
    fireEvent.keyDown(row(), { key: "p" });
    await screen.findByRole("menu", { name: "Priority" });

    rerender(
      <Harness
        selectedCount={2}
        selectedIds={["i2", "i3"]}
        selectionProperties={selectionProperties}
      />,
    );
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    focus(row());
    fireEvent.keyDown(row(), { key: "p" });
    await screen.findByRole("menu", { name: "Priority" });

    rerender(
      <Harness selectedCount={0} selectedIds={[]} selectionProperties={selectionProperties} />,
    );
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("closes an open menu when blocked turns true or it is disabled", async () => {
    const { rerender } = render(<Harness />);
    focus(row());
    fireEvent.keyDown(row(), { key: "s" });
    await screen.findByRole("menu", { name: "Status" });

    rerender(<Harness blocked />);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(row()).toHaveFocus());

    rerender(<Harness />);
    focus(row());
    fireEvent.keyDown(row(), { key: "s" });
    await screen.findByRole("menu", { name: "Status" });

    rerender(<Harness enabled={false} />);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("returns focus after a keyboard pick that remounts the row later", async () => {
    const user = userEvent.setup();
    render(<DelayedMoveRow />);
    const title = screen.getByRole("button", { name: "Moving issue" });
    focus(title);
    fireEvent.keyDown(title, { key: "s" });
    const done = await screen.findByRole("menuitemradio", { name: "Done" });
    act(() => done.focus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(screen.queryByRole("button", { name: "Moving issue" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Bring back" }));
    await waitFor(() =>
      expect(document.querySelector('[data-group="done"] [data-issue-title]')).toHaveFocus(),
    );
  });

  it("stops returning focus after the next key down, not only a pointer down", async () => {
    const user = userEvent.setup();
    render(<DelayedMoveRow />);
    const title = screen.getByRole("button", { name: "Moving issue" });
    focus(title);
    fireEvent.keyDown(title, { key: "s" });
    const done = await screen.findByRole("menuitemradio", { name: "Done" });
    act(() => done.focus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    fireEvent.keyDown(window, { key: "q" });
    fireEvent.click(screen.getByRole("button", { name: "Bring back" }));
    const remounted = await waitFor(() => {
      const element = document.querySelector<HTMLElement>('[data-group="done"] [data-issue-title]');
      if (element === null) throw new Error("row not back");
      return element;
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(remounted).not.toHaveFocus();
  });
});
