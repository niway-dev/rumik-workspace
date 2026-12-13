import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ROWS, renderShell, row, seedStore } from "./harness";

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
  document.elementFromPoint = () => null;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
});
beforeEach(() => localStorage.clear());

const lease = (issueId: string, holder: Record<string, unknown> | null) =>
  row("issueLeases", `lease-${issueId}`, "team:t1", { issueId, holder });
const holder = (overrides: Record<string, unknown> = {}) => ({
  agentId: "a1",
  agentName: "Claude Code",
  onBehalfOfMemberId: "m1",
  claimedAt: Date.now() - 1000,
  expiresAt: Date.now() + 10 * 60_000,
  runUrl: "https://ci.example.com/run/9",
  ...overrides,
});

describe("the lease chip on the desktop", () => {
  it("shows the holder on the issue the replica says is leased, as copyable text", async () => {
    const store = await seedStore({ rows: [...ROWS, lease("i1", holder())] });
    await renderShell({ store });

    expect(await screen.findByText("Claude Code")).toBeInTheDocument();
    expect(screen.getAllByText("Claude Code")).toHaveLength(1);
    expect(screen.getByText(/\d+m left/)).toBeInTheDocument();
    // The app has no opener: the run URL is never a link, and there is no Release action.
    expect(screen.queryByRole("link", { name: "run" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Copy run URL" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /release/i })).not.toBeInTheDocument();
  });

  it("shows no chip for a cleared or an expired holder", async () => {
    const store = await seedStore({
      rows: [...ROWS, lease("i1", null), lease("i2", holder({ expiresAt: Date.now() - 1 }))],
    });
    await renderShell({ store });

    await screen.findByText("Fix login redirect");
    expect(screen.queryByText("Claude Code")).not.toBeInTheDocument();
  });

  it("shows the full run URL as text in the peek, still without a Release action", async () => {
    const user = userEvent.setup();
    const store = await seedStore({ rows: [...ROWS, lease("i1", holder())] });
    await renderShell({ store });

    await user.click(await screen.findByRole("button", { name: "Fix login redirect" }));
    const peek = await screen.findByRole("complementary", { name: "Issue peek" });

    expect(within(peek).getByText("Claude Code")).toBeInTheDocument();
    expect(within(peek).getByText("https://ci.example.com/run/9")).toBeInTheDocument();
    expect(within(peek).queryByRole("link")).not.toBeInTheDocument();
    expect(within(peek).queryByRole("button", { name: /release/i })).not.toBeInTheDocument();
  });
});
