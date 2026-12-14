import type { GenericDatabaseWriter, GenericDatabaseReader } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appError } from "./errors";
import type { Access } from "./guard";

/** Layer 7.0 spike scaffolding. The whole surface refuses unless the deployment sets this variable. */
export function requireSpikeEnabled(access: Access): void {
  if (process.env.DOCS_OT_SPIKE !== "1") throw appError("NOT_FOUND", "Not available");
  if (access.actor.kind !== "member") {
    throw appError("FORBIDDEN", "A member must do this", { reason: "agent" });
  }
}

const DOC_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** `docId` is client input: bounded, and prefixed with the verified workspace on the server. */
export function spikeDocKey(access: Access, docId: string): string {
  if (!DOC_ID.test(docId)) throw appError("VALIDATION", "Invalid document id");
  return `${access.workspaceId}:${docId}`;
}

/** The id the sync component stores a document's steps under, one per handover epoch. */
export function componentDocId(docKey: string, otEpoch: number): string {
  return `${docKey}:${otEpoch}`;
}

export type SpikeCtx = {
  access: Access;
  sys: { db: GenericDatabaseReader<DataModel> };
};
export type SpikeWriteCtx = {
  access: Access;
  sys: { db: GenericDatabaseWriter<DataModel> };
};

export async function loadSpikeRow(
  ctx: SpikeCtx,
  docKey: string,
): Promise<Doc<"docOtSpike"> | null> {
  return await ctx.sys.db
    .query("docOtSpike")
    .withIndex("by_doc", (q) => q.eq("workspaceId", ctx.access.workspaceId).eq("docKey", docKey))
    .first();
}

/**
 * The row of a document whose OT session is live at `otEpoch`, else `CONFLICT` with `reason`
 * `OT_INACTIVE` (a client that holds a stale epoch must re-enter through `enterOt`).
 */
export async function requireOtSession(
  ctx: SpikeCtx,
  docKey: string,
  otEpoch: number,
): Promise<Doc<"docOtSpike"> & { otSession: NonNullable<Doc<"docOtSpike">["otSession"]> }> {
  const row = await loadSpikeRow(ctx, docKey);
  if (row === null) throw appError("NOT_FOUND", "Document not found");
  if (row.otSession === undefined || row.otEpoch !== otEpoch) {
    throw appError("CONFLICT", "No live OT session at this epoch", {
      reason: "OT_INACTIVE",
      otEpoch: row.otEpoch,
    });
  }
  return { ...row, otSession: row.otSession };
}

/** After the last step: 5 s to materialize, 60 s of grace before the session closes. */
export const MATERIALIZE_DELAY_MS = 5_000;
export const SESSION_GRACE_MS = 60_000;
