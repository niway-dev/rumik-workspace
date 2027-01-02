import { isScopeKey, scopeKey } from "@rumik/domain/scope";
import { neutralizeMentionLabels } from "@rumik/markdown/mentions";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
import { MAX_ISSUE_DOC_IDS } from "../lib/issueDocLinks";
import { parseIssueKey } from "../lib/issueKey";
import { readableTeamByKey } from "../lib/teamByKey";
import { requireKeyScope } from "./access";
import { getBody, saveBody } from "./children";
import { createDoc, getDoc, toDocView, updateDoc, type DocAccessLevel, type DocView } from "./docs";
import { findReplay, type ReadCtx, type WriteCtx } from "./shared";

// The model functions behind the `/agent/v1/docs.*` routes (Layer 7.5, Decision 12): `docs.list`,
// `docs.get`, `docs.create` and `docs.update` (`docs.publish` is `model/docs:publishAgentDoc`).
// Each runs on the agent's `Access`, so the delegator's rights cut down by the key's `teamIds`
// apply through the policy db: `ws` and the key's teams read, a `team:` doc of another team is
// readable only through an active `docGrants` row for one of the key's teams, and a `user:` draft
// only when the agent made it (or the key has `personalScope`). Writing is narrower than reading:
// an agent never writes `ws` directly, a `view` grantee never writes, and an `edit` grantee writes
// the body only.

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;

/** What an agent sees of a doc: the member view without the OT session's internals. */
export type AgentDocView = Omit<DocView, "otSession" | "access"> & {
  /** What the key may do: the scope's write rule, an `edit` grant (body only) or a `view` grant. */
  access: DocAccessLevel;
  /** `true` while editors are in a live session, so the body lags the editors by at most ~5 s. */
  live: boolean;
  /** The team behind a `team:` scope, by key. */
  teamKey?: string;
};

export type AgentDocPage = { docs: AgentDocView[]; nextCursor: string | null };

async function teamKeyOf(
  ctx: ReadCtx,
  access: Access,
  scope: string,
  cache: Map<string, string | null>,
): Promise<string | null> {
  if (!scope.startsWith("team:")) return null;
  const cached = cache.get(scope);
  if (cached !== undefined) return cached;
  const teamId = scope.slice("team:".length);
  const team = await ctx.db
    .query("teams")
    .withIndex("by_logical_id", (q) => q.eq("id", teamId))
    .first();
  const key = team === null || team.workspaceId !== access.workspaceId ? null : team.key;
  cache.set(scope, key);
  return key;
}

async function toAgentView(
  ctx: ReadCtx,
  access: Access,
  view: DocView,
  cache: Map<string, string | null>,
): Promise<AgentDocView> {
  const { otSession, ...rest } = view;
  const teamKey = await teamKeyOf(ctx, access, view.scopeKey, cache);
  return { ...rest, live: otSession !== undefined, ...(teamKey === null ? {} : { teamKey }) };
}

function invalidCursor(): never {
  throw appError("VALIDATION", "cursor is not valid", { field: "cursor" });
}

const encodeCursor = (number: number): string => `n${number}`;

function decodeCursor(cursor: string): number {
  const match = /^n(\d{1,15})$/.exec(cursor);
  return match === null ? invalidCursor() : Number(match[1]);
}

function validateLimit(limit: number | undefined): number {
  if (limit === undefined) return DEFAULT_LIMIT;
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw appError("VALIDATION", `limit must be a whole number from 1 to ${MAX_LIMIT}`, {
      field: "limit",
    });
  }
  return limit;
}

/** A direct source hands back the row, a grant the view `getDoc` resolved for it. */
type Candidate = Doc<"docs"> | DocView;

/**
 * Adds up to `max` of the docs active grants open to one of the key's teams, numbered past `after`,
 * in `DOC-<number>` order (read through the policy db). With `sourceScopeKey`, only that scope's
 * grants are read. Archiving or moving a doc revokes its grants in the same mutation, so every row
 * in the range names a live doc and the loop stops after `max` of them.
 */
