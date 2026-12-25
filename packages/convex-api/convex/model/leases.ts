import { newLogicalId, type ScopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import { internal } from "../_generated/api";
import { appError } from "../lib/errors";
import { appendOperationWith, type Access } from "../lib/guard";
import { formatIssueKey } from "../lib/issueKey";
import { canRead, canWrite } from "../lib/policy";
import { toLogicalRow } from "../lib/rootKinds";
import { requireMemberActor } from "./access";
import { loadIssue, workspaceOf, type OperationMeta } from "./issues";
import { emitNotification } from "./notifications";
import {
  asMemberAccess,
  findReplay,
  notificationActor,
  requireLogicalId,
  type ReadCtx,
  type WriteCtx,
} from "./shared";

const MINUTE = 60_000;
const DEFAULT_TTL_MINUTES = 15;
const MAX_TTL_MINUTES = 60;
const MAX_RUN_URL_LENGTH = 2048;
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

export type LeaseHolder = NonNullable<Doc<"issueLeases">["holder"]>;

/** What a caller sees of a lease: the holder and the issue, never `tokenHash` or `expireJobId`. */
export type LeaseView = {
  id: string;
  issueId: string;
  rev: number;
  holder: LeaseHolder | null;
};

export function toLeaseView(row: Doc<"issueLeases">): LeaseView {
  return { id: row.id, issueId: row.issueId, rev: row.rev, holder: row.holder ?? null };
}

/** Whole minutes, 1 to 60; the default is 15. */
export function validateTtlMinutes(minutes?: number): number {
  if (minutes === undefined) return DEFAULT_TTL_MINUTES;
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > MAX_TTL_MINUTES) {
    throw appError("VALIDATION", "ttlMinutes must be a whole number from 1 to 60", {
      field: "ttlMinutes",
    });
  }
  return minutes;
}

/**
 * An absolute `https:` URL, or `http:` on `localhost` or `127.0.0.1`, of at most 2048 characters,
 * with no `user:password@` part (`https://ci.example.com@evil.example/` reads as one host and
 * opens another).
 * Anything else (`javascript:`, `data:`, `file:`, `tauri:`, a relative path, an unparsable string)
 * is `VALIDATION`: clients render the value as a link.
 */
export function validateRunUrl(value?: string): string | undefined {
  if (value === undefined) return undefined;
  const invalid = () =>
    appError("VALIDATION", "runUrl must be an https URL (http only on localhost)", {
      field: "runUrl",
    });
  if (value.length > MAX_RUN_URL_LENGTH) throw invalid();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid();
  }
  const ok =
    url.username === "" &&
    url.password === "" &&
    (url.protocol === "https:" || (url.protocol === "http:" && LOCAL_HOSTS.has(url.hostname)));
  if (!ok) throw invalid();
  return value;
}

/** The issue's live (not archived) lease row, or `null`. */
export async function findLeaseRow(
  ctx: Pick<ReadCtx, "db">,
  access: Access,
  issueId: string,
): Promise<Doc<"issueLeases"> | null> {
  const rows = await ctx.db
    .query("issueLeases")
    .withIndex("by_issue", (q) => q.eq("workspaceId", access.workspaceId).eq("issueId", issueId))
    .collect();
  return rows.find((row) => row.archivedAt === undefined) ?? null;
}

const isLive = (holder: LeaseHolder | undefined, now: number): holder is LeaseHolder =>
  holder !== undefined && holder.expiresAt > now;

function requireLeaseKey(access: Access): { agentName: string; delegatorId: string } {
  const key = access.agentKey;
  if (key === undefined || !key.scopes.includes("lease") || access.onBehalfOf === undefined) {
    throw appError("FORBIDDEN", "This key cannot hold leases", { reason: "scope" });
  }
  return { agentName: key.agentName, delegatorId: access.onBehalfOf.id };
}

