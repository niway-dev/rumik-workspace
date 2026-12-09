# 16 — Bodies and comments off the feed

Priority `P1` · Depends on `15` · Branch `feat/bodies-and-comments` · Spec layer 3b

## Problem

Issues have no description and no comments yet. Both are large and change often, so the spec keeps
them off the live feed: an edit puts only `{ rootId, headRev }` on the feed and the content is
fetched when opened (spec §4 point 2, decision 13, AC22). Bodies and comments carry no `scopeKey` (unlike issue 12's `changesetOps`, which copy their changeset's); they inherit
the root's, so a move never rewrites them (spec decision 3).

Verified on `92f921b` plus issues 05–15:

- Spec `docs/specs/2026-12-09-scoped-data-model-design.md:281` (`comments`), `:284` (`bodies`),
  `:380-383` (what rides the feed), `:88` (a body is a ProseMirror JSON snapshot with an integer
  revision), `:153` (AC22).
- convex-helpers rules are async: `type Rule<Ctx, D> = (ctx: Ctx, doc: D) => Promise<boolean>`
  (`convex-helpers@0.1.139` `dist/server/rowLevelSecurity.d.ts:2`); issue 07's `TablePolicy`
  read functions are synchronous over the row.
- Issue 05 exports `editorExtensions` from `@rumik/markdown`; issue 13 left "description bodies"
  to this issue (`13-layer3a-web-screens.md:36`).

## Scope

In scope: tables `bodies` and `comments`; a `child` policy mode; body and comment functions; the
`pointer` operation; engine support for pointers and body prefetch; description and comments in
the web peek.

Out of scope: bodies over 512 KB (refused with `VALIDATION`; the later file-storage tier is in the
overview "Deferred" list); Yjs co-editing; document revisions (`docRevisions`, layer 5); comment reactions and mentions;
attachments.

## Design