async function addGrantedDocs(
  ctx: ReadCtx,
  access: Access,
  input: { teamId: string; after: number; max: number; sourceScopeKey: string | undefined },
  candidates: Map<string, Candidate>,
): Promise<void> {
  const { sourceScopeKey, after } = input;
  const grantee = scopeKey.team(input.teamId);
  const grants = () => ctx.db.query("docGrants");
  const range =
    sourceScopeKey === undefined
      ? grants().withIndex("by_ws_scope_archived_docNumber", (q) =>
          q
            .eq("workspaceId", access.workspaceId)
            .eq("scopeKey", grantee)
            .eq("archivedAt", undefined)
            .gt("docNumber", after),
        )
      : grants().withIndex("by_ws_scope_source_archived_docNumber", (q) =>
          q
            .eq("workspaceId", access.workspaceId)
            .eq("scopeKey", grantee)
            .eq("sourceScopeKey", sourceScopeKey)
            .eq("archivedAt", undefined)
            .gt("docNumber", after),
        );

  let found = 0;
  for await (const grant of range) {
    if (!candidates.has(grant.docId)) {
      const view = await getDoc(ctx, access, { docId: grant.docId });
      if (view === null || view.archivedAt !== undefined) continue;
      candidates.set(view.id, view);
    }
    found += 1;
    if (found >= input.max) break;
  }
}

/**
 * The live docs of one readable scope numbered past `after`, at most `max`, in `DOC-<number>` order.
 * A `user:` scope is the delegator's drafts, of which a key without `personalScope` reads only those
 * its agent created (`agentMayRead` in `lib/policy.ts`): the range holds just those, so the drafts
 * it may not read are never scanned. The policy db checks every row either way.
 */
async function liveDocsOfScope(
  ctx: ReadCtx,
  access: Access,
  input: { scope: string; after: number; max: number },
): Promise<Doc<"docs">[]> {
  const { scope, after, max } = input;
  const docs = () => ctx.db.query("docs");
  const ownOnly = scope.startsWith("user:") && access.agentKey?.personalScope !== true;
  const range = ownOnly
    ? docs().withIndex("by_ws_scope_creator_archived_number", (q) =>
        q
          .eq("workspaceId", access.workspaceId)
          .eq("scopeKey", scope)
          .eq("createdBy.id", access.actor.id)
          .eq("archivedAt", undefined)
          .gt("number", after),
      )
    : docs().withIndex("by_ws_scope_archived_number", (q) =>
        q
          .eq("workspaceId", access.workspaceId)
          .eq("scopeKey", scope)
          .eq("archivedAt", undefined)
          .gt("number", after),
      );
  return await range.take(max);
}

/**
 * The scope behind `scopeKey` or `teamKey` (never both): `teamKey` becomes `team:<id>` through
 * `requireTeamByKey`, so an unknown team and one outside the key's cut are the same `NOT_FOUND`.
 * `required` makes sending neither a `VALIDATION`; otherwise neither answers `undefined`.
 */
export async function resolveDocScope(
  ctx: ReadCtx,
  access: Access,
  input: { scopeKey?: string; teamKey?: string },
  options: { required?: boolean; scopeField?: string } = {},
): Promise<string | undefined> {
  const { scopeKey: explicit, teamKey } = input;
  const scopeField = options.scopeField ?? "scopeKey";
  if (explicit !== undefined && teamKey !== undefined) {
    throw appError("VALIDATION", `Send ${scopeField} or teamKey, not both`, { field: "teamKey" });
  }
  if (teamKey !== undefined)
    return scopeKey.team((await readableTeamByKey(ctx, access, teamKey)).id);
  if (explicit === undefined && options.required === true) {
    throw appError("VALIDATION", `Send teamKey or ${scopeField}`, { field: "teamKey" });
  }
  return explicit;
}

/**
 * `docs.list`: the live docs the key can read, in `DOC-<number>` order. The sources are the key's
 * readable scopes (`ws`, its teams, and the delegator's drafts) and the docs an active grant opens to
 * one of its teams. Every source is read from the cursor's number on, through an index that leaves
 * archived rows out, and stops at `limit + 1` docs: the next page's first doc is always among them,
 * so no doc is ever cut off and a page's cost does not grow with the size of a scope. Every row
 * still goes through the policy db (`agentMayRead` for a `user:` draft, the grant rule), so the
 * list cannot disagree with `docs.get`.
 */
