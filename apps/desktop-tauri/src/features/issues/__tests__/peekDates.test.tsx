import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ROWS, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

type WriteCall = {
  fn: string;
  args: Record<string, unknown>;
  optimistic?: { data: Record<string, unknown> };
};
const writes = (engine: unknown): WriteCall[] =>
  (engine as { write: { mock: { calls: [WriteCall][] } } }).write.mock.calls.map(([call]) => call);

const openPeek = async (user: ReturnType<typeof userEvent.setup>, title: string) => {
  await user.click(await screen.findByRole("button", { name: title }));
  return screen.findByRole("complementary", { name: "Issue peek" });
};

describe("date fields in the desktop peek (AC25)", () => {
  it("sets, changes and clears the dates through the issue update", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell();
    const peek = await openPeek(user, "Write the docs");

    fireEvent.change(within(peek).getByLabelText("Due date"), { target: { value: "2026-12-22" } });
    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i2", patch: { dueDate: "2026-12-22" } },
    });
    expect(writes(engine)[0]!.optimistic!.data.dueDate).toBe("2026-12-22");

    fireEvent.change(within(peek).getByLabelText("Start date"), {
      target: { value: "2026-12-15" },
    });
    await waitFor(() => expect(writes(engine)).toHaveLength(2));
    expect(writes(engine)[1]!.args.patch).toEqual({ startDate: "2026-12-15" });

    await user.click(await within(peek).findByRole("button", { name: "Clear due date" }));
    await waitFor(() => expect(writes(engine)).toHaveLength(3));
    expect(writes(engine)[2]!.args.patch).toEqual({ dueDate: null });
    expect(writes(engine)[2]!.optimistic!.data).not.toHaveProperty("dueDate");
  });

  it("shows an inline error and sends nothing for an out-of-order pair", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: ROWS.map((r) =>
        r.id === "i2"
          ? row("issues", "i2", r.scopeKey, {
              ...r.data,
              startDate: "2026-12-15",
              dueDate: "2026-12-20",
            })
          : r,
      ),
    });
    const { engine } = await renderShell({ store });
    const peek = await openPeek(user, "Write the docs");

    fireEvent.change(within(peek).getByLabelText("Start date"), {
      target: { value: "2026-12-30" },
    });

    expect(await within(peek).findByRole("alert")).toHaveTextContent(
      "Start date must be on or before",
    );
    expect(writes(engine)).toHaveLength(0);
  });

  it("queues a date edit in draft mode as a changeset op", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      scopes: ["ws", "team:t1", "team:t2", "user:m1"],
      rows: [...ROWS, row("memberPrefs", "m1", "user:m1", { memberId: "m1" })],
    });
    const { engine } = await renderShell({ store });
    await user.click(await screen.findByRole("switch", { name: "Draft mode" }));
    const peek = await openPeek(user, "Write the docs");

    fireEvent.change(within(peek).getByLabelText("Due date"), { target: { value: "2026-12-22" } });

    await waitFor(() =>
      expect(writes(engine).map((call) => call.fn)).toContain("changesets:appendChangesetOp"),
    );
    const append = writes(engine).find((call) => call.fn === "changesets:appendChangesetOp")!;
    expect(JSON.stringify(append.args)).toContain('"dueDate":"2026-12-22"');
    expect(writes(engine).some((call) => call.fn === "issues:updateIssue")).toBe(false);
  });
});
