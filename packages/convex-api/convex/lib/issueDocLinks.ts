import type { Actor, OperationSource, ScopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseReader, GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appError } from "./errors";
import type { AppendOperationInput } from "./guard";
import type { DocRemoval, DocRemovalReason } from "./validators";

type Reader = GenericDatabaseReader<DataModel>;
type Writer = GenericDatabaseWriter<DataModel>;

export const MAX_ISSUE_DOC_IDS = 20;

/** The capability `normalizeIssueDocIdsForCreate` and `resolveIssueDocIdsUpdate` need. */
export type DocValidationCtx = {
  sys: { teamCanReadDoc(docId: string, teamId: string): Promise<boolean> };
};

export type IssueDocIdsCurrent = { docIds?: readonly string[]; specDocId?: string };
export type IssueDocIdsPatch = { docIds?: readonly string[]; specDocId?: string | null };

export type IssueDocIdsUpdate =
  | { changed: false }
  | { changed: true; value: string[] | undefined; opValue: string[] | null };

export type ClearDocLinksRequest = { reason: DocRemovalReason; sourceTeamId?: string };

function dedupeKeepOrder(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

function sameOrder(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id, index) => id === b[index]);
}

async function validateReadable(
  ctx: DocValidationCtx,
  teamId: string,
  docIds: readonly string[],
): Promise<void> {
  for (const id of docIds) {
    if (!(await ctx.sys.teamCanReadDoc(id, teamId))) {
      throw appError("VALIDATION", "docIds must be documents the whole team can read", {
        field: "docIds",
      });
    }
  }
}

function assertLimit(docIds: readonly string[]): void {
  if (docIds.length > MAX_ISSUE_DOC_IDS) {
    throw appError("VALIDATION", `an issue links at most ${MAX_ISSUE_DOC_IDS} documents`, {
      field: "docIds",
    });
  }
}

/** Create normalization: duplicates and order, then the cap, the spec conflict and readability. */
export async function normalizeIssueDocIdsForCreate(
  ctx: DocValidationCtx,
  teamId: string,
  input: { docIds?: readonly string[]; specDocId?: string },
): Promise<string[] | undefined> {
  if (input.docIds === undefined) return undefined;
  const docIds = dedupeKeepOrder(input.docIds);
  assertLimit(docIds);
  if (input.specDocId !== undefined && docIds.includes(input.specDocId)) {
    throw appError("VALIDATION", "docIds cannot contain specDocId", { field: "docIds" });
  }
  await validateReadable(ctx, teamId, docIds);
  return docIds.length > 0 ? docIds : undefined;
}

/**
 * Update normalization on the values after the patch. A spec-only patch removes its id from a
 * stored `docIds`; a `docIds`-only patch drops the stored spec id silently. `value` is the stored
 * list (`undefined` when empty); `opValue` is what the operation patch carries (`null` only when
 * a non-empty list became empty).
 */
export async function resolveIssueDocIdsUpdate(
  ctx: DocValidationCtx,
  teamId: string,
  current: IssueDocIdsCurrent,
  patch: IssueDocIdsPatch,
): Promise<IssueDocIdsUpdate> {
  const stored = current.docIds ?? [];
  if (patch.docIds !== undefined) {
    let docIds = dedupeKeepOrder(patch.docIds);
    if (patch.specDocId !== undefined) {
      const specDocId = patch.specDocId ?? undefined;
      if (specDocId !== undefined && docIds.includes(specDocId)) {
        throw appError("VALIDATION", "docIds cannot contain specDocId", { field: "docIds" });
      }
    } else if (current.specDocId !== undefined) {
      docIds = docIds.filter((id) => id !== current.specDocId);
    }
    assertLimit(docIds);
    await validateReadable(ctx, teamId, docIds);
    if (sameOrder(docIds, stored)) return { changed: false };
    return {
      changed: true,
      value: docIds.length > 0 ? docIds : undefined,
      opValue: docIds.length > 0 ? docIds : null,
    };
  }
  if (patch.specDocId !== undefined) {
    const specDocId = patch.specDocId ?? undefined;
    if (specDocId !== undefined && stored.includes(specDocId)) {
      const docIds = stored.filter((id) => id !== specDocId);
      return {
        changed: true,
        value: docIds.length > 0 ? docIds : undefined,
        opValue: docIds.length > 0 ? docIds : null,
      };
    }
  }
  return { changed: false };
}

