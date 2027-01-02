// First statement: `convex/tsconfig.json` loads no Node types, so `process.env` needs this
// module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel } from "../_generated/dataModel";
import { appError } from "./errors";

/**
 * Storage plans (decision 10): configuration, not a billing system. One table, in decimal units
 * (a "1 GB" plan is 1 000 000 000 bytes, as Notion and Jira quote theirs). `null` is unlimited.
 * The hosted deployment enforces them (`STORAGE_QUOTA_ENFORCED="true"`); a self-hosted or BYOC
 * deployment leaves the variable unset and inherits no cap at all.
 */
export const STORAGE_PLANS = {
  free: { label: "Free", bytes: 1_000_000_000 },
  pro: { label: "Pro", bytes: 250_000_000_000 },
  enterprise: { label: "Enterprise", bytes: null },
} as const satisfies Record<string, { label: string; bytes: number | null }>;

export type StoragePlan = keyof typeof STORAGE_PLANS;
export const STORAGE_PLAN_NAMES = Object.keys(STORAGE_PLANS) as StoragePlan[];

/** The plan of a workspace with no `workspaceQuotas` row, or a row with no `plan`. */
export const DEFAULT_STORAGE_PLAN: StoragePlan = "free";

type Env = Record<string, string | undefined>;
type Reader = GenericDatabaseReader<DataModel>;
type Writer = GenericDatabaseWriter<DataModel>;

/** Pure. On only when `STORAGE_QUOTA_ENFORCED` is exactly `"true"`. */
export const storageQuotaEnforced = (env: Env = process.env): boolean =>
  env.STORAGE_QUOTA_ENFORCED === "true";

/** Pure. The cap of a plan in bytes, or `null` for no cap. */
export const planLimitBytes = (plan: StoragePlan): number | null => STORAGE_PLANS[plan].bytes;

/** Pure. "512 MB", "250 GB": the decimal figure a refusal names. */
export function formatBytes(bytes: number): string {
  if (bytes >= 1e9) return `${trim(bytes / 1e9)} GB`;
  if (bytes >= 1e6) return `${trim(bytes / 1e6)} MB`;
  if (bytes >= 1e3) return `${trim(bytes / 1e3)} kB`;
  return `${bytes} B`;
}
const trim = (n: number): string => String(Math.round(n * 100) / 100);

/** The plan of a workspace: one indexed read of `workspaceQuotas`, `free` when nothing is set. */
export async function planOf(db: Reader, workspaceId: string): Promise<StoragePlan> {
  const row = await db
    .query("workspaceQuotas")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();
  return row?.plan ?? DEFAULT_STORAGE_PLAN;
}

/** What the counter of a workspace holds; the zero counter when it has no row yet. */
export async function storageUsageOf(
  db: Reader,
  workspaceId: string,
): Promise<{ bytes: number; files: number }> {
  const row = await db
    .query("workspaceStorage")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();
  return { bytes: row?.bytes ?? 0, files: row?.files ?? 0 };
}

/**
 * Moves the counter of a workspace by a signed amount of bytes and files, creating its row on the
 * first change. Every upload and every release goes through here, so it is the one place that writes
 * `workspaceStorage`; Convex serializes mutations that touch the same row, which is what makes two
 * concurrent reservations of the last free bytes safe. The counter never goes below zero.
 */
export async function adjustStorage(
  db: Writer,
  workspaceId: string,
  delta: { bytes: number; files: number },
): Promise<void> {
  if (delta.bytes === 0 && delta.files === 0) return;
  const row = await db
    .query("workspaceStorage")
    .withIndex("by_ws", (q) => q.eq("workspaceId", workspaceId))
    .first();
  if (row === null) {
    await db.insert("workspaceStorage", {
      workspaceId,
      bytes: Math.max(0, delta.bytes),
      files: Math.max(0, delta.files),
      updatedAt: Date.now(),
    });
    return;
  }
  await db.patch(row._id, {
    bytes: Math.max(0, row.bytes + delta.bytes),
    files: Math.max(0, row.files + delta.files),
    updatedAt: Date.now(),
  });
}

/**
 * Reserves `bytes` for one new file (decision 9). With `STORAGE_QUOTA_ENFORCED` unset it reads no
 * plan and refuses nothing, and only counts; with it on, a reservation that would push the
 * workspace past its plan throws `QUOTA_EXCEEDED` naming the limit, before the counter moves.
 * Read the counter and write it in the caller's one mutation: that is the whole race guard.
 */
export async function reserveStorage(
  db: Writer,
  workspaceId: string,
  bytes: number,
  env: Env = process.env,
): Promise<void> {
  if (storageQuotaEnforced(env)) {
    const plan = await planOf(db, workspaceId);
    const limit = planLimitBytes(plan);
    if (limit !== null) {
      const used = (await storageUsageOf(db, workspaceId)).bytes;
      if (used + bytes > limit) {
        throw appError(
          "QUOTA_EXCEEDED",
          `This workspace's ${STORAGE_PLANS[plan].label} plan holds ${formatBytes(limit)} of files and ${formatBytes(Math.max(0, limit - used))} is left`,
          { reason: "storage", field: "size", plan, limitBytes: limit, usedBytes: used },
        );
      }
    }
  }
  await adjustStorage(db, workspaceId, { bytes, files: 1 });
}

/** Gives back the reservation of one row that is gone (refused, abandoned, collected). */
export const releaseStorage = (db: Writer, workspaceId: string, bytes: number): Promise<void> =>
  adjustStorage(db, workspaceId, { bytes: -bytes, files: -1 });
