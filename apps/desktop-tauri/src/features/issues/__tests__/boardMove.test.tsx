import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ROWS, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

const USER_SCOPE = "user:m1";
const SCOPES = ["ws", "team:t1", "team:t2", USER_SCOPE];

type WriteCall = {
  fn: string;
  args: Record<string, unknown>;
  scopeKey: string;
  optimistic: { data: Record<string, unknown> };
};
const writes = (engine: unknown): WriteCall[] =>
  (engine as { write: { mock: { calls: [WriteCall][] } } }).write.mock.calls.map(([call]) => call);

const openBoard = async (user: ReturnType<typeof userEvent.setup>) => {
  await screen.findByRole("button", { name: /Fix login redirect/ });
  await user.keyboard("b");
  await screen.findByRole("region", { name: "Issue board" });
};

/** "Write the docs" (RUM-8) sits in Todo; Space lifts it, → picks In Progress, ↓ goes below its card, Space drops. */
const moveDocsRight = async (user: ReturnType<typeof userEvent.setup>) => {
  const card = await screen.findByRole("group", { name: /RUM-8/ });
  card.focus();
  await user.keyboard(" {ArrowRight}{ArrowDown} ");
};

describe("board drag and drop on the desktop", () => {
  it("sends one updateIssue patch with the status and a rank below the neighbour", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seedStore() });
    await openBoard(user);
    await moveDocsRight(user);

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    const call = writes(engine)[0]!;
    expect(call.fn).toBe("issues:updateIssue");
    expect(call.args).toMatchObject({ issueId: "i2", patch: { statusId: "s-doing" } });
    // "Fix login redirect" holds a0 in In Progress; the dropped card goes after it.
    const sortKey = (call.args.patch as { sortKey: string }).sortKey;
    expect(sortKey > "a0").toBe(true);
    expect(call.optimistic.data).toMatchObject({ statusId: "s-doing", sortKey });
    // The card now reads from the target column.
    const doing = screen.getByRole("region", { name: "In Progress" });
    await waitFor(() => expect(within(doing).getByRole("group", { name: /RUM-8/ })).toBeVisible());
  });

  it("puts the card back in its column when the write fails, beside the error", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({ store: await seedStore() });
    await openBoard(user);
    vi.mocked(engine.write).mockRejectedValueOnce(new Error("ipc"));
    await moveDocsRight(user);

    expect(await screen.findByText("Could not move the issue. Try again.")).toBeInTheDocument();
    // Well under the board's 5 s hold for a write that never lands: the rejection returns it.
    const todo = screen.getByRole("region", { name: "Todo" });
    await waitFor(() => expect(within(todo).getByRole("group", { name: /RUM-8/ })).toBeVisible(), {
      timeout: 1000,
    });
    const doing = screen.getByRole("region", { name: "In Progress" });
    expect(within(doing).queryByRole("group", { name: /RUM-8/ })).toBeNull();
  });

  it("shows a queued badge on the moved card while offline", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({
      store: await seedStore(),
      status: { state: "offline", pending: 1 },
    });
    await openBoard(user);
    await moveDocsRight(user);

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(await screen.findByText("queued")).toBeInTheDocument();
  });

  it("stages the move as a private update op in Draft mode", async () => {
    const user = userEvent.setup();
    const { engine } = await renderShell({
      store: await seedStore({
        scopes: SCOPES,
        rows: [
          ...ROWS,
          row("changesets", "c1", USER_SCOPE, {
            status: "open",
            name: "Draft",
            ownerMemberId: "m1",
            opCount: 0,
            updatedAt: 10,
          }),
        ],
      }),
    });
    await openBoard(user);
    await user.click(await screen.findByRole("switch", { name: "Draft mode" }));
    await moveDocsRight(user);

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "changesets:appendChangesetOp",
      args: {
        changesetId: "c1",
        op: { opType: "update", targetId: "i2", baseRev: 1, patch: { statusId: "s-doing" } },
      },
    });
  });
});
