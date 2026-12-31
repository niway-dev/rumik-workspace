import { AUDIT_RETENTION_MS } from "@rumik/domain/audit";
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";

export const AUDIT_PRUNE_BATCH_SIZE = 200;

export const pruneAuditEvents = internalMutation({
  args: {},
  handler: async (ctx): Promise<{ deleted: number; more: boolean }> => {
    const cutoff = Date.now() - AUDIT_RETENTION_MS;
    const rows = await ctx.db
      .query("auditEvents")
      .withIndex("by_at", (q) => q.lt("at", cutoff))
      .take(AUDIT_PRUNE_BATCH_SIZE);
    for (const row of rows) await ctx.db.delete(row._id);
    const more = rows.length === AUDIT_PRUNE_BATCH_SIZE;
    if (more) {
      await ctx.scheduler.runAfter(0, internal.auditRetention.pruneAuditEvents, {});
    }
    return { deleted: rows.length, more };
  },
});
