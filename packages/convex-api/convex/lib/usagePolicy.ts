// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import type { GenericDatabaseReader } from "convex/server";
import type { DataModel } from "../_generated/dataModel";

/**
 * The graceful degradation ladder (`docs/features/usage-and-quotas.md`). It exists ONLY on a deployment
 * whose `USAGE_DEGRADATION_ENFORCED` variable is exactly `"true"` (Rumik's managed deployment). A
 * BYOC, self-hosted or local deployment leaves it unset: every check below returns at once with no
 * database read or write, and a `workspaceQuotas` row is ignored.
 *
 * Only the agent write gate (`agentAuth:debitWrite`) and the quota summary read the tier. A human
 * read, a human write, the sync feed, an export and a governance mutation never import this
 * module, which is what keeps them open at every tier (`tests/usagePolicy.test.ts` checks it).
 */
export type QuotaTier = "normal" | "soft_cap" | "hard_cap";

/** Budget alert thresholds in percent: the in-app banners at 75% and 90%, the cap at 100%. */
export const QUOTA_ALERT_THRESHOLDS: readonly number[] = [75, 90, 100];

type Env = Record<string, string | undefined>;

/** Pure. On only when `USAGE_DEGRADATION_ENFORCED` is exactly `"true"`. */
export const usageDegradationEnforced = (env: Env = process.env): boolean =>
  env.USAGE_DEGRADATION_ENFORCED === "true";

/**
 * Pure. The highest threshold `usedPct` has reached (`0` below the first, or when unknown); the
 * web screen picks its banner from it.
 */
export function alertLevelFor(
  usedPct: number | undefined,
  thresholds: readonly number[] = QUOTA_ALERT_THRESHOLDS,
): 0 | 75 | 90 | 100 {
  if (usedPct === undefined) return 0;
  const reached = [...thresholds].sort((a, b) => a - b).filter((limit) => usedPct >= limit);
  return (reached[reached.length - 1] ?? 0) as 0 | 75 | 90 | 100;
}

/**
 * The tier of `workspaceId`. `normal` with no database access when the deployment does not enforce
 * degradation, and `normal` when the workspace has no row. One indexed read otherwise.
 */
export async function quotaTierFor(
  db: GenericDatabaseReader<DataModel>,
  workspaceId: string,
  env: Env = process.env,
): Promise<QuotaTier> {
  if (!usageDegradationEnforced(env)) return "normal";
  const row = await db
    .query("workspaceQuotas")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();
  return row?.tier ?? "normal";
}
