import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ROWS, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});
beforeEach(() => localStorage.clear());

type WriteCall = { fn: string; args: Record<string, unknown> };
const writes = (engine: unknown): WriteCall[] =>
  (engine as { write: { mock: { calls: [WriteCall][] } } }).write.mock.calls.map(([call]) => call);

const sprint = (id: string, number: number, extra: Record<string, unknown> = {}) =>
  row("sprints", id, "team:t1", {
    teamId: "t1",
    number,
    startsOn: `2099-0${number}-01`,
    endsOn: `2099-0${number}-14`,
    ...extra,
  });

describe("the Sprint row in the desktop peek", () => {
  it("is absent while the team has no sprint", async () => {
    const user = userEvent.setup();
    await renderShell({ store: await seedStore() });
    await user.click(await screen.findByRole("button", { name: "Write the docs" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });
    expect(within(peek).queryByText("Sprint")).toBeNull();
  });

  it("puts the issue in an open sprint through the issue update", async () => {
    const user = userEvent.setup();
    const store = await seedStore({
      rows: [...ROWS, sprint("sp1", 1), sprint("sp2", 2, { closedAt: 5 })],
    });
    const { engine } = await renderShell({ store });
    await user.click(await screen.findByRole("button", { name: "Write the docs" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    await user.click(within(peek).getByRole("combobox", { name: "Sprint: No sprint" }));
    // A closed sprint is not offered; only the open one and "No sprint".
    expect(screen.queryByRole("option", { name: "Sprint 2" })).toBeNull();
    await user.click(await screen.findByRole("option", { name: "Sprint 1" }));

    await waitFor(() => expect(writes(engine)).toHaveLength(1));
    expect(writes(engine)[0]).toMatchObject({
      fn: "issues:updateIssue",
      args: { issueId: "i2", patch: { sprintId: "sp1" } },
    });
  });
});