/** Replaces every `issueDocLinks` row of the issue with one per document id, in order. */
export async function syncIssueDocLinks(
  db: Writer,
  workspaceId: string,
  issueId: string,
  docIds: readonly string[],
): Promise<void> {
  const existing = await issueDocLinksForIssue(db, workspaceId, issueId);
  for (const row of existing) await deleteIssueDocLink(db, row);
  for (const docId of dedupeKeepOrder(docIds)) {
    await db.insert("issueDocLinks", { workspaceId, issueId, docId });
  }
}

export async function issueDocLinksForIssue(
  db: Reader,
  workspaceId: string,
  issueId: string,
): Promise<Doc<"issueDocLinks">[]> {
  return await db
    .query("issueDocLinks")
    .withIndex("by_ws_issue", (q) => q.eq("workspaceId", workspaceId).eq("issueId", issueId))
    .collect();
}

export async function firstIssueDocLinkForIssue(
  db: Reader,
  workspaceId: string,
  issueId: string,
): Promise<Doc<"issueDocLinks"> | null> {
  return await db
    .query("issueDocLinks")
    .withIndex("by_ws_issue", (q) => q.eq("workspaceId", workspaceId).eq("issueId", issueId))
    .first();
}

export async function issueDocLinksForDoc(
  db: Reader,
  workspaceId: string,
  docId: string,
): Promise<Doc<"issueDocLinks">[]> {
  return await db
    .query("issueDocLinks")
    .withIndex("by_ws_doc", (q) => q.eq("workspaceId", workspaceId).eq("docId", docId))
    .collect();
}

export async function hasIssueDocLink(
  db: Reader,
  workspaceId: string,
  docId: string,
): Promise<boolean> {
  const row = await db
    .query("issueDocLinks")
    .withIndex("by_ws_doc", (q) => q.eq("workspaceId", workspaceId).eq("docId", docId))
    .first();
  return row !== null;
}

export async function deleteIssueDocLink(
  db: Writer,
  row: Pick<Doc<"issueDocLinks">, "_id">,
): Promise<void> {
  await db.delete(row._id);
}

function teamIdOfScope(scopeKey: string): string | undefined {
  return scopeKey.startsWith("team:") ? scopeKey.slice("team:".length) : undefined;
}

async function buildDocRemoval(
  db: Reader,
  workspaceId: string,
  doc: Doc<"docs"> | null,
  request: ClearDocLinksRequest,
): Promise<DocRemoval> {
  const teamId = request.sourceTeamId ?? (doc === null ? undefined : teamIdOfScope(doc.scopeKey));
  let teamName: string | undefined;
  if (teamId !== undefined) {
    const team = await db
      .query("teams")
      .withIndex("by_logical_id", (q) => q.eq("id", teamId))
      .first();
    if (team !== null && team.workspaceId === workspaceId) teamName = team.name;
  }
  return {
    title: doc?.title ?? "",
    reason: request.reason,
    ...(teamName === undefined ? {} : { teamName }),
  };
}

/**
 * Drops a document that became unreadable from every issue that still links it as a spec or through
 * `docIds`, updates `issueDocLinks`, and writes one `update` operation per issue in its team scope
 * with `docRemoval` beside the patch. An issue already being purged (`purgingAt` set) has sent its
 * `exit`: its row and table are updated without an operation.
 */