/**
 * The stored operation of an earlier call with this `operationId` on a lease of `issueId`, or
 * `null`. `kinds` are the operation kinds this call may have written; any other use of the id is
 * `CONFLICT` (through `findReplay`, or because the lease belongs to another issue).
 */
async function findLeaseReplay(
  ctx: WriteCtx,
  access: Access,
  operationId: string,
  issueId: string,
  kinds: readonly ("create" | "update")[],
): Promise<{ op: Doc<"operations">; lease: Doc<"issueLeases"> } | null> {
  const peek = await ctx.sys.db
    .query("operations")
    .withIndex("by_operation_id", (q) => q.eq("operationId", operationId))
    .first();
  if (peek === null) return null;
  const kind = kinds.find((candidate) => candidate === peek.kind) ?? kinds[kinds.length - 1]!;
  const op = await findReplay(ctx, access, operationId, { kind, rootKind: "issueLease" });
  if (op === null) return null;
  // A replay is the same caller's own retry: another actor reusing the id is a conflict, never a
  // read of the first caller's lease.
  const sameActor = op.actor.kind === access.actor.kind && op.actor.id === access.actor.id;
  const lease = await ctx.db
    .query("issueLeases")
    .withIndex("by_logical_id", (q) => q.eq("id", op.rootId))
    .first();
  if (!sameActor || lease === null || lease.issueId !== issueId) {
    throw appError("CONFLICT", "operationId was used by another operation", { operationId });
  }
  return { op, lease };
}

type Terms = { holder: LeaseHolder; tokenHash: string };

/**
 * Tells the issue's assignee that an agent claimed or released a lease on it. A member force
 * release is attributed to that member, never to the agent they stopped, and every event carries
 * its own preview so claim and release cannot read alike.
 */
async function emitLeaseNotification(
  ctx: WriteCtx,
  access: Access,
  issue: Doc<"issues">,
  event: { agentName: string; preview: string; forceRelease?: boolean },
): Promise<void> {
  if (issue.assigneeMemberId === undefined) return;
  const workspace = await workspaceOf(ctx, access);
  const forceRelease = event.forceRelease === true;
  await emitNotification(ctx, asMemberAccess(access), {
    recipientMemberId: issue.assigneeMemberId,
    ...notificationActor(access),
    ...(forceRelease ? {} : { actorAgentName: event.agentName }),
    kind: "agent_lease",
    bucket: "waiting",
    issueId: issue.id,
    teamId: issue.teamId,
    issueKey: formatIssueKey(workspace.issuePrefix, issue.number),
    issueTitle: issue.title,
    preview: event.preview,
  });
}

/**
 * Cancels the row's pending expiry job. A job that already ran, failed or was purged (Convex
 * keeps finished jobs for a limited time) cannot be cancelled and would throw, so only a pending
 * one is.
 */
async function cancelExpiry(ctx: WriteCtx, row: Doc<"issueLeases">): Promise<void> {
  if (row.expireJobId === undefined) return;
  const job = await ctx.db.system.get(row.expireJobId);
  if (job !== null && job.state.kind === "pending") await ctx.scheduler.cancel(row.expireJobId);
}

/**
 * Sets or clears the holder of an existing row: cancels the previous expiry job, schedules a new
 * one when `next` is a holder, bumps only the lease row's `rev` and writes one `update` operation
 * on the lease root (the issue is never touched).
 */