| Action     | Path                                                                                                               | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| ---------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify     | `convex/schema.ts`                                                                                                 | Tables below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Modify     | `convex/lib/policy.ts`                                                                                             | Policy type `{ mode: "child"; rootTable: "issues" }` (`rootTable` mirrors `rootKind: "issue"`) with a `child` branch. **`toRules` contract change:** `toRules(policy, rawDb: DatabaseReader)` (issue 07 declares `toRules(policy)`). Issue 07's guard calls it inside each call's ctx builder (`buildGuardedCtx`) with that call's raw `ctx.db`; if the guard built the rules once at module load, move the call into that builder. The `child` read rule looks up the root issue through `rawDb` by `by_logical_id` and checks `row.workspaceId === a.workspaceId && canRead(a, root.scopeKey)`; insert and modify check `canWrite`. A denial throws `appError("FORBIDDEN", …)` (issue 07: convex-helpers throws a bare `Error` on `false`) |
| Modify     | `convex/lib/rootKinds.ts`                                                                                          | Nothing new; children reuse `ROOT_KINDS` to find the root table                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Create     | `convex/bodies.ts`, `convex/comments.ts`, `convex/model/children.ts`                                               | Functions below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Create     | `tests/bodiesOffFeed.test.ts`, `tests/comments.test.ts`                                                            | Tests; fixtures from issue 08's `seedWorkspace(t)` in `tests/helpers.ts` (`{ workspaceId, teamA, teamB, olivia, alice, bob, carol }`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Regenerate | `convex/_generated/`                                                                                               | `convex dev --once` after `bodies.ts`, `comments.ts` and `model/children.ts` exist (see Verification); no deployment: stop per the overview's no-deployment rule                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Modify     | `packages/domain/src/repositories/local-store.repository.ts`                                                       | `LocalBatch.childHeads?: { rootId: string; child: "body" \| "comments"; headRev: number; scopeKey: string }[]` (`scopeKey` = the operation's, so `purgeScope` can drop it); `LocalBatch.childHeadDeletes?: string[]` (root ids; removes both child heads of each); `ILocalStore.getChildHead(rootId, child): Promise<number \| null>`                                                                                                                                                                                                                                                                                                                                                                                                        |
| Modify     | `packages/application/src/sync/{apply,engine}.ts`, `packages/domain/src/repositories/sync-transport.repository.ts` | Pointer rule; `ISyncTransport.query(fn: string, args): Promise<unknown>` (resolves with the value; throws `TransportError`, issue 15). Issue 15's fake transports in `syncEngine.test.ts` and `exitEnterOrder.test.ts` gain a `query` method that throws `"not used"` by default; `openBody`; `prefetchBodies`                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Modify     | `packages/infra-sync/src/{memory-local-store,convex-transport,testing}.ts`                                         | Child heads; `query` is `client.query(makeFunctionReference<"query">(fn), args)` inside issue 15's `wrap`, so errors arrive as `TransportError`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Modify     | web `src/components/issues/peek-drawer.tsx`                                                                        | Description editor and comments                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Create     | web `src/components/issues/{description-editor,comment-list}.tsx`                                                  | Parts                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Modify     | web `package.json`                                                                                                 | Add `@tiptap/react` `3.35.2` (the version issue 05 pins for every `@tiptap/*` package, `05-markdown-round-trip.md:19-21`) and `@rumik/markdown` (`workspace:*`; exports `editorExtensions`, `05-markdown-round-trip.md:43,71`). Relative time uses `Intl.RelativeTimeFormat`, no library                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

| Table      | Fields beyond `workspaceId`                                                                                                                                                                                                                        | Indexes                                                 |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `bodies`   | `id`, `rootKind: "issue"`, `rootId`, `rev` (the `baseRev` counter), `headRev` (the `seq` of the last save's pointer operation), `schemaVersion: 1`, `content: v.any()` (ProseMirror JSON, `type: "doc"`), `updatedAt`, `updatedBy: actorValidator` | `by_logical_id`, `by_root [rootId]` (one body per root) |
| `comments` | `id`, `rootKind: "issue"`, `rootId`, `parentCommentId?`, `body: string` (Markdown, 1–20 000 chars after trimming; `""` once deleted, exempt from the length rule), `author: actorValidator`, `createdAt`, `editedAt?`, `deletedAt?`                | `by_logical_id`, `by_root_created [rootId, createdAt]`  |

Policy `child`: read, insert and modify load the root with `ROOT_KINDS[row.rootKind].table` and
`by_logical_id` through the raw `rawDb` (`canRead` and `canWrite` are `lib/policy.ts`, issue 07
`:123-124`). Read = `canRead(a, root.scopeKey)`; insert = `canWrite(a, root.scopeKey)`; modify =
`canWrite(a, root.scopeKey)`. No admin branch: overview decision 08 refuses an admin's writes in a team
they are not in until they add themselves, and deleting a comment is a write. `saveBody`,
`addComment`, `editComment` and `deleteComment` all give `NOT_FOUND` for a missing or unreadable root
and `FORBIDDEN` for a readable root the caller may not change. A missing root denies.

```ts
// Actor is from @rumik/domain/scope (issue 01)
export type CommentView = { id: string; rootId: string; parentCommentId?: string;
  body: string;            // "" when deletedAt is set
  author: Actor; createdAt: number; editedAt?: number; deletedAt?: number };
```

Contract (guarded; mutations take `operationId` and are idempotent by it, as in issue 11). A replay
(an `operations` row found with `ctx.sys.db.query("operations").withIndex("by_operation_id", (q) =>
q.eq("operationId", operationId)).unique()`; index `by_operation_id [operationId]`,
`07-schema-and-guard.md:69`) returns before every other check:
`saveBody` `{ rev: <the body row's current rev> }` (the operation holds only `headRev`, so a replay
after a later save returns the newer rev; the client treats any `{ rev }` as success),
`addComment` `{ commentId: op.entityId }`, `editComment` and `deleteComment` `null` (so a replay
after the delete is not a `NOT_FOUND`). Error order for `saveBody` and `addComment`: load the root →
`requireWrite(a, root)` (issue 07's signature `requireWrite(a, row)`, `07-…:181`; `NOT_FOUND` when missing or unreadable, `FORBIDDEN` when readable but
not writable) → `VALIDATION` (size, type, trim, parent) → `CONFLICT` (`baseRev`). So a 600 KB body
with a stale `baseRev` gives `VALIDATION`. Conflicts use
`appError("CONFLICT", message, { currentRev })` (issue 07's `extra`); a client reads
`error.data.currentRev`:

| Function                 | Args                                                                                           | Returns / errors                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `bodies:getBody`         | `{ rootKind: "issue", rootId }`                                                                | `{ id, rootId, scopeKey, rev, headRev, schemaVersion, content } \| null` (`scopeKey` is the root's; null for no body yet and for an unreadable root)                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `bodies:saveBody`        | `{ operationId, rootKind, rootId, baseRev: number, content }` (`baseRev` 0 for the first save) | `{ rev }`; a replay returns before the `baseRev` check; the first save gives `rev` 1 and each later one +1; `CONFLICT` with `{ currentRev }` when `baseRev` differs (`baseRev` 0 against an existing body included); `VALIDATION` (checked before `baseRev`) when `content.type !== "doc"` or `new TextEncoder().encode(JSON.stringify(content)).length` exceeds 524 288; `NOT_FOUND` for an unreadable root. The mutation writes `bodies.headRev = seq` from the `{ seq }` (`Promise<{ seq: number }>`, `07-schema-and-guard.md:145`) that `appendOperation` returns, in the same mutation as the row write |
| `comments:listComments`  | `{ rootKind: "issue", rootId }`                                                                | `CommentView[]` oldest first, deleted ones included with `body: ""` and `deletedAt`; `[]` for an unreadable root                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `comments:addComment`    | `{ operationId, rootKind, rootId, parentCommentId?, body }`                                    | `{ commentId }`; the body is trimmed first; length is the JS string `.length` after trim, 1–20 000, else `VALIDATION`; a reply's parent must exist and share `rootId`, else `VALIDATION`; a parent that is deleted is allowed. A replay returns `{ commentId: op.entityId }` (the pointer operation's `entityId` is the comment id)                                                                                                                                                                                                                                                                          |
| `comments:editComment`   | `{ operationId, commentId, body }`                                                             | `null`. Checks in order: load the comment → missing `NOT_FOUND`; deleted `NOT_FOUND`; load the root → `requireWrite(a, root)`; caller is not the author → `FORBIDDEN`; then the `addComment` body rule; sets `editedAt`                                                                                                                                                                                                                                                                                                                                                                                      |
| `comments:deleteComment` | `{ operationId, commentId }`                                                                   | `null`; checks in order: load the comment → missing `NOT_FOUND`; load the root → missing, or `canRead(a, root.scopeKey)` false, `NOT_FOUND` (overview: a row in an unreadable team scope); already deleted: no-op, returns `null` and writes no operation, even with a new `operationId` (after the read check, before the author check); allowed only when the caller is the author and `canWrite(a, root.scopeKey)` (an admin who is not in the team adds themselves first, overview decision 08); any other caller `FORBIDDEN`; sets `deletedAt` and sets `body` to `""`; replies to it survive           |

Each write appends one operation with `kind: "pointer"` in the root's scope, reusing the client
`operationId` (issue 14: `rootRev` = the root's current rev): `rootKind`, `rootId`,
`entityKind: "body" | "comment"`, `entityId` (a body pointer: the root's id, `rootId`, the same as
the local body row's id and table `"bodies"`; a comment pointer: the comment id), and `patch` exactly `{ child: "body" | "comments",
headRev }`. Callers pass `patch: { child }` only: `appendOperation` (issue 07) sets `headRev` to the
operation's own `seq` for kind `pointer`. No content, no comment text. `changeRootScope` (issue 14) needs no change: children follow the root by `rootId`.

Engine (issue 15 additions):

- Apply rule: `pointer` → `childHeads` entry `{ rootId: op.rootId, child: op.patch.child, headRev:
op.patch.headRev, scopeKey: op.scopeKey }` plus cursor; never touches rows (the key is `(rootId,
child)`, matching `getChildHead` and issue 15). This issue updates issue 15's `syncEngine apply
rules` pointer case ("pointer → cursor only"): the expected batch becomes the cursor plus that
  one `childHeads` entry. The pointer test runs
  before the `ENTITY_TABLES` lookup, because `entityKind` `"body"` and `"comment"` are not in it and
  would otherwise count as unknown (issue 15's apply table lists `pointer` first).
- Move rule: when an `exit` deletes an `issues` row (issue 15's Delete case) and on every `enter` of an `issues` row (also when issue 15's `rev ≥ rootRev` row skips the upsert), the batch also deletes `{ table: "bodies", id: op.rootId }` and sets `childHeadDeletes: [op.rootId]`. A moved issue's local body and heads would otherwise keep the old scope and survive `purgeScope` of the new one; the next open fetches the body again. Test `syncEngine moved issue drops its local body` (both orders, as `exitEnterOrder`).
- A local body row is `{ table: "bodies", id: rootId, scopeKey: <the root's>, rev, data: { rootId,
rev, headRev, schemaVersion, content } }` (`id` is the root id, so a lookup needs no index).
- `openBody(rootId): Promise<{ rev; content } | null>` returns the local row when its
  `data.headRev ≥ getChildHead(rootId, "body")` (a missing head counts as 0), otherwise calls
  `transport.query("bodies:getBody", …)`, stores the result as a body row and returns it. When the
  query throws `TransportError` `OFFLINE` (issue 15) it returns the cached local row, stale or not,
  or `null` when there is none; any other `TransportError` is rethrown. When the query returns `null` (no body yet, or an unreadable root) it stores nothing and returns `null`; the next open queries again.
- `createSyncEngine` option `prefetchBodies?: boolean` (desktop only): after hydrate, in each round,
  for local `issues` rows that have a body head (`getChildHead(id, "body") !== null`) and no local
  body row, fetch at most 20 bodies per round, ordered by the issue row's `data.updatedAt`, newest first. Stale local
  bodies are refreshed on open, not prefetched.
- `purgeScope` deletes `bodies` rows of the scope with the rest (they carry the root's scope locally).
  Issue 15's reconcile purge scan adds a separate `CHILD_TABLES = ["bodies"]` constant (in
  `entity-tables.ts`; `ENTITY_TABLES` stays unchanged), so a purged scope's bodies go too.
  Comments are not stored locally.
- Body and comment writes are live mutations (`useMutation`), not outbox items: offline they fail
  and the peek keeps the typed text. Issue 17 leaves them out of `engine.write`.

Web peek: `peek-drawer.tsx` (issue 13) mounts a Description section below its properties block
(status, priority, assignee, labels, dates) and the comment list under it. The section renders
`description-editor.tsx` (Tiptap `useEditor({ extensions: editorExtensions, content, immediatelyRender: false, onBlur })`,
the flag because the app is server-rendered; `content` is the loaded JSON, and a `null` body opens an empty document; `onBlur` runs the save), reading with `useQuery(convexQuery(api.bodies.getBody, args))` (the pattern of
issue 10) only while the peek is open. This issue ships that live read; issue 17 switches teams
warmed into the replica to `engine.openBody` and keeps the live query for non-warm teams.
Saving on blur calls `saveBody` with the loaded `rev`, and is skipped when
`JSON.stringify(editor.getJSON())` (`editor.getJSON()` is Tiptap's JSON export) equals the loaded content (for a `null` body, the empty-document JSON). `CONFLICT` shows "Someone changed
this description. Reload it to see their version." with a Reload button and keeps the local text.
Reload refetches `getBody`, replaces the editor content (`editor.commands.setContent(json)`) and `rev` with the server's (the local
edits are dropped) and shows the toast "Your edits were discarded." A Comments section lists
comments with author and relative time and an "Add a comment" textarea (`Ctrl+Enter` or
`Cmd+Enter` sends). `formatRelative(createdAt, now)` in `comment-list.tsx` uses
`Intl.RelativeTimeFormat("en")` on floored values: under 1 minute `just now`, under 60 minutes
`N minutes ago` (`1 minute ago`), under 24 hours `N hours ago` (`1 hour ago`), under 7 days
`N days ago` (`1 day ago`), otherwise `toLocaleDateString("en-US", { month: "short", day:
"numeric", year: "numeric" })`.

| Edge case                                                                                   | Expected behavior                                                                                                                                                 |
| ------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Alice not in team B calls `getBody` on a B issue                                            | `null`                                                                                                                                                            |
| `openBody` and the server returns `null`                                                    | Nothing stored, `null` returned; the next open queries again. The editor opens empty and a blur without typing does not save                                      |
| Two saves with the same `baseRev`                                                           | The second gets `CONFLICT { currentRev }`                                                                                                                         |
| Issue moved to another team                                                                 | Server: body and comments follow (same `rootId`), no child row rewritten. Client: the move rule drops the local body row and child heads; the next open refetches |
| Body of 600 KB, also with a stale `baseRev`                                                 | `VALIDATION` (validation runs before the `baseRev` check)                                                                                                         |
| `editComment` on a deleted comment                                                          | `NOT_FOUND`                                                                                                                                                       |
| `editComment` by the author                                                                 | Body replaced, `editedAt` = now                                                                                                                                   |
| `addComment` or `editComment` with a body that is empty after trimming                      | `VALIDATION`                                                                                                                                                      |
| `addComment` with a `parentCommentId` that does not exist                                   | `VALIDATION`                                                                                                                                                      |
| First `saveBody` with `baseRev` 0                                                           | `{ rev: 1 }`                                                                                                                                                      |
| `saveBody` with `baseRev` 0 when a body exists                                              | `CONFLICT { currentRev }`                                                                                                                                         |
| Pointer arrives for an issue not held locally                                               | Child head stored; nothing fetched                                                                                                                                |
| `deleteComment` twice (second with a new `operationId`), or a reply whose parent is deleted | The second call returns `null` and writes no operation; the reply stays and a new reply to a deleted parent is allowed                                            |
| `addComment` replayed with the same `operationId`                                           | `{ commentId }` of the first call, no second comment                                                                                                              |
| `openBody` offline with a cached body                                                       | The cached row, even if its head is newer                                                                                                                         |

## Acceptance criteria

- [ ] **AC1** (judgment) Spec AC22: after `saveBody` and `addComment` by Bob, every operation Alice
      and Bob pull for them has `kind: "pointer"`, a `rootRev` equal to the root's current `rev`, and a
      `patch` with exactly the keys `child` and `headRev` — test `bodiesOffFeed pointers carry no
content` in `tests/bodiesOffFeed.test.ts`.
- [ ] **AC2** (judgment) Child reads follow the root's scope: an outsider gets `null` and `[]`,
      and after `changeRootScope` the readers of the new scope see the same body — test
      `bodiesOffFeed children follow the root` in `tests/bodiesOffFeed.test.ts`.
- [ ] **AC3** (judgment) Size, replay of `addComment`, `saveBody`, `editComment` and
      `deleteComment`, double delete (second call with a new `operationId`: `null`, no operation row, which is the only behavior AC3 tests for it), `editComment` and `deleteComment` check order (`NOT_FOUND` before `FORBIDDEN`), `saveBody` error order (`VALIDATION` before `CONFLICT`), an admin outside the team refused,
      20 001-character body, `CONFLICT` (also `baseRev` 0 against an existing body), first `rev` 1, reply parent (missing and other-root),
      trimmed-empty body, author-only edit, `editedAt`, edit of a deleted comment `NOT_FOUND`, soft
      delete leaves `body` `""`. Delete: the comment is on an issue of team B by Bob (a B member);
      Alice (added to B by Olivia in the test, not the author) gets `FORBIDDEN`; Carol, the admin who
      is not in B, gets `FORBIDDEN` (she can read B but not write it, overview decision 08) — tests in `tests/comments.test.ts` and `bodiesOffFeed body limits` in
      `tests/bodiesOffFeed.test.ts`.
- [ ] **AC4** (judgment) `openBody` uses the cache when fresh and fetches when the head moved;
      offline `openBody` returns the cached row; prefetch picks bodiless issues newest first and stops at 20; a moved issue drops its local body and child heads in both exit/enter orders — tests `syncEngine bodies on open` and `syncEngine moved issue drops its local body` in
      `packages/application/src/sync/__tests__/syncEngine.test.ts`.
- [ ] **AC5** (judgment) The peek edits a description and adds a comment against `convex dev`, and
      a second browser sees the comment — screenshot pair in the PR.

## Verification

```sh
cd packages/convex-api && CONVEX_AGENT_MODE=anonymous bunx convex dev --once && cd -
bun run --cwd packages/convex-api test -- bodiesOffFeed comments
bun run --cwd packages/application test -- syncEngine
bun run format
bun run verify
```

The `convex dev --once` run regenerates `_generated` for `bodies.ts`, `comments.ts` and `model/children.ts`. If it fails for lack of a deployment or network, finish the edits that do not need `_generated`, then stop and report blocked (overview no-deployment rule).

## Stop and escalate if

- The RLS wrapper cannot run an async root lookup inside `wrapDatabaseReader` rules (the type says
  it can; a runtime failure means the child mode needs another design).
- The owner vetoes the overview's body-storage default (JSON snapshot plus integer revision) in
  favour of Yjs; this contract assumes snapshots.