export async function clearUnreadableDocLinks(input: {
  db: Writer;
  sysDb: Writer;
  workspaceId: string;
  actor: Actor;
  onBehalfOf?: Actor;
  source?: OperationSource;
  docId: string;
  removal: ClearDocLinksRequest;
  teamCanRead: (doc: Doc<"docs">, teamId: string) => Promise<boolean>;
  append: (op: AppendOperationInput) => Promise<unknown>;
}): Promise<number> {
  const { db, sysDb, workspaceId, actor, onBehalfOf, source, docId, removal, teamCanRead, append } =
    input;
  const doc = await db
    .query("docs")
    .withIndex("by_logical_id", (q) => q.eq("id", docId))
    .first();
  if (doc !== null && doc.workspaceId !== workspaceId) return 0;
  const docRemoval = await buildDocRemoval(db, workspaceId, doc, removal);

  type Pending = {
    issue: Doc<"issues">;
    clearSpec: boolean;
    linkRows: Doc<"issueDocLinks">[];
  };
  const pending = new Map<string, Pending>();
  const entryFor = (issue: Doc<"issues">): Pending => {
    let entry = pending.get(issue.id);
    if (entry === undefined) {
      entry = { issue, clearSpec: false, linkRows: [] };
      pending.set(issue.id, entry);
    }
    return entry;
  };

  const specLinked = await db
    .query("issues")
    .withIndex("by_ws_spec_doc", (q) => q.eq("workspaceId", workspaceId).eq("specDocId", docId))
    .collect();
  for (const issue of specLinked) {
    if (doc !== null && (await teamCanRead(doc, issue.teamId))) continue;
    entryFor(issue).clearSpec = true;
  }

  for (const link of await issueDocLinksForDoc(sysDb, workspaceId, docId)) {
    const issue = await db
      .query("issues")
      .withIndex("by_logical_id", (q) => q.eq("id", link.issueId))
      .first();
    if (issue === null || issue.workspaceId !== workspaceId) {
      await deleteIssueDocLink(sysDb, link);
      continue;
    }
    if (doc !== null && (await teamCanRead(doc, issue.teamId))) continue;
    entryFor(issue).linkRows.push(link);
  }

  let cleared = 0;
  for (const { issue, clearSpec, linkRows } of pending.values()) {
    const docIds = issue.docIds ?? [];
    const removeDoc = docIds.includes(docId);
    if (!clearSpec && !removeDoc) {
      for (const row of linkRows) await deleteIssueDocLink(sysDb, row);
      continue;
    }
    const nextDocIds = removeDoc ? docIds.filter((id) => id !== docId) : docIds;
    const patchFields = {
      ...(clearSpec ? { specDocId: undefined } : {}),
      ...(removeDoc ? { docIds: nextDocIds.length > 0 ? nextDocIds : undefined } : {}),
    };
    if (issue.purgingAt !== undefined) {
      await db.patch(issue._id, patchFields);
      for (const row of linkRows) await deleteIssueDocLink(sysDb, row);
      cleared += 1;
      continue;
    }
    const rev = issue.rev + 1;
    const now = Date.now();
    await db.patch(issue._id, { ...patchFields, rev, updatedAt: now, updatedBy: actor });
    const patch: Record<string, unknown> = { updatedBy: actor };
    if (clearSpec) patch.specDocId = null;
    if (removeDoc) patch.docIds = nextDocIds.length > 0 ? nextDocIds : null;
    await append({
      ...(onBehalfOf === undefined ? {} : { onBehalfOf }),
      ...(source === undefined ? {} : { source }),
      kind: "update",
      scopeKey: issue.scopeKey as ScopeKey,
      rootKind: "issue",
      rootId: issue.id,
      rootRev: rev,
      entityKind: "issue",
      entityId: issue.id,
      patch,
      docRemoval,
    });
    for (const row of linkRows) await deleteIssueDocLink(sysDb, row);
    cleared += 1;
  }
  return cleared;
}
