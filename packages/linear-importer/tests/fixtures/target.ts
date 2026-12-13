import type { ConvexRunner } from "../../src/convex";
import type { ImportItem, Target } from "../../src/plan";

/** What `linearImport:describeTarget` would return for a small Rumik workspace with one team (`RMK`). */
export const TARGET: Target = {
  workspaceId: "ws-1",
  issuePrefix: "RMK",
  actingMemberId: "member-owner",
  actingTeamIds: ["team-rmk"],
  members: [
    { id: "member-owner", email: "Owner@Example.com", displayName: "Owner", role: "owner" },
  ],
  teams: [{ id: "team-rmk", key: "RMK", name: "Rumik" }],
  statuses: [],
  labels: [],
  projects: [],
};

export type FakeConvex = {
  runner: ConvexRunner;
  /** Every call, in order. */
  calls: { fn: string; args: unknown }[];
  /** Items `importBatch` received, per call. */
  batches: ImportItem[][];
  /** Linear ids the fake server holds a mapping for, as `kind:linearId`. */
  mapped: Set<string>;
};

/**
 * A stand-in for the Convex deployment: `importBatch` creates every item it has no mapping for and
 * reports `existing` for the rest, like the real internal mutation. `failFirstBatches` makes the
 * first N `importBatch` calls throw before writing anything, as a dropped connection would.
 */
export function fakeConvex(
  options: { target?: Target; failFirstBatches?: number; failItem?: string } = {},
): FakeConvex {
  const calls: FakeConvex["calls"] = [];
  const batches: ImportItem[][] = [];
  const mapped = new Set<string>();
  let failures = options.failFirstBatches ?? 0;
  let counter = 0;
  const runner: ConvexRunner = {
    async run<T>(fn: string, args: unknown): Promise<T> {
      calls.push({ fn, args });
      if (fn === "linearImport:describeTarget") return (options.target ?? TARGET) as T;
      if (fn === "linearImport:mappedIds") {
        const { kind, linearIds } = args as { kind: string; linearIds: string[] };
        return linearIds.filter((id) => mapped.has(`${kind}:${id}`)) as T;
      }
      if (fn === "linearImport:importBatch") {
        if (failures > 0) {
          failures -= 1;
          throw new Error("connection reset");
        }
        const { items } = args as { items: ImportItem[] };
        batches.push(items);
        const results = items.map((item) => {
          const key = `${item.kind}:${item.linearId}`;
          if (item.linearId === options.failItem) {
            return {
              kind: item.kind,
              linearId: item.linearId,
              outcome: "failed",
              error: "rejected",
            };
          }
          if (mapped.has(key)) {
            return {
              kind: item.kind,
              linearId: item.linearId,
              outcome: "existing",
              rumikId: key,
              notes: [],
            };
          }
          mapped.add(key);
          counter += 1;
          return {
            kind: item.kind,
            linearId: item.linearId,
            outcome: "created",
            rumikId: key,
            notes: [],
            ...(item.kind === "issue" ? { key: `RMK-${counter}` } : {}),
          };
        });
        return results as T;
      }
      throw new Error(`unexpected function ${fn}`);
    },
  };
  return { runner, calls, batches, mapped };
}
