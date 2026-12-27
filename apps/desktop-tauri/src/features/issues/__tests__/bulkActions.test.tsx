import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderShell } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

type WriteCall = { fn: string; args: Record<string, unknown> };
const writes = (engine: unknown): WriteCall[] =>
  (engine as { write: { mock: { calls: [WriteCall][] } } }).write.mock.calls.map(([call]) => call);

const open = (layout: "list" | "board", peekIssueId: string | null = null) =>
  renderShell({
    landing: { location: { kind: "team-issues", teamId: "t1", layout, peekIssueId } },
  });

const checkbox = (name: string) => screen.findByRole("checkbox", { name: `Select ${name}` });
const bar = () => screen.queryByRole("toolbar", { name: "Selected issues" });
const count = () => within(bar()!).getByRole("status").textContent;

describe("bulk actions on the desktop", () => {
  it("selects with Ctrl+A what the server has numbered, and clears on Escape before the peek", async () => {
    const user = userEvent.setup();
    await open("list", "i2");
    expect(await checkbox("RUM-8")).toBeInTheDocument();
    expect(await checkbox("Offline draft login")).toHaveAttribute("aria-disabled", "true");

    await user.keyboard("{Control>}a{/Control}");
    expect(count()).toBe("2 selected");

    await user.keyboard("{Escape}");
    expect(bar()).not.toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Title" })).toBeInTheDocument();

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "Title" })).not.toBeInTheDocument(),
    );
  });

  it("drops the selection when a filter leaves the list with no issues", async () => {
    const user = userEvent.setup();
    await open("list");
    await checkbox("RUM-8");
    await user.keyboard("{Control>}a{/Control}");
    expect(count()).toBe("2 selected");

    await user.click(screen.getByRole("button", { name: "Filter" }));
    await user.click(await screen.findByRole("tab", { name: /^Priority/ }));
    await user.click(await screen.findByRole("checkbox", { name: /^Urgent/ }));

    await waitFor(() => expect(screen.queryByText("Write the docs")).not.toBeInTheDocument());
    expect(bar()).not.toBeInTheDocument();
  });

  it("deletes a Shift+click range from the right-click menu and restores it with one Undo", async () => {
    const user = userEvent.setup();
    const { engine } = await open("list");
    fireEvent.click(await checkbox("RUM-7"));
    fireEvent.click(screen.getByText("Write the docs"), { shiftKey: true });
    expect(count()).toBe("2 selected");

    fireEvent.contextMenu(screen.getByText("Write the docs"));
    await user.click(await screen.findByRole("menuitem", { name: "Delete 2 issues" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]!.fn).toBe("issues:deleteIssues");
    expect([...(writes(engine)[0]!.args.issueIds as string[])].sort()).toEqual(["i1", "i2"]);
    expect(await screen.findByText("2 issues moved to Trash")).toBeInTheDocument();
    expect(screen.queryByText("Write the docs")).not.toBeInTheDocument();

    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Undo" })));

    expect(await screen.findByText("Write the docs")).toBeInTheDocument();
    expect(screen.getByText("Fix login redirect")).toBeInTheDocument();
    expect(writes(engine)[1]!.fn).toBe("issues:restoreIssues");
  });

  it("toggles board cards with Ctrl+click and changes them together", async () => {
    const user = userEvent.setup();
    const { engine } = await open("board");

    fireEvent.click(await screen.findByText("Write the docs"), { ctrlKey: true });
    fireEvent.click(screen.getByText("Fix login redirect"), { ctrlKey: true });
    expect(count()).toBe("2 selected");
    expect(within(bar()!).getByRole("button", { name: "Status: Mixed" })).toBeInTheDocument();

    await user.click(within(bar()!).getByRole("button", { name: "Status: Mixed" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Done" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssues",
      args: { patch: { statusId: "s-done" } },
    });
  });
});