export async function listDocsForAgent(
  ctx: ReadCtx,
  access: Access,
  input: { cursor?: string; limit?: number; scopeKey?: string; teamKey?: string },
): Promise<AgentDocPage> {
  const limit = validateLimit(input.limit);
  const after = input.cursor === undefined ? 0 : decodeCursor(input.cursor);
  const only = await resolveDocScope(ctx, access, input);
  const scopes =
    only === undefined ? [...access.readableScopes] : access.readableScopes.has(only) ? [only] : [];
  const max = limit + 1;

  const candidates = new Map<string, Candidate>();
  for (const scope of scopes) {
    for (const row of await liveDocsOfScope(ctx, access, { scope, after, max })) {
      candidates.set(row.id, row);
    }
  }
  // A scope the key reads directly is already complete; a grant can add nothing to it.
  if (only === undefined || !access.readableScopes.has(only)) {
    for (const teamId of access.teamIds) {
      await addGrantedDocs(ctx, access, { teamId, after, max, sourceScopeKey: only }, candidates);
    }
  }

  const sorted = [...candidates.values()].sort((a, b) => a.number - b.number);
  const cache = new Map<string, string | null>();
  const docs: AgentDocView[] = [];
  for (const candidate of sorted.slice(0, limit)) {
    const view = "_id" in candidate ? await toDocView(ctx, access, candidate) : candidate;
    docs.push(await toAgentView(ctx, access, view, cache));
  }
  const nextCursor = sorted.length > limit ? encodeCursor(sorted[limit - 1]!.number) : null;
  return { docs, nextCursor };
}

export type AgentDocLink = {
  targetKind: "issue" | "doc" | "ghost";
  targetKey: string;
  targetId?: string;
  label?: string;
};

export type AgentDocDetail = {
  doc: AgentDocView;
  /** The body's revision: the `baseBodyRev` of the next `docs.update`. 0 when the doc has no body yet. */
  bodyRev: number;
  /** ProseMirror JSON (the editor schema); `null` until a first body is written. */
  content: unknown;
  /** The wiki links of the body that the key can read. */
  links: AgentDocLink[];
};

/** The doc behind `DOC-<n>` the caller can read, else `NOT_FOUND` (unknown and unreadable look alike). */
export async function requireDocByKey(ctx: ReadCtx, access: Access, key: string): Promise<DocView> {
  const parsed = parseIssueKey(key);
  if (parsed === null || parsed.prefix !== "DOC") throw appError("NOT_FOUND", "Document not found");
  const row = await ctx.db
    .query("docs")
    .withIndex("by_ws_number", (q) =>
      q.eq("workspaceId", access.workspaceId).eq("number", parsed.number),
    )
    .first();
  const view = row === null ? null : await getDoc(ctx, access, { docId: row.id });
  if (view === null) throw appError("NOT_FOUND", "Document not found");
  return view;
}

/**
 * The ids behind a list of `DOC-<n>` keys, duplicates removed and order kept. Every key goes through
 * `requireDocByKey`, so an unknown and an unreadable one give the same `NOT_FOUND`. A list over the
 * issue's cap is refused before any key is read.
 */
export async function requireDocIdsByKeys(
  ctx: ReadCtx,
  access: Access,
  keys: readonly string[],
): Promise<string[]> {
  const unique = [...new Set(keys)];
  if (unique.length > MAX_ISSUE_DOC_IDS) {
    throw appError("VALIDATION", `an issue links at most ${MAX_ISSUE_DOC_IDS} documents`, {
      field: "docIds",
    });
  }
  const ids: string[] = [];
  for (const key of unique) ids.push((await requireDocByKey(ctx, access, key)).id);
  return ids;
}

/** `docs.get`: metadata, the body as ProseMirror JSON with its `bodyRev`, and the readable links. */
export async function getDocForAgent(
  ctx: ReadCtx,
  access: Access,
  input: { key: string },
): Promise<AgentDocDetail> {
  const view = await requireDocByKey(ctx, access, input.key);
  const body = await getBody(ctx, access, { rootKind: "doc", rootId: view.id });
  const links = await ctx.db
    .query("docLinks")
    .withIndex("by_root", (q) => q.eq("rootId", view.id))
    .collect();
  // A link resolves with the last writer's access, so a target this key cannot read is dropped (it
  // would disclose that the doc or issue exists and its id). A ghost has no target to read.
  const readable: AgentDocLink[] = [];
  for (const row of links) {
    if (row.targetKind === "doc" && row.targetId !== undefined) {
      if ((await getDoc(ctx, access, { docId: row.targetId })) === null) continue;
    } else if (row.targetKind === "issue" && row.targetId !== undefined) {
      const issueId = row.targetId;
      const issue = await ctx.db
        .query("issues")
        .withIndex("by_logical_id", (q) => q.eq("id", issueId))
        .first();
      if (issue === null) continue;
    }
    readable.push({
      targetKind: row.targetKind,
      targetKey: row.targetKey,
      ...(row.targetId === undefined ? {} : { targetId: row.targetId }),
      ...(row.label === undefined ? {} : { label: row.label }),
    });
  }
  return {
    doc: await toAgentView(ctx, access, view, new Map()),
    bodyRev: body?.rev ?? 0,
    content: body?.content ?? null,
    links: readable,
  };
}

