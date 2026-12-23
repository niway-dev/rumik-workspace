import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { renderShell } from "./harness";

const counts = vi.hoisted(() => ({ buildBoard: 0 }));

vi.mock("@rumik/sync-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rumik/sync-react")>();
  return {
    ...actual,
    buildBoard: (...args: Parameters<typeof actual.buildBoard>) => {
      counts.buildBoard += 1;
      return actual.buildBoard(...args);
    },
  };
});

beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.scrollIntoView = () => {};
});

describe("TeamIssuesScreen render isolation", () => {
  it("does not rebuild the board on syncing ↔ idle ticks or search typing", async () => {
    const { setStatus } = await renderShell();
    expect(await screen.findByRole("button", { name: "Fix login redirect" })).toBeInTheDocument();
    const baseline = counts.buildBoard;
    expect(baseline).toBeGreaterThan(0);

    act(() => setStatus({ state: "syncing" }));
    act(() => setStatus({ state: "idle" }));
    expect(counts.buildBoard).toBe(baseline);

    const user = userEvent.setup();
    const search = screen.getByRole("searchbox", { name: "Search issues" });
    await user.type(search, "abcdef");
    expect(search).toHaveValue("abcdef");
    expect(counts.buildBoard).toBe(baseline);
  });
});
