import type { LocalRow } from "@rumik/domain/repositories";
import { describe, expect, it } from "vitest";
import { leasesByIssue } from "../issue-lease";

const NOW = 1_000_000;

function leaseRow(id: string, data: Record<string, unknown>): LocalRow {
  return { table: "issueLeases", id, scopeKey: "team:t1", rev: 1, data };
}

const holder = (overrides: Record<string, unknown> = {}) => ({
  agentId: "a1",
  agentName: "Claude",
  onBehalfOfMemberId: "m1",
  claimedAt: NOW - 1000,
  expiresAt: NOW + 60_000,
  ...overrides,
});

describe("leasesByIssue", () => {
  it("maps a live holder by issue id and keeps the run URL", () => {
    const map = leasesByIssue(
      [leaseRow("l1", { issueId: "i1", holder: holder({ runUrl: "https://ci.example/run/1" }) })],
      NOW,
    );
    expect(map.get("i1")).toEqual({
      agentName: "Claude",
      expiresAt: NOW + 60_000,
      onBehalfOfMemberId: "m1",
      runUrl: "https://ci.example/run/1",
    });
  });

  it("skips a cleared holder, an expired one and an archived row", () => {
    const map = leasesByIssue(
      [
        leaseRow("l1", { issueId: "i1", holder: null }),
        leaseRow("l2", { issueId: "i2" }),
        leaseRow("l3", { issueId: "i3", holder: holder({ expiresAt: NOW }) }),
        leaseRow("l4", { issueId: "i4", holder: holder(), archivedAt: NOW - 5 }),
      ],
      NOW,
    );
    expect(map.size).toBe(0);
  });

  it("ignores a malformed holder instead of throwing", () => {
    const map = leasesByIssue(
      [
        leaseRow("l1", { issueId: "i1", holder: { agentName: 7, expiresAt: NOW + 5 } }),
        leaseRow("l2", { issueId: 5, holder: holder() }),
      ],
      NOW,
    );
    expect(map.size).toBe(0);
    expect(leasesByIssue(undefined, NOW).size).toBe(0);
  });
});
