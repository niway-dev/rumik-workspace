import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ROWS, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

/** `userEvent.setup()` installs the clipboard stub these tests read from. */
const copied = () => navigator.clipboard.readText();

const openPeek = async (user: ReturnType<typeof userEvent.setup>, title: string) => {
  await user.click(await screen.findByRole("button", { name: title }));
  return screen.findByRole("complementary", { name: "Issue peek" });
};

describe("copy branch name (desktop peek)", () => {
  it("copies the branch of the peeked issue with its labels and leaves its status alone", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    const peek = await openPeek(user, "Fix login redirect");

    await user.click(within(peek).getByRole("button", { name: "Issue actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Copy branch name" }));

    // `Bug` maps to `fix`; the issue is already started, so it is never moved.
    await waitFor(async () => expect(await copied()).toBe("fix/rum-7-fix-login-redirect"));
    expect(within(peek).getByRole("status")).toHaveTextContent(
      "Copied fix/rum-7-fix-login-redirect",
    );
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("uses the workspace's branch name template", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: ROWS.map((r) =>
        r.table === "workspaces"
          ? row("workspaces", r.id, "ws", {
              ...r.data,
              branchNameTemplate: "{team}/{KEY}-{slug}",
            })
          : r,
      ),
    });
    await renderShell({ store });
    const peek = await openPeek(user, "Write the docs");

    await user.click(within(peek).getByRole("button", { name: "Issue actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Copy branch name" }));

    await waitFor(async () => expect(await copied()).toBe("eng/RUM-8-write-the-docs"));
  });

  it("with the toggle on, moves an unstarted issue to the team's first started status", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    const peek = await openPeek(user, "Write the docs");

    await user.click(within(peek).getByLabelText(/start the issue when i copy/i));
    expect(localStorage.getItem("rumik.autoStartOnBranchCopy")).toBe("true");
    await user.click(within(peek).getByRole("button", { name: "Issue actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Copy branch name" }));

    await waitFor(() => expect(engine.write).toHaveBeenCalledTimes(1));
    const call = (engine.write as unknown as { mock: { calls: unknown[][] } }).mock
      .calls[0]![0] as {
      fn: string;
      args: Record<string, unknown>;
    };
    expect(call.fn).toBe("issues:updateIssue");
    expect(call.args).toMatchObject({ issueId: "i2", patch: { statusId: "s-doing" } });
    expect(await copied()).toBe("feat/rum-8-write-the-docs");
    await waitFor(() => expect(within(peek).getByRole("status")).toHaveTextContent(/started/));
  });

  it("reports that the issue could not be started when its row is gone from the store", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rumik.autoStartOnBranchCopy", "true");
    const { engine, store } = await renderShell();
    const peek = await openPeek(user, "Write the docs");
    await store.applyBatch({ upserts: [], deletes: [{ table: "issues", id: "i2" }] });

    await user.click(within(peek).getByRole("button", { name: "Issue actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Copy branch name" }));

    await waitFor(async () => expect(await copied()).toBe("feat/rum-8-write-the-docs"));
    await waitFor(() =>
      expect(within(peek).getByRole("status")).toHaveTextContent(
        "Copied feat/rum-8-write-the-docs, but could not start the issue.",
      ),
    );
    expect(within(peek).getByRole("status")).not.toHaveTextContent(/and started/);
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("reports that the issue could not be started when the write rejects", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rumik.autoStartOnBranchCopy", "true");
    const { engine } = await renderShell();
    const peek = await openPeek(user, "Write the docs");
    vi.mocked(engine.write).mockRejectedValueOnce(new Error("disk full"));

    await user.click(within(peek).getByRole("button", { name: "Issue actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Copy branch name" }));

    await waitFor(async () => expect(await copied()).toBe("feat/rum-8-write-the-docs"));
    await waitFor(() =>
      expect(within(peek).getByRole("status")).toHaveTextContent(
        "Copied feat/rum-8-write-the-docs, but could not start the issue.",
      ),
    );
    expect(within(peek).getByRole("status")).not.toHaveTextContent(/and started/);
  });

  it("with the toggle on, never moves an issue that is already started", async () => {
    const user = userEvent.setup();
    localStorage.setItem("rumik.autoStartOnBranchCopy", "true");
    const { engine } = await renderShell();
    const peek = await openPeek(user, "Fix login redirect");

    await user.click(within(peek).getByRole("button", { name: "Issue actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Copy branch name" }));

    await waitFor(async () => expect(await copied()).not.toBe(""));
    expect(engine.write).not.toHaveBeenCalled();
  });

  it("Ctrl+Shift+. copies while the peek is open and does nothing without one", async () => {
    const user = userEvent.setup();
    await renderShell();
    await screen.findByRole("button", { name: "Write the docs" });

    fireEvent.keyDown(window, { key: ">", code: "Period", shiftKey: true, ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await copied()).toBe("");

    await openPeek(user, "Write the docs");
    fireEvent.keyDown(window, { key: ">", code: "Period", shiftKey: true, metaKey: true });
    await waitFor(async () => expect(await copied()).toBe("feat/rum-8-write-the-docs"));
  });

  it("is disabled on an unsynced issue that has no number", async () => {
    const user = userEvent.setup();
    await renderShell();
    const peek = await openPeek(user, "Offline draft login");

    await user.click(within(peek).getByRole("button", { name: "Issue actions" }));
    expect(await screen.findByRole("menuitem", { name: "Copy branch name" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    fireEvent.keyDown(window, { key: ">", code: "Period", shiftKey: true, ctrlKey: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await copied()).toBe("");
  });
});
