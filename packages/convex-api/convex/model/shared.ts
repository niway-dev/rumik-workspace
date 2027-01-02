import { isLogicalId, parseScopeKey, ScopeKeyError } from "@rumik/domain/scope";
import type { GenericDatabaseReader, GenericDatabaseWriter, Scheduler } from "convex/server";
import type { DataModel, Doc, Id } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access, AppendOperationInput, RawLookups, Sys } from "../lib/guard";
import type { ClearDocLinksRequest } from "../lib/issueDocLinks";

export type ReadCtx = {
  db: GenericDatabaseReader<DataModel>;
  sys: { db: GenericDatabaseReader<DataModel> };
};

export type PublishUndoCtx = ReadCtx & { sys: Pick<RawLookups, "publishUndo"> };

export type WriteCtx = {
  db: GenericDatabaseWriter<DataModel>;
  /** The mutation's scheduler: a lease's expiry job is scheduled and cancelled through it. */
  scheduler: Scheduler;
  sys: {
    db: GenericDatabaseWriter<DataModel>;
    appendOperation: (op: AppendOperationInput) => Promise<{ seq: number }>;
    allocateIssueNumber: () => Promise<number>;
    allocateDocNumber: () => Promise<number>;
    canWriteDoc: (docId: string) => Promise<boolean>;
    noteIdUsed: (noteId: string) => Promise<boolean>;
    viewIdUsed: (viewId: string) => Promise<boolean>;
    patchDocOt: (
      docId: string,
      fields: { otEpoch?: number; otSession: Doc<"docs">["otSession"] },
    ) => Promise<void>;
    refreshDocGrantSnapshots: (docId: string) => Promise<number>;
    revokeDocGrants: (docId: string, granteeTeamId?: string) => Promise<number>;
    publishUndo: RawLookups["publishUndo"];
    parkDraftEra: (undo: { id: string; docId: string }) => Promise<void>;
    unparkDraftEra: (undo: Doc<"docPublishUndos">) => Promise<void>;
    docIdUsed: (
      rootKind: "doc" | "docFolder" | "docGrant" | "changeset",
      id: string,
    ) => Promise<boolean>;
    reviveDocGrant: (
      rowId: Id<"docGrants">,
      fields: Partial<Omit<Doc<"docGrants">, "_id" | "_creationTime">>,
    ) => Promise<void>;
    docGrantRows: (docId: string) => Promise<Doc<"docGrants">[]>;
    teamCanReadDoc: (docId: string, teamId: string) => Promise<boolean>;
    clearUnreadableSpecDocLinks: (docId: string, removal: ClearDocLinksRequest) => Promise<number>;
    revokeAgentKeysOfMember: (memberId: string) => Promise<number>;
    revokeInvitationsOfMember: (memberId: string, options?: { role?: "admin" }) => Promise<number>;
    sprintHasIssues: (sprintId: string) => Promise<boolean>;
    issueScope: RawLookups["issueScope"];
    docRoot: RawLookups["docRoot"];
    insertNotification: (row: Omit<Doc<"notifications">, "_id" | "_creationTime">) => Promise<void>;
    newAgentTeam: Sys["newAgentTeam"];
  };
};

/**
 * The same access seen as its member (the delegating member for an agent). Internal server
 * helpers that refuse a raw agent (the notification emitter) receive this view, while `ctx.sys`
 * still stamps the real actor on the operation it writes.
 */
export function asMemberAccess(access: Access): Access {
  return access.actor.kind === "member"
    ? access
    : { ...access, actor: { kind: "member", id: access.member.id } };
}

/** The actor fields of a notification: the acting member, plus the agent's name for an agent call. */
export function notificationActor(access: Access): {
  actorMemberId: string;
  actorAgentName?: string;
} {
  return {
    actorMemberId: access.member.id,
    ...(access.actor.kind === "agent"
      ? { actorAgentName: access.agentKey?.agentName ?? access.actor.id }
      : {}),
  };
}

/** `operationId` and every client-minted id must be a UUIDv7. */
export function requireLogicalId(value: string, field: string): void {
  if (!isLogicalId(value)) throw appError("VALIDATION", `${field} must be a UUIDv7`, { field });
}

/** A row without Convex's system fields, which a client must never see. */
export function stripSystem<T extends { _id: unknown; _creationTime: number }>(
  row: T,
): Omit<T, "_id" | "_creationTime"> {
  const { _id, _creationTime, ...rest } = row;
  return rest;
}

/**
 * The stored operation of an earlier call with this `operationId`, or `null`. A row of another
 * workspace, of another kind or root kind, of another scope or (when `rootId` is given) of another
 * root is `CONFLICT`. Callers run it after the target and write checks, so a replay never skips
 * `NOT_FOUND` or `FORBIDDEN`; the format of an unknown `operationId` is checked by the caller with
 * `requireLogicalId` once this returns `null`.
 */
export async function findReplay(
  ctx: { sys: { db: GenericDatabaseReader<DataModel> } },
  access: Access,
  operationId: string,
  expected: { kind: string; rootKind: string; rootId?: string; scopeKey?: string },
): Promise<Doc<"operations"> | null> {
  const op = await ctx.sys.db
    .query("operations")
    .withIndex("by_operation_id", (q) => q.eq("operationId", operationId))
    .first();
  if (op === null) return null;
  if (
    op.workspaceId !== access.workspaceId ||
    op.kind !== expected.kind ||
    op.rootKind !== expected.rootKind ||
    (expected.rootId !== undefined && op.rootId !== expected.rootId) ||
    (expected.scopeKey !== undefined && op.scopeKey !== expected.scopeKey)
  ) {
    throw appError("CONFLICT", "operationId was used by another operation", { operationId });
  }
  return op;
}

/**
 * The caller's own earlier operation under `operationId`, or `null`; `CONFLICT` when the id belongs
 * to another actor or to another kind of operation.
 */
export async function requireOwnOperation(
  ctx: ReadCtx,
  access: Access,
  operationId: string,
  expected: { kind: string; rootKind: string; rootId?: string; scopeKey?: string },
): Promise<Doc<"operations"> | null> {
  const earlier = await findReplay(ctx, access, operationId, expected);
  if (
    earlier !== null &&
    (earlier.actor.kind !== access.actor.kind || earlier.actor.id !== access.actor.id)
  ) {
    throw appError("CONFLICT", "operationId was used by another operation", { operationId });
  }
  return earlier;
}

/** `ws` or `team:<id>`; a malformed key or a `user:` scope is `VALIDATION`. */
export function parseContentScope(
  value: string,
  field = "scopeKey",
): { kind: "ws" } | { kind: "team"; teamId: string } {
  try {
    const parsed = parseScopeKey(value);
    if (parsed.kind === "ws" || parsed.kind === "team") return parsed;
  } catch (error) {
    if (!(error instanceof ScopeKeyError)) throw error;
  }
  throw appError("VALIDATION", `${field} must be "ws" or a team scope`, { field });
}

/** Case-insensitive name uniqueness among `names` (the rows' names, without the row being renamed). */
export function assertNameFree(names: string[], name: string): void {
  const wanted = name.toLowerCase();
  if (names.some((existing) => existing.toLowerCase() === wanted)) {
    throw appError("VALIDATION", "This name is already taken", { field: "name" });
  }
}