async function changeHolder(
  ctx: WriteCtx,
  row: Doc<"issueLeases">,
  operationId: string,
  next: Terms | null,
): Promise<Doc<"issueLeases">> {
  const now = Date.now();
  const rev = row.rev + 1;
  await cancelExpiry(ctx, row);
  const expireJobId =
    next === null
      ? undefined
      : await ctx.scheduler.runAt(next.holder.expiresAt, internal.leases.expire, {
          leaseId: row._id,
          tokenHash: next.tokenHash,
          expiresAt: next.holder.expiresAt,
        });
  await ctx.db.patch(row._id, {
    holder: next?.holder,
    tokenHash: next?.tokenHash,
    expireJobId,
    rev,
    updatedAt: now,
  });
  await ctx.sys.appendOperation({
    operationId,
    kind: "update",
    scopeKey: row.scopeKey as ScopeKey,
    rootKind: "issueLease",
    rootId: row.id,
    rootRev: rev,
    entityKind: "issueLease",
    entityId: row.id,
    patch: { holder: next?.holder ?? null, updatedAt: now },
  });
  return (await ctx.db.get(row._id))!;
}

type LeaseResult = { lease: LeaseView; replayed: boolean };

/**
 * An agent claims the issue's lease. Needs the `lease` scope and write access to the issue's team;
 * an archived issue and another agent's unexpired lease are `CONFLICT` (`archived`, `leased`). The
 * same token claiming again is a retry and succeeds. `tokenHash` is the SHA-256 of the caller's
 * token: the raw token never reaches a mutation.
 */
export async function claimLease(
  ctx: WriteCtx,
  access: Access,
  input: {
    issue: Doc<"issues">;
    operationId: string;
    tokenHash: string;
    ttlMinutes?: number;
    runUrl?: string;
  },
): Promise<LeaseResult> {
  const { issue } = input;
  const { agentName, delegatorId } = requireLeaseKey(access);
  if (!canWrite(access, issue.scopeKey)) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  const ttl = validateTtlMinutes(input.ttlMinutes);
  const runUrl = validateRunUrl(input.runUrl);
  const replay = await findLeaseReplay(ctx, access, input.operationId, issue.id, [
    "create",
    "update",
  ]);
  if (replay !== null) {
    // A claim never clears the holder: a release's operationId reused here is a different call.
    if ((replay.op.patch as { holder?: unknown }).holder === null) {
      throw appError("CONFLICT", "operationId was used by another operation", {
        operationId: input.operationId,
      });
    }
    return { lease: toLeaseView(replay.lease), replayed: true };
  }
  requireLogicalId(input.operationId, "operationId");
  if (issue.archivedAt !== undefined) {
    throw appError("CONFLICT", "The issue is archived", { reason: "archived" });
  }

  const now = Date.now();
  const row = await findLeaseRow(ctx, access, issue.id);
  const current = row?.holder;
  const mine =
    row !== null &&
    current !== undefined &&
    row.tokenHash === input.tokenHash &&
    current.agentId === access.actor.id;
  if (isLive(current, now) && !mine) {
    throw appError("CONFLICT", "Another agent holds a lease on this issue", { reason: "leased" });
  }
  const expiresAt = now + ttl * MINUTE;
  const holder: LeaseHolder = {
    agentId: access.actor.id,
    agentName,
    onBehalfOfMemberId: delegatorId,
    claimedAt: mine ? current.claimedAt : now,
    expiresAt,
    ...(runUrl === undefined ? {} : { runUrl }),
  };

  if (row !== null) {
    const updated = await changeHolder(ctx, row, input.operationId, {
      holder,
      tokenHash: input.tokenHash,
    });
    if (!mine) {
      await emitLeaseNotification(ctx, access, issue, {
        agentName: holder.agentName,
        preview: "Claimed the lease",
      });
    }
    return { lease: toLeaseView(updated), replayed: false };
  }

  const id = await ctx.db.insert("issueLeases", {
    id: newLogicalId(),
    workspaceId: access.workspaceId,
    scopeKey: issue.scopeKey,
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: access.actor,
    issueId: issue.id,
    holder,
    tokenHash: input.tokenHash,
  });
  const expireJobId = await ctx.scheduler.runAt(expiresAt, internal.leases.expire, {
    leaseId: id,
    tokenHash: input.tokenHash,
    expiresAt,
  });
  await ctx.db.patch(id, { expireJobId });
  const created = (await ctx.db.get(id))!;
  await ctx.sys.appendOperation({
    operationId: input.operationId,
    kind: "create",
    scopeKey: created.scopeKey as ScopeKey,
    rootKind: "issueLease",
    rootId: created.id,
    rootRev: created.rev,
    entityKind: "issueLease",
    entityId: created.id,
    patch: toLogicalRow("issueLeases", created),
  });
  await emitLeaseNotification(ctx, access, issue, {
    agentName: holder.agentName,
    preview: "Claimed the lease",
  });
  return { lease: toLeaseView(created), replayed: false };
}

