import type { GenericDatabaseReader } from "convex/server";
import type { AuditAction, AuditActor, AuditOutcome, AuditTarget } from "@rumik/domain/audit";
import type { DataModel, Doc } from "../_generated/dataModel";
import type { Access } from "../lib/guard";
import { requireAdmin, requireMemberActor } from "./access";

const PAGE_SIZE = 50;

type AuditNameKind = "member" | "agent" | "team" | "workspace" | "doc" | "repo_link";

type AuditReadCtx = {
  sys: {
    db: GenericDatabaseReader<DataModel>;
    auditName(kind: AuditNameKind, id: string): Promise<string | null>;
  };
};

export type AuditEventView = {
  at: number;
  action: AuditAction;
  actor: AuditActor;
  actorName: string;
  onBehalfOf?: AuditActor;
  onBehalfOfName?: string;
  target?: AuditTarget;
  targetName?: string | null;
  outcome: AuditOutcome;
  metadata?: NonNullable<Doc<"auditEvents">["metadata"]>;
};

async function actorNameOf(ctx: AuditReadCtx, actor: AuditActor): Promise<string> {
  switch (actor.kind) {
    case "member":
      return (await ctx.sys.auditName("member", actor.id)) ?? "Deleted user";
    case "agent":
      return (await ctx.sys.auditName("agent", actor.id)) ?? "Deleted agent";
    case "operator":
      return actor.id === "unknown" ? "Operator (unknown)" : "Operator";
    case "user":
      return actor.id === "unknown" ? "Unknown user" : "User";
    case "system":
      return "System";
  }
}

async function targetNameOf(ctx: AuditReadCtx, target: AuditTarget): Promise<string | null> {
  switch (target.kind) {
    case "member":
      return (await ctx.sys.auditName("member", target.id)) ?? "Deleted user";
    case "agent":
      return (await ctx.sys.auditName("agent", target.id)) ?? "Deleted agent";
    case "team":
      return (await ctx.sys.auditName("team", target.id)) ?? "Deleted team";
    case "workspace":
      return (await ctx.sys.auditName("workspace", target.id)) ?? "Deleted workspace";
    case "doc":
      return (await ctx.sys.auditName("doc", target.id)) ?? "Deleted doc";
    case "repo_link":
      return (await ctx.sys.auditName("repo_link", target.id)) ?? "Deleted repository";
    default:
      return null;
  }
}

/** The workspace's security log, newest first, one page at a time. Owner and admin only; never an agent. */
export async function listAuditEvents(
  ctx: AuditReadCtx,
  access: Access,
  input: { cursor?: string | null },
): Promise<{ page: AuditEventView[]; isDone: boolean; continueCursor: string }> {
  requireMemberActor(access);
  requireAdmin(access);
  const result = await ctx.sys.db
    .query("auditEvents")
    .withIndex("by_ws_at", (q) => q.eq("workspaceId", access.workspaceId))
    .order("desc")
    .paginate({ numItems: PAGE_SIZE, cursor: input.cursor ?? null });
  const page: AuditEventView[] = [];
  for (const row of result.page) {
    const actorName = await actorNameOf(ctx, row.actor);
    const onBehalfOfName =
      row.onBehalfOf === undefined ? undefined : await actorNameOf(ctx, row.onBehalfOf);
    const targetName = row.target === undefined ? undefined : await targetNameOf(ctx, row.target);
    page.push({
      at: row.at,
      action: row.action,
      actor: row.actor,
      actorName,
      ...(row.onBehalfOf === undefined ? {} : { onBehalfOf: row.onBehalfOf }),
      ...(onBehalfOfName === undefined ? {} : { onBehalfOfName }),
      ...(row.target === undefined ? {} : { target: row.target }),
      ...(targetName === undefined ? {} : { targetName }),
      outcome: row.outcome,
      ...(row.metadata === undefined ? {} : { metadata: row.metadata }),
    });
  }
  return { page, isDone: result.isDone, continueCursor: result.continueCursor };
}