export type AgentDocCreateResult = {
  /** `true`: a private `user:` draft; `false`: a live doc in the requested team. */
  draft: boolean;
  docId: string;
  number: number;
  key: string;
  bodyRev?: number;
};

function requirePublishKey(access: Access): boolean {
  return access.agentKey?.scopes.includes("publish") === true;
}

/**
 * `docs.create`. A key with `publish` and a `team:` target creates the live doc. Every other call
 * creates a private draft in the delegator's `user:` scope that this agent owns: no `publish`
 * scope, no target, or a target of `ws` (an agent never writes `ws` directly, a member publishes
 * the draft). The target is `scopeKey` or `teamKey` (a team key such as `RMK`), never both. The optional body is saved in the same mutation, on its own `operationId`.
 */
export async function createDocForAgent(
  ctx: WriteCtx,
  access: Access,
  input: {
    operationId: string;
    docId: string;
    title: string;
    scopeKey?: string;
    teamKey?: string;
    folderId?: string;
    icon?: string;
    tags?: string[];
    status?: string;
    body?: { operationId: string; content: unknown };
  },
): Promise<AgentDocCreateResult> {
  const { scopeKey: explicitTarget, teamKey, body, ...fields } = input;
  const target = await resolveDocScope(ctx, access, {
    ...(explicitTarget === undefined ? {} : { scopeKey: explicitTarget }),
    ...(teamKey === undefined ? {} : { teamKey }),
  });
  if (target !== undefined && !isScopeKey(target)) {
    throw appError("VALIDATION", "scopeKey must be ws, team:<id> or user:<id>", {
      field: "scopeKey",
    });
  }
  if (body?.operationId === input.operationId) {
    throw appError("VALIDATION", "body.operationId must differ from operationId", {
      field: "body",
    });
  }
  const live = requirePublishKey(access) && target !== undefined && target.startsWith("team:");
  if (
    target !== undefined &&
    target.startsWith("user:") &&
    target !== scopeKey.user(access.member.id)
  ) {
    throw appError("FORBIDDEN", "Not your drafts");
  }
  const scope = live ? target : scopeKey.user(access.member.id);
  if (!live && fields.folderId !== undefined) {
    // A folder of the intended scope is not the draft's folder: the member picks one at publish.
    throw appError("VALIDATION", "A draft has no folder; publish it into one", {
      field: "folderId",
    });
  }
  const created = await createDoc(ctx, access, { ...fields, untitled: false, scopeKey: scope });
  let bodyRev: number | undefined;
  if (body !== undefined) {
    ({ rev: bodyRev } = await saveBody(ctx, access, {
      operationId: body.operationId,
      rootKind: "doc",
      rootId: created.docId,
      baseRev: 0,
      content: body.content,
    }));
  }
  return {
    draft: !live,
    docId: created.docId,
    number: created.number,
    key: created.key,
    ...(bodyRev === undefined ? {} : { bodyRev }),
  };
}

export type AgentDocPatch = {
  title?: string;
  icon?: string | null;
  status?: string;
  tags?: string[];
};

export type AgentDocUpdateResult = {
  /** The doc's `rev` after the metadata patch (unchanged when only the body was sent). */
  rev: number;
  /** The body's new revision when it was written directly; the next `baseBodyRev`. */
  bodyRev?: number;
  /** `true` when the body was three-way merged into a live editing session (`bodyRev` is absent). */
  merged?: boolean;
  /** The merged body of a live session, which `docs.get` shows only after materialization. */
  content?: unknown;
};

/**
 * `docs.update`: metadata through `updateDoc` (the scope's write rule: an `edit` grantee is
 * refused) and/or the body, in the caller's one mutation. A body write on a doc with no live session
 * is `saveBody` at `baseBodyRev` (stale is `CONFLICT` with `currentRev`). On a doc with a live
 * session, `merge` three-way merges `(base, incoming, current OT doc)` and applies the result as
 * steps editors rebase over (`CONFLICT` with `MERGE_CONFLICT` when the changes overlap), and a
 * retry of a merge that went through merges to a no-op (identical changes on both sides).
 * A `CONFLICT` throws after the patch ran, which rolls the whole mutation back.
 */
