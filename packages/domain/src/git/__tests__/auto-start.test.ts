import { describe, expect, it } from "vitest";
import { resolveAutoStartStatus, type AutoStartStatus } from "../index";

const statuses: AutoStartStatus[] = [
  { id: "done", category: "completed", position: 5 },
  { id: "doing-2", category: "started", position: 3 },
  { id: "todo", category: "unstarted", position: 1 },
  { id: "doing-1", category: "started", position: 2 },
  { id: "review", category: "review", position: 4 },
  { id: "backlog", category: "backlog", position: 0 },
  { id: "dropped", category: "canceled", position: 6 },
];

describe("resolveAutoStartStatus", () => {
  it.each(["backlog", "unstarted"] as const)("moves %s to the first started status", (from) => {
    expect(resolveAutoStartStatus(from, statuses)).toBe("doing-1");
  });

  it.each(["started", "review", "completed", "canceled"] as const)("never moves %s", (from) => {
    expect(resolveAutoStartStatus(from, statuses)).toBeNull();
  });

  it("does nothing when the team has no started status", () => {
    expect(
      resolveAutoStartStatus("backlog", [{ id: "a", category: "backlog", position: 0 }]),
    ).toBeNull();
  });

  it("breaks a position tie by id", () => {
    expect(
      resolveAutoStartStatus("backlog", [
        { id: "b", category: "started", position: 1 },
        { id: "a", category: "started", position: 1 },
      ]),
    ).toBe("a");
  });
});
