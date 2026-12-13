import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { renderShell } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

const rejectedCreate = {
  operationId: "op-1",
  fn: "issues:createIssue",
  args: { workspaceId: "w1", title: "Fix the flaky login test", operationId: "op-1" },
  scopeKey: "team:t1",
  createdAt: 1,
  attempts: 0,
};

async function withRejected() {
  const user = userEvent.setup();
  const view = await renderShell();
  await view.store.enqueue(rejectedCreate);
  await view.store.reject(rejectedCreate, "ACCESS_LOST", "You lost access to this scope.", 5);
  view.setStatus({ rejected: 1 });
  return { user, ...view };
}

describe("rejected drawer (desktop footer)", () => {
  it("offers no drawer while nothing was rejected", async () => {
    await renderShell();
    await screen.findByRole("button", { name: "Fix login redirect" });
    expect(screen.getByRole("status")).toHaveTextContent("Synced");
    expect(
      screen.queryByRole("button", { name: /changes? needs? attention/ }),
    ).not.toBeInTheDocument();
  });

  it("counts the rejected changes in the footer and opens the drawer with what was typed", async () => {
    const { user } = await withRejected();

    await user.click(await screen.findByRole("button", { name: /1 change needs attention/ }));

    const drawer = await screen.findByRole("dialog");
    await waitFor(() => expect(within(drawer).getAllByRole("listitem")).toHaveLength(1));
    expect(within(drawer).getByText("Create issue")).toBeInTheDocument();
    expect(within(drawer).getByText("You lost access to this team.")).toBeInTheDocument();
    expect(within(drawer).getByText(/Fix the flaky login test/)).toBeInTheDocument();
  });

  it("copies the typed text and dismisses the item through the engine", async () => {
    const { user, engine } = await withRejected();
    await user.click(await screen.findByRole("button", { name: /1 change needs attention/ }));
    const drawer = await screen.findByRole("dialog");

    await user.click(await within(drawer).findByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toBe("title: Fix the flaky login test");
    expect(within(drawer).getByRole("button", { name: "Copied" })).toBeInTheDocument();

    await user.click(within(drawer).getByRole("button", { name: "Dismiss" }));
    expect(engine.dismissRejected).toHaveBeenCalledWith("op-1");
  });
});