export async function updateDocForAgent(
  ctx: WriteCtx,
  access: Access,
  input: {
    key: string;
    operationId: string;
    patch?: AgentDocPatch;
    body?: { operationId: string; baseBodyRev: number; content: unknown; baseContent?: unknown };
  },
  hooks: {
    merge: (
      doc: Doc<"docs">,
      input: { baseBodyRev: number; content: unknown; baseContent?: unknown },
    ) => Promise<{ content: unknown }>;
  },
): Promise<AgentDocUpdateResult> {
  if (input.patch === undefined && input.body === undefined) {
    throw appError("VALIDATION", "Send a patch, a body, or both", { field: "patch" });
  }
  if (input.patch !== undefined && input.body?.operationId === input.operationId) {
    throw appError("VALIDATION", "body.operationId must differ from operationId", {
      field: "body",
    });
  }
  const view = await requireDocByKey(ctx, access, input.key);
  // The workspace scope is a member's: an agent proposes a change to a `ws` doc through a draft.
  if (view.scopeKey === "ws") {
    throw appError(
      "FORBIDDEN",
      "An agent never writes the workspace scope directly; propose the change as a draft",
      { reason: "agent" },
    );
  }
  if (view.access === "view") throw appError("FORBIDDEN", "No write access to this document");
  // The route admits `drafts:write` or `publish`. Updating the agent's own `user:` draft needs
  // `drafts:write`; updating a live `team:` doc or an `edit`-granted doc changes what teammates
  // see, so it needs `publish` (a `publish`-only key still works on live docs).
  if (view.scopeKey.startsWith("user:") && view.access === "write") {
    requireKeyScope(access, "drafts:write");
  } else {
    requireKeyScope(access, "publish");
  }
  if (input.patch !== undefined && view.access !== "write") {
    // A grant opens the body only (`model/docs.ts` field guard).
    throw appError("FORBIDDEN", "A shared document's properties are changed by its own team");
  }
  if (view.archivedAt !== undefined) throw appError("CONFLICT", "The document is archived");

  let rev = view.rev;
  if (input.patch !== undefined) {
    const earlier = await findReplay(ctx, access, input.operationId, {
      kind: "update",
      rootKind: "doc",
      rootId: view.id,
    });
    if (
      earlier !== null &&
      (earlier.actor.kind !== "agent" || earlier.actor.id !== access.actor.id)
    ) {
      throw appError("CONFLICT", "operationId was used by another operation", {
        operationId: input.operationId,
      });
    }
    ({ rev } = await updateDoc(ctx, access, {
      operationId: input.operationId,
      docId: view.id,
      patch: input.patch,
    }));
  }

  const result: AgentDocUpdateResult = { rev };
  if (input.body === undefined) return result;
  const { body } = input;
  const row = await ctx.db
    .query("docs")
    .withIndex("by_logical_id", (q) => q.eq("id", view.id))
    .first();
  if (row === null) throw appError("NOT_FOUND", "Document not found");

  if (row.otSession === undefined) {
    const saved = await saveBody(ctx, access, {
      operationId: body.operationId,
      rootKind: "doc",
      rootId: view.id,
      baseRev: body.baseBodyRev,
      content: body.content,
    });
    return { ...result, bodyRev: saved.rev };
  }
  // `body.operationId` is not recorded on this path: the merge writes steps into the editors' log
  // and the body is written later by materialization. A retry of a merge that went through is a
  // no-op while nobody has edited the same block since (both sides then made the same change);
  // after a later edit of that block it answers `MERGE_CONFLICT` although the first call landed, so
  // the caller re-reads with `docs.get` before it retries.
  const merged = await hooks.merge(row, {
    baseBodyRev: body.baseBodyRev,
    content: body.content,
    ...(body.baseContent === undefined ? {} : { baseContent: body.baseContent }),
  });
  // Scoped and neutralized like `docs.get` (docs/features/docs-bank.md, "Over a live session").
  if (access.agentKey?.scopes.includes("read") !== true) return { ...result, merged: true };
  return { ...result, merged: true, content: neutralizeMentionLabels(merged.content) };
}
