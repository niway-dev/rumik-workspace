import { fireEvent, screen, waitFor } from "@testing-library/react";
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

const openRowMenu = async (title: string) => {
  fireEvent.contextMenu(await screen.findByText(title));
  return screen.findByRole("menu");
};

describe.each(["list", "board"] as const)("right-click menu on the desktop %s", (layout) => {
  const open = () =>
    renderShell({
      landing: {
        location: { kind: "team-issues", teamId: "t1", layout, peekIssueId: null },
      },
    });

  it("offers copy, move, archive and delete, and archives the clicked issue", async () => {
    const user = userEvent.setup();
    const { engine } = await open();

    await openRowMenu("Write the docs");
    for (const name of ["Copy ID", "Copy branch name", "Move to Operations (OPS)"]) {
      expect(screen.getByRole("menuitem", { name })).toBeInTheDocument();
    }
    expect(screen.getByRole("menuitem", { name: "Delete issue" })).toBeInTheDocument();
    await user.click(screen.getByRole("menuitem", { name: "Archive issue" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:archiveIssue",
      args: { issueId: "i2" },
    });
  });

  it("copies the ID of the clicked issue and says so in a toast", async () => {
    const user = userEvent.setup();
    await open();

    await openRowMenu("Write the docs");
    await user.click(screen.getByRole("menuitem", { name: "Copy ID" }));

    expect(await screen.findByText("Copied RUM-8")).toBeInTheDocument();
    expect(await navigator.clipboard.readText()).toBe("RUM-8");
  });
});