/** What a renew or a release needs: the key, the issue and write access to it, then the replay. */
async function loadHeldLease(
  ctx: WriteCtx,
  access: Access,
  input: { issueId: string; operationId: string },
  holderCleared: boolean,
): Promise<
  | { replay: Doc<"issueLeases"> }
  | { replay: null; issue: Doc<"issues">; row: Doc<"issueLeases"> | null }
> {
  requireLeaseKey(access);
  const issue = await loadIssue(ctx, access, input.issueId);
  if (!canWrite(access, issue.scopeKey)) {
    throw appError("FORBIDDEN", "No write access to this team");
  }
  const replay = await findLeaseReplay(ctx, access, input.operationId, issue.id, ["update"]);
  if (replay !== null) {
    // A release writes `holder: null`, a renewal a holder: the other kind of call is a reuse.
    if (((replay.op.patch as { holder?: unknown }).holder === null) !== holderCleared) {
      throw appError("CONFLICT", "operationId was used by another operation", {
        operationId: input.operationId,
      });
    }
    return { replay: replay.lease };
  }
  requireLogicalId(input.operationId, "operationId");
  // A release stays allowed on a trashed issue; a renewal does not.
  if (!holderCleared && issue.deletedAt !== undefined) {
    throw appError("CONFLICT", "The issue is in the Trash", { reason: "deleted" });
  }
  return { replay: null, issue, row: await findLeaseRow(ctx, access, issue.id) };
}

/**
 * The holder renews: `expiresAt = now + ttl` (set, not added), an optional new `runUrl`. Needs the
 * token, the `lease` scope and current write access; a missing or expired holder is `CONFLICT`
 * (`expired`), a wrong token `FORBIDDEN` (`token`).
 */
export async function renewLease(
  ctx: WriteCtx,
  access: Access,
  input: {
    issueId: string;
    operationId: string;
    tokenHash: string;
    ttlMinutes?: number;
    runUrl?: string;
  },
): Promise<LeaseResult> {
  const ttl = validateTtlMinutes(input.ttlMinutes);
  const runUrl = validateRunUrl(input.runUrl);
  const loaded = await loadHeldLease(ctx, access, input, false);
  if (loaded.replay !== null) return { lease: toLeaseView(loaded.replay), replayed: true };
  const { row } = loaded;
  const now = Date.now();
  const current = row?.holder;
  if (row === null || current === undefined) {
    throw appError("CONFLICT", "The lease expired", { reason: "expired" });
  }
  if (row.tokenHash !== input.tokenHash || current.agentId !== access.actor.id) {
    throw appError("FORBIDDEN", "Wrong lease token", { reason: "token" });
  }
  if (current.expiresAt <= now) {
    throw appError("CONFLICT", "The lease expired", { reason: "expired" });
  }
  const holder: LeaseHolder = {
    ...current,
    expiresAt: now + ttl * MINUTE,
    ...(runUrl === undefined ? {} : { runUrl }),
  };
  const updated = await changeHolder(ctx, row, input.operationId, {
    holder,
    tokenHash: input.tokenHash,
  });
  return { lease: toLeaseView(updated), replayed: false };
}

