import { act, screen, waitFor } from "@testing-library/react";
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

const issueButton = (title: string) => screen.findByRole("button", { name: title });
const focus = (el: HTMLElement) => act(() => el.focus());

describe("issue property shortcuts on the desktop", () => {
  it("changes Status with S on a focused list row, moves it, and returns focus to it", async () => {
    const user = userEvent.setup();
    const { engine } = await open("list");
    focus(await issueButton("Write the docs"));
    await user.keyboard("s");
    await screen.findByRole("menu", { name: "Status" });
    await user.click(screen.getByRole("menuitemradio", { name: "In Progress" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i2", patch: { statusId: "s-doing" } },
    });
    await waitFor(() =>
      expect(document.querySelector('[data-issue-row="i2"] [data-issue-title]')).toHaveFocus(),
    );
  });

  it("changes Priority and Assignee with P and A on focused rows", async () => {
    const user = userEvent.setup();
    const { engine } = await open("list");
    focus(await issueButton("Write the docs"));
    await user.keyboard("p");
    await screen.findByRole("menu", { name: "Priority" });
    await user.click(screen.getByRole("menuitemradio", { name: "High" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]!.args.patch).toEqual({ priority: 2 });

    focus(await issueButton("Write the docs"));
    await user.keyboard("a");
    await screen.findByRole("menu", { name: "Assignee" });
    await user.click(screen.getByRole("menuitemradio", { name: "Grace Hopper" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(2));
    expect(writes(engine)[1]!.args.patch).toEqual({ assigneeMemberId: "m2" });
  });

  it("moves Status with S on a focused board card through the card move, keeping a rank", async () => {
    const user = userEvent.setup();
    const { engine } = await open("board");
    const card = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('[data-board-card="i2"]');
      if (found === null) throw new Error("card not rendered");
      return found;
    });
    focus(card);
    await user.keyboard("s");
    await screen.findByRole("menu", { name: "Status" });
    await user.click(screen.getByRole("menuitemradio", { name: "In Progress" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i2", patch: { statusId: "s-doing" } },
    });
    expect(typeof (writes(engine)[0]!.args.patch as { sortKey?: unknown }).sortKey).toBe("string");
    await waitFor(() => expect(document.querySelector('[data-board-card="i2"]')).toHaveFocus());
  });

  it("applies the selection's bulk patch and anchors to the matching bulk control", async () => {
    const user = userEvent.setup();
    const { engine } = await open("list");
    const row = await issueButton("Write the docs");
    focus(row);
    await user.keyboard("x");
    expect(screen.getByRole("toolbar", { name: "Selected issues" })).toBeInTheDocument();
    act(() => row.blur());
    await user.keyboard("a");
    await screen.findByRole("menu", { name: "Assignee" });
    await user.click(screen.getByRole("menuitemradio", { name: "Grace Hopper" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssues",
      args: { issueIds: ["i2"], patch: { assigneeMemberId: "m2" } },
    });

    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await user.keyboard("p");
    await screen.findByRole("menu", { name: "Priority" });
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: /^Priority:/ })).toHaveFocus());
  });

  it("does nothing while the peek is open", async () => {
    const user = userEvent.setup();
    await open("list", "i1");
    const row = await issueButton("Write the docs");
    focus(row);
    await user.keyboard("s");
    expect(screen.queryByRole("menu", { name: "Status" })).toBeNull();
  });

  it("picks with the keyboard only: key, ArrowDown and Enter", async () => {
    const user = userEvent.setup();
    const { engine } = await open("list");
    focus(await issueButton("Fix login redirect"));
    await user.keyboard("p");
    await screen.findByRole("menu", { name: "Priority" });
    await user.keyboard("{ArrowDown}");
    const active = document.activeElement;
    expect(active).toHaveAttribute("role", "menuitemradio");
    expect(active).toHaveTextContent("No priority");
    await user.keyboard("{Enter}");
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i1", patch: { priority: 0 } },
    });
  });
});
