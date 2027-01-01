import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IssueWrites } from "@rumik/sync-react";
import { renderShell } from "./harness";

const { captured } = vi.hoisted(() => ({
  captured: { writes: null as IssueWrites | null },
}));

vi.mock("@rumik/sync-react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@rumik/sync-react")>();
  return {
    ...actual,
    createIssueWrites: (input: Parameters<typeof actual.createIssueWrites>[0]) => {
      const writes = actual.createIssueWrites(input);
      captured.writes = writes;
      return writes;
    },
  };
});

beforeEach(() => localStorage.clear());

describe("Take offline in the desktop app", () => {
  it("returns offline without calling the server while the sync engine is offline", async () => {
    const mutation = vi.fn(async () => ({}));
    await renderShell({ status: { state: "offline" }, mutation });
    await screen.findByRole("button", { name: "Fix login redirect" });
    expect(captured.writes).not.toBeNull();
    expect(await captured.writes!.takeIssue({ id: "i1", teamId: "t1" }, null)).toEqual({
      kind: "offline",
    });
    expect(mutation).not.toHaveBeenCalled();
  });
});