/** The holder releases. An expired but uncleared holder may still be released. */
export async function releaseAgentLease(
  ctx: WriteCtx,
  access: Access,
  input: { issueId: string; operationId: string; tokenHash: string },
): Promise<LeaseResult> {
  const loaded = await loadHeldLease(ctx, access, input, true);
  if (loaded.replay !== null) return { lease: toLeaseView(loaded.replay), replayed: true };
  const { row } = loaded;
  if (row === null || row.holder === undefined) {
    throw appError("CONFLICT", "No agent holds this lease", { reason: "not_held" });
  }
  if (row.tokenHash !== input.tokenHash || row.holder.agentId !== access.actor.id) {
    throw appError("FORBIDDEN", "Wrong lease token", { reason: "token" });
  }
  const agentName = row.holder.agentName;
  const updated = await changeHolder(ctx, row, input.operationId, null);
  await emitLeaseNotification(ctx, access, loaded.issue, {
    agentName,
    preview: "Released the lease",
  });
  return { lease: toLeaseView(updated), replayed: false };
}

/**
 * Force release, a member's act (governance): an admin, the lead of the issue's team or the
 * delegating member of the current holder clears the holder. No holder is a no-op.
 */
export async function releaseLease(
  ctx: WriteCtx,
  access: Access,
  input: { issueId: string; operationId: string },
): Promise<{ released: boolean }> {
  requireMemberActor(access);
  const issue = await loadIssue(ctx, access, input.issueId);
  if (!canRead(access, issue.scopeKey)) throw appError("NOT_FOUND", "Issue not found");
  // A retry finds the member's own earlier release, whoever may release now.
  const replay = await findLeaseReplay(ctx, access, input.operationId, issue.id, ["update"]);
  if (replay !== null) {
    const { op } = replay;
    if (
      (op.patch as { holder?: unknown }).holder !== null ||
      op.actor.kind !== "member" ||
      op.actor.id !== access.member.id
    ) {
      throw appError("CONFLICT", "operationId was used by another operation", {
        operationId: input.operationId,
      });
    }
    return { released: true };
  }
  const row = await findLeaseRow(ctx, access, issue.id);
  const manager = access.isAdmin || access.leadTeamIds.has(issue.teamId);
  const delegator = row?.holder?.onBehalfOfMemberId === access.member.id;
  if (!manager && !delegator) {
    throw appError(
      "FORBIDDEN",
      "Only an admin, the team lead or the delegating member can release",
    );
  }
  if (row === null || row.holder === undefined) return { released: false };
  requireLogicalId(input.operationId, "operationId");
  const agentName = row.holder.agentName;
  await changeHolder(ctx, row, input.operationId, null);
  await emitLeaseNotification(ctx, access, issue, {
    agentName,
    preview: `Stopped ${agentName}'s lease`,
    forceRelease: true,
  });
  return { released: true };
}

/**
 * Used by a move: clears the row's holder and archives it in its own (old) scope, with one
 * `archive` operation. The row never changes scope: a later claim inserts a fresh row.
 */
export async function archiveLeaseRow(
  ctx: WriteCtx,
  access: Access,
  row: Doc<"issueLeases">,
  meta: OperationMeta,
): Promise<void> {
  const now = Date.now();
  const rev = row.rev + 1;
  await cancelExpiry(ctx, row);
  await ctx.db.patch(row._id, {
    holder: undefined,
    tokenHash: undefined,
    expireJobId: undefined,
    archivedAt: now,
    rev,
    updatedAt: now,
  });
  await appendOperationWith(ctx.sys.db, access.workspaceId, meta.actor, {
    operationId: `${meta.operationId}:lease`,
    source: meta.source,
    onBehalfOf: meta.onBehalfOf,
    kind: "archive",
    scopeKey: row.scopeKey as ScopeKey,
    rootKind: "issueLease",
    rootId: row.id,
    rootRev: rev,
    entityKind: "issueLease",
    entityId: row.id,
    patch: { archivedAt: now, holder: null },
  });
}
