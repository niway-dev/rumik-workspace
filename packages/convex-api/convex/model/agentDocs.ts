import { isScopeKey, scopeKey } from "@rumik/domain/scope";
import type { Doc } from "../_generated/dataModel";
import { appError } from "../lib/errors";
import type { Access } from "../lib/guard";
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
/** Docs read per scope (and granted docs per team) for one page: the same bound as `listDocs`. */
const MAX_DOCS_PER_SOURCE = 1000;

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

/** The docs an active grant opens to one of the key's teams (read through the policy db). */
async function grantedDocs(ctx: ReadCtx, access: Access): Promise<DocView[]> {
  const views: DocView[] = [];
  for (const teamId of access.teamIds) {
    const grants = await ctx.db
      .query("docGrants")
      .withIndex("by_ws_scope", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("scopeKey", scopeKey.team(teamId)),
      )
      .take(MAX_DOCS_PER_SOURCE);
    for (const grant of grants) {
      if (grant.archivedAt !== undefined) continue;
      const view = await getDoc(ctx, access, { docId: grant.docId });
      if (view !== null) views.push(view);
    }
  }
  return views;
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
 * readable scopes (`ws`, its teams, and the delegator's drafts) read by the `by_ws_scope` index, and
 * the docs an active grant opens to one of its teams; so the read cost follows what the key can see,
 * never the size of the workspace. Every row still goes through the policy db (`agentMayRead` for a
 * `user:` draft, the grant rule), so the list cannot disagree with `docs.get`. Each source is read to
 * `MAX_DOCS_PER_SOURCE` docs, the same bound as `listDocs`.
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

  const byId = new Map<string, DocView>();
  for (const scope of scopes) {
    // The policy db already hides what the key cannot read, so a row converts directly. Archived
    // rows are skipped before they count: a scope full of archived docs must not hide the live ones.
    let live = 0;
    for await (const row of ctx.db
      .query("docs")
      .withIndex("by_ws_scope", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("scopeKey", scope),
      )) {
      if (row.archivedAt !== undefined) continue;
      byId.set(row.id, await toDocView(ctx, access, row));
      live += 1;
      if (live >= MAX_DOCS_PER_SOURCE) break;
    }
  }
  for (const view of await grantedDocs(ctx, access)) {
    if (only === undefined || view.scopeKey === only) byId.set(view.id, view);
  }

  const rows = [...byId.values()]
    .filter((view) => view.archivedAt === undefined && view.number > after)
    .sort((a, b) => a.number - b.number);
  const cache = new Map<string, string | null>();
  const docs: AgentDocView[] = [];
  for (const view of rows.slice(0, limit)) docs.push(await toAgentView(ctx, access, view, cache));
  const nextCursor = rows.length > limit ? encodeCursor(rows[limit - 1]!.number) : null;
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
  /** `true` when the body was three-way merged into a live editing session (`bodyRev` is absent: `docs.get` again). */
  merged?: boolean;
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
    ) => Promise<unknown>;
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
  await hooks.merge(row, {
    baseBodyRev: body.baseBodyRev,
    content: body.content,
    ...(body.baseContent === undefined ? {} : { baseContent: body.baseContent }),
  });
  return { ...result, merged: true };
}
