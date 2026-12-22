# Server-side search index, progressive retrieval, and agent document tools

- **Status:** proposed (2026-12-22). Tracker: pending (Linear MCP unavailable in session; link before cooking).
- **Defaults applied:** unified docs + issues search; 14 task-shaped MCP tools; `excerpt`/`outline` in `searchHeaders` (not synced `docs`); 16-scope fan-out cap with typed `notices`; `search:searchWorkspace` exposed as a `content` `guardedQuery`.

## Summary (one minute)

Rumik adds native Convex Tantivy full-text search, progressive document reading (`outline` and `section`), surgical section editing, and full discovery/graph routes across `/agent/v1`, `@rumik/agent-sdk`, `@rumik/mcp`, and `rumik` CLI. Two unsynced tables (`searchHeaders` and `searchBodies`) keep sync feeds and local SQLite replicas untouched while protecting Convex's 16 MiB transaction ceiling in multi-tenant Rumik Cloud and single-tenant BYOC deployments.

```mermaid
flowchart LR
  A["Agent (CLI or MCP)"] --> B["1. Search by readKey and grants"]
  B --> C["Unsynced headers and bodies (Tantivy)"]
  C -->|"keys, snippet, heading"| A
  A --> D["2. Read outline and links"]
  D --> E["3. Read target section"]
  E --> F["4. Patch section with baseBodyRev"]
  F --> G["Save, OT merge, or draft proposal"]
```

## What changes

| Thing             | Today                                                          | After                                                                                      |
| ----------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Full-text search  | Zero `.searchIndex()`; `issues.list` scans 500 titles per call | Tantivy `searchHeaders` + `searchBodies` for docs and issues                               |
| Doc reading       | `docs.get` always returns full body (up to 512 KiB)            | `mode: outline \| section \| full` with section sizes                                      |
| Doc editing       | Full-body overwrite only; CLI `docs update` lacks `--propose`  | Server-side `sectionOp` over ProseMirror + CLI `--propose`                                 |
| Discovery & graph | `docs.list` has no filters; folders/backlinks/revisions hidden | Filtered `docs.list`, `search`, folders, backlinks, revisions, doc comments, `drafts.list` |
| MCP surface       | 10 tools; no doc list/search; UUID `specDocId`; drops `links`  | 14 task-shaped tools; `DOC-N` spec key; renders doc `links`                                |
| CLI & skill       | Basic `docs list/get/update`; no `search` or `drafts list`     | Full CLI parity + updated `SKILL.md` (<= 150 lines)                                        |

## Decisions

| #   | Decision                                                                                   | Why                                                                                                                                                                  | Reopen when                                                                              | Lands in                                                |
| --- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | ------------------------------------------------------- |
| 1   | Native Convex Tantivy `searchIndex` inside `packages/convex-api`                           | Zero external services in Cloud and BYOC; avoids component serialization overhead. Rejected: standalone Convex Component day 1, external Meilisearch, bigram tables. | A second consumer proves a reusable component, or CJK/phrase operators become mandatory. | `docs/features/docs-bank.md`, `docs/features/agents.md` |
| 2   | Split unsynced `searchHeaders` (<= 10 KiB) and `searchBodies` (<= 32 KiB)                  | Preserves sync feed and stays well under Convex's 16 MiB read limit. Rejected: single combined table, fields on synced `docs`.                                       | Convex adds column projection on `withSearchIndex`.                                      | `docs/features/docs-bank.md`                            |
| 3   | Per-`readKey` Tantivy fan-out (cap 16 + `notices`) + separate `docGrants` path             | Eliminates RLS post-filter scans (including `user:` drafts) and enforces instant grant revocation. Rejected: workspace-wide search with post-filter.                 | Convex adds multi-value `IN` filters inside `withSearchIndex`.                           | `docs/features/agents.md`                               |
| 4   | Global scoring over per-scope candidates (exact key > header > body + coverage)            | Prevents weak #1 hits from tiny scopes outranking strong hits from large scopes. Rejected: pure per-scope RRF without global scoring.                                | Benchmark shows pure RRF or BYOK hybrid reranker wins.                                   | `docs/features/agents.md`                               |
| 5   | Pure ProseMirror top-level block sections & `sectionOp` via `saveBodyWith` / `hooks.merge` | Keeps server free of `remark` while preserving atomic replay, OT merge, and attachments. Rejected: server Markdown parsing, client full-body rewrite.                | Server adopts full Markdown parsing.                                                     | `docs/features/docs-bank.md`, `docs/features/agents.md` |
| 6   | Keep flat `/agent/v1` route table at 29 routes (6 new); expand MCP to 14 tools             | Reopens ten-tools decision and approaches ~30-route review threshold without REST churn or tool-prompt bloat. Rejected: 1 MCP tool per route.                        | Routes exceed ~35 or MCP tool count exceeds 18.                                          | `docs/features/agents.md`, `docs/features/mcp.md`       |
| 7   | Release strategy: Layer 1 `expand` (additive tables + backfill); Layers 2–4 `safe`         | Additive schema and backfill deploy before consumers; `issues.list` `text` switches to token-prefix search (1 page, `cursor`+`text` rejected).                       | A breaking route shape change is required.                                               | `docs/features/agents.md`                               |

## Layers

| #   | Goal                                                                                                                                                            | Criteria                                 | Risk      | Depends on |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | --------- | ---------- |
| 1   | Unsynced `searchHeaders` + `searchBodies`, pure ProseMirror section/scoring engine, 10 atomic write hooks, byte-budgeted backfill, and `search:searchWorkspace` | AC1, AC2, AC3, AC4, AC5, AC6, SC1–SC4    | 🟡 Medium | —          |
| 2   | `/agent/v1` discovery, progressive read, graph, surgical section edit routes (29 total), and `@rumik/agent-sdk` typed client + manifest                         | AC7, AC8, AC9, AC10, AC11, AC12, SC5–SC8 | 🟡 Medium | Layer 1    |
| 3   | `@rumik/mcp` 14 task-shaped tools, `DOC-N` spec key and `links` rendering fixes, and all "ten tools" copy updates                                               | AC13, AC14, SC9–SC11                     | 🟢 Low    | Layer 2    |
| 4   | `rumik` CLI parity (`search`, filtered `docs list`, `--outline`/`--section`, `--propose`, graph commands, `drafts list`) and `SKILL.md`                         | AC15, AC16, SC12–SC14                    | 🟢 Low    | Layer 2    |

## Open questions

- Linear tracker issue must be created and linked in Status before starting `cs-cook` (Linear MCP was unavailable in session).

## Out of scope

- Projects repo-bindings and `.rumik.yaml` (only an optional `projectId` filter hook is reserved in `searchHeaders`/`searchBodies`).
- Semantic/vector search or BYOK embedding providers (keep a clean pure scorer seam for future RRF fusion).
- Syncing document bodies or search projections into web/desktop offline SQLite replicas.
- Wiring web/desktop `Cmd+K` UI to `search:searchWorkspace` (separate follow-up; note reactive re-run cost on live OT ticks).
- Federated search across separate BYOC deployments.

## Failures this must protect against

- **Stale projection scope / missing write hook:** moving an issue (`applyIssueMove`), moving/publishing a doc (`moveDocScope`), or GitHub status automation (`githubPullRequests.ts`) must update projections using the post-write row; winning hits reload roots via guarded `ctx.db` as defense in depth.
- **RLS post-filter scan blowing 16 MiB in `user:` scope:** an agent without `personalScope` must filter Tantivy by `readKey = "user:<m>|agent:<agentId>"` so delegator drafts are never scanned and rejected post-query.
- **Grantee write rollback:** `searchHeaders`/`searchBodies` `insert` and `modify` policies must use `docWritable` (not `docScopeWritable`) so an `edit` grantee's first `saveBody`/`flushOtSession` never fails with `FORBIDDEN`.
- **Backfill exceeding 16 MiB:** `backfillSearchIndex` must budget by `contentJson` bytes (`<= 4 MiB` or `<= 8` rows per batch) with a resumable cursor.
- **1024-result starvation across teams:** `workspaceId`, `scopeKey`/`readKey`, and `archived: false` filter inside Tantivy per scope; `searchBodies` respects a hard global budget of 64 candidates (`<= 2 MiB`).
- **Revoked `docGrants` and source-folder leak:** revoked grants vanish immediately from search, and `folderId` is stripped on granted docs in search results, `docs.list`, and `docs.get`.
- **Live OT + `sectionOp` race & replay ordering:** solo `sectionOp` runs through `saveBodyWith` (`findChildReplay` before staleness check); live OT `sectionOp` splices against materialized body `R` (requiring `path`/`heading` or `index + expectedPath`) and passes `baseContent: R.content` to `hooks.merge`.
- **Empty or schema-invalid spliced doc:** deleting the last section falls back to one empty paragraph, and every spliced doc is validated with `editorSchema.nodeFromJSON(nextDoc).check()`.
- **Spoofed heading markers & ambiguous heading selectors:** body sentinels use ASCII record separator `U+001E` + `H<index>:\n` (stripped from snippets), and duplicate heading text returns `VALIDATION` with candidate paths.
- **Attachment orphaning on untouched sections:** `sectionOp` splices into the full body before `claimAttachments`/`orphanUnreferenced`, preserving images and files in other sections.
- **Sync feed bloat & contract drift:** search tables stay absent from `ROOT_KINDS`/`BOOTSTRAP_TABLES`/`operations`; `guardCoverage`, `functionClasses`, `agentRoutes`, `agentContextCatalog`, `agentSdkContract`, MCP tool count, and `SKILL.md <= 150` lines stay green.

## Acceptance criteria

- [ ] **AC1** `searchHeaders` and `searchBodies` are unsynced, policy-guarded tables with Tantivy `.searchIndex()` absent from `ROOT_KINDS` and `BOOTSTRAP_TABLES`.
- [ ] **AC2** All 10 doc/issue write and OT paths atomically update search projections with post-write rows; unchanged `contentHash` skips body writes.
- [ ] **AC3** Idempotent `backfillSearchIndex` populates projections in byte-budgeted batches (`<= 4 MiB` or `<= 8` rows) with resumable cursor.
- [ ] **AC4** `search:searchWorkspace` isolates workspaces, scopes, `user:` drafts (`readKey`), and live `docGrants`; revoked grants vanish immediately and strip `folderId` across search/list/get.
- [ ] **AC5** Search ranks exact keys above headers above bodies globally across scopes, caps at 16 scopes + 64 body reads with `notices`, and returns snippets with matched section.
- [ ] **AC6** Pure `@rumik/domain/docs` helpers extract top-level sections, slice sections, apply `SectionOp`, validate non-empty output, and score/tokenize search matches.
- [ ] **AC7** `POST /agent/v1/search` searches docs and issues with filters (`types`, `teamKey`/`scopeKey`, `status`, `tag`, `folderId`, `projectId`, `updatedAfter`, `limit`) and returns typed `notices`.
- [ ] **AC8** `docs.list` supports `text`, `status`, `tag`, `folderId`, `updatedAfter`, and `sort`, returning `excerpt` and `outlineCount` without reading full bodies.
- [ ] **AC9** `docs.get` supports `mode: "outline" | "section" | "full"` and `section` addressing (index, path, or unique heading; ambiguous returns `VALIDATION` with candidate paths).
- [ ] **AC10** `docs.update` supports atomic `sectionOp` via `saveBodyWith` (replay before staleness) and live OT `hooks.merge`, validating schema and preserving untouched attachments.
- [ ] **AC11** `/agent/v1` exposes `docs.folders`, `docs.backlinks`, `docs.revisions`, `docs.revision`, `drafts.list`, `DOC-N` on `comments.*`, `specDocKey` on `issues.get`, and description-inclusive `issues.list` `text`.
- [ ] **AC12** `@rumik/agent-sdk` exposes typed methods + section re-exports and passes `agentSdkContract.test.ts` and `agentContextCatalog.test.ts`.
- [ ] **AC13** `@rumik/mcp` ships 14 task-shaped tools (`rumik_search`, `rumik_docs_list`, `rumik_doc_graph`, `rumik_drafts_list` + upgraded tools) and updates all "ten tools" copy.
- [ ] **AC14** `rumik_issue_get` prints `DOC-N` instead of `specDocId` UUID, `rumik_doc_get` renders `links` plus outline/section modes, and `rumik_doc_write` supports `sectionOp` and proposals.
- [ ] **AC15** `rumik` CLI implements `search`, filtered `docs list`, `docs get --outline/--section`, `docs update --section/--propose`, `docs folders|backlinks|revisions|comments`, and `drafts list`.
- [ ] **AC16** `packages/cli/skills/rumik/SKILL.md` documents progressive retrieval, stays <= 150 lines, and passes all CLI skill and command contract tests.

---

## Detailed design

### 1. Data model (`searchHeaders` and `searchBodies`)

Two dedicated unsynced tables in `packages/convex-api/convex/schema.ts`, absent from `ROOT_KINDS`, `BOOTSTRAP_TABLES`, and `operations`:

#### `searchHeaders` (strictly <= 10 KiB per row)

```ts
searchHeaders: defineTable({
  workspaceId: v.string(),
  scopeKey: v.string(), // ws | team:<id> | user:<memberId>
  /** Partition key eliminating RLS post-filter scans in `user:` scope:
   *  - `"ws"` or `"team:<id>"` for shared rows
   *  - `"user:<memberId>|member"` for member-created private drafts
   *  - `"user:<memberId>|agent:<agentId>"` for agent-created private drafts */
  readKey: v.string(),
  entityKind: v.union(v.literal("doc"), v.literal("issue")),
  entityId: v.string(), // logical UUIDv7 of doc or issue
  teamId: v.optional(v.string()),
  folderId: v.optional(v.string()),
  projectId: v.optional(v.string()), // reserved filter hook for future Projects
  /** Doc status ("draft"|"in_review"|"published"|"deprecated") or issue statusId (never denormalized category). */
  status: v.string(),
  /** Docs: deduplicated manual + inlineTags. Issues: labelIds (never mutable label names). */
  tags: v.array(v.string()),
  title: v.string(),
  /** Title + top-level heading texts + (docs only) tag names; capped at 4 KiB UTF-8. */
  headerText: v.string(),
  /** ~240-char plain-text preview (same convention as `notes.excerpt`). */
  excerpt: v.string(),
  /** Total count of top-level sections in the body (unbounded by the 32-entry cap below). */
  outlineCount: v.number(),
  /** Capped at 32 entries (text <= 80 chars, path <= 160 chars, serialized <= 4 KiB) for fast matchedSection attribution. */
  outline: v.array(
    v.object({
      index: v.number(),
      level: v.number(),
      text: v.string(),
      path: v.string(),
      charCount: v.number(),
    }),
  ),
  /** SHA-256 of marked `bodyText` + serialized `outline` (catches heading-level edits too). */
  contentHash: v.string(),
  /** True when the body plain text exceeded MAX_BODY_INDEX_BYTES (32 KiB) and was truncated. */
  bodyTruncated: v.boolean(),
  archived: v.boolean(),
  createdBy: v.optional(actorValidator),
  updatedAt: v.number(),
})
  .index("by_entity", ["workspaceId", "entityKind", "entityId"])
  .index("by_ws_scope_kind", ["workspaceId", "scopeKey", "entityKind", "archived"])
  .searchIndex("by_header", {
    searchField: "headerText",
    filterFields: [
      "workspaceId",
      "scopeKey",
      "readKey",
      "entityKind",
      "status",
      "archived",
      "folderId",
      "projectId",
    ],
  })
```

#### `searchBodies` (<= 32 KiB plain text per row)

```ts
searchBodies: defineTable({
  workspaceId: v.string(),
  scopeKey: v.string(),
  readKey: v.string(),
  entityKind: v.union(v.literal("doc"), v.literal("issue")),
  entityId: v.string(),
  folderId: v.optional(v.string()),
  projectId: v.optional(v.string()),
  status: v.string(),
  archived: v.boolean(),
  createdBy: v.optional(actorValidator),
  /** Plain text embedding non-printable section sentinels `\u001eH<index>:\n`; capped at 32 KiB UTF-8. */
  bodyText: v.string(),
  contentHash: v.string(),
  updatedAt: v.number(),
})
  .index("by_entity", ["workspaceId", "entityKind", "entityId"])
  .searchIndex("by_body", {
    searchField: "bodyText",
    filterFields: [
      "workspaceId",
      "scopeKey",
      "readKey",
      "entityKind",
      "status",
      "archived",
      "folderId",
      "projectId",
    ],
  })
```

_Note:_ Drop stored `key` and `by_ws_key` — exact-key lookups reuse `parseIssueKey` + existing `getIssueByKey` (handling `previousPrefixes`) and `requireDocByKey` over existing `by_ws_number` indexes. Body matches past the 32 KiB UTF-8 cap are not indexed (`bodyTruncated: true` records this; headers/outline remain indexed).

#### Policy (`packages/convex-api/convex/lib/policy.ts`)

- Both `searchHeaders` and `searchBodies` use `mode: "asyncRule"`:
  - `read`:
    - `entityKind === "issue"`: `canRead(a, row.scopeKey)`.
    - `entityKind === "doc"`: `docReadable(rawDb, a, { id: row.entityId, workspaceId: row.workspaceId, scopeKey: row.scopeKey, createdBy: row.createdBy })`.
  - `insert` and `modify`:
    - `entityKind === "doc"`: `docWritable(rawDb, a, { id: row.entityId, workspaceId: row.workspaceId, scopeKey: row.scopeKey, createdBy: row.createdBy })` — allows both scope writers AND `edit` grantees so a grantee's first `saveBody` / `flushOtSession` never rolls back.
    - `entityKind === "issue"`: `requireWrite(a, row)`.

#### Bandwidth & 16 MiB Convex transaction ceiling math

- `MAX_BODY_INDEX_BYTES = 32_768` (32 KiB UTF-8, ~5,000 words).
- `MAX_SCOPES_PER_SEARCH = 16` (`ws` first, then sorted `team:*`, then caller's `user:` partition).
- Zero RLS post-filter waste on `user:` drafts:
  - Member or agent with `personalScope: true`: filters by `.eq("scopeKey", "user:<m>")` (every row in that scope is readable).
  - Agent **without** `personalScope`: filters by `.eq("readKey", "user:<m>|agent:<agentId>")` (only rows created by this agent are scanned by Tantivy).
- `by_header` reads at most `Math.min(160, Math.max(10, Math.floor(160 / scopeCount)) * scopeCount)` compact rows (`<= 1.6 MiB` worst case).
- `by_body` uses a strict global candidate cap `MAX_BODY_CANDIDATES = 64` distributed across scopes (`<= 2.0 MiB` worst case), well inside Convex's 16 MiB transaction limit.

### 2. Atomic write hooks & backfill runbook

One internal module `packages/convex-api/convex/model/searchIndex.ts` accepting `Pick<WriteCtx, "db">` (works on both guarded `ctx.db` and raw `ctx.db` in `materializeOt`, `githubPullRequests.ts`, and `backfillSearchIndex`):

- `syncDocSearch(db, doc, options?: { bodyContent?: unknown })`:
  - If `bodyContent` is provided: extracts `{ excerpt, outline, outlineCount, bodyText, bodyTruncated, contentHash }` via `@rumik/domain/docs`. Compares `contentHash` against existing `searchBodies.contentHash`: if unchanged, skips patching `searchBodies` (crucial for 5 s `materializeOt` ticks!). Always keeps `searchHeaders` metadata (`title`, `scopeKey`, `readKey`, `folderId`, `status`, `tags` = manual + `inlineTags`, `archived`, `updatedAt`) current.
  - If `bodyContent` is omitted (metadata-only write): patches `searchHeaders` metadata and updates `scopeKey`/`readKey`/`folderId`/`status`/`archived`/`updatedAt` on `searchBodies` without reading `bodies`. If no projection row exists yet (pre-backfill doc), creates a header-only row (`excerpt: ""`, `outline: []`, `outlineCount: 0`, `bodyTruncated: false`) and empty body row.
- `syncIssueSearch(db, issue, options?: { bodyContent?: unknown })`: same contract (using `status: issue.statusId`, `tags: issue.labelIds`, `projectId: issue.projectId`, `teamId: issue.teamId`; `headerText` holds title only — never mutable label names).
- **Exact 10 write hook points (exhaustive):**
  1. `model/docs.ts:createDoc` (after insert)
  2. `model/docs.ts:updateDoc` (after patch, passing post-patch doc)
  3. `model/docs.ts:archiveDoc` (after patch, `archived: true`)
  4. `model/docs.ts:moveDocScope` (passing the **post-move** `after` row with updated `scopeKey`/`folderId`/`inlineTags`)
  5. `model/children.ts:commitBody` (**after** `projectInlineTags` so `doc.inlineTags` is fresh; covers `saveBody`, `applyIssueCreate`, `materializeOt`, and `flushOtSession`)
  6. `model/issues.ts:applyIssueCreate` (after insert)
  7. `model/issues.ts:applyIssueUpdate` (after patch, passing post-patch issue)
  8. `model/issues.ts:applyIssueArchive` (after patch, `archived: true`)
  9. `model/moveIssue.ts:applyIssueMove` (passing the **post-move** `after` row with updated `scopeKey`/`teamId`/`statusId`)
  10. `lib/githubPullRequests.ts` raw automation status patch (line ~259, passing post-patch issue)
- **Backfill (`packages/convex-api/convex/search.ts:backfillSearchIndex`, `internalMutation`):**
  - Args: `{ workspaceId?: string; table?: "docs" | "issues"; cursor?: string | null }`.
  - Reads pages of `docs` then `issues`, stopping a batch when **either `>= 4 MiB` of `contentJson` has been read OR `8` rows have been processed**, then schedules the next batch via `ctx.scheduler.runAfter(0, internal.search.backfillSearchIndex, { workspaceId, table, cursor })`.
  - **Operator runbook:** run `npx convex run search:backfillSearchIndex '{}'` (or with `{ workspaceId }`) after deploying Layer 1. Deployment and production backfill require explicit owner authorization. Until backfill completes, unindexed legacy docs still resolve via exact key and `docs.list` (`excerpt: ""`, `outlineCount: 0`), while full-text search returns partial results for newly indexed rows.

### 3. Retrieval, `docGrants`, global scoring & notices (`packages/convex-api/convex/model/search.ts`)

#### Shared types

```ts
export type SearchNoticeCode =
  | "scopes_capped"
  | "terms_truncated"
  | "grants_capped"
  | "grant_bodies_capped"
  | "post_filter_applied";

export type SearchNotice = { code: SearchNoticeCode; message: string };

export type SearchHit = {
  entityKind: "doc" | "issue";
  entityId: string;
  key: string; // DOC-N or RMK-N (from canonical root)
  title: string; // from canonical root
  scopeKey: string; // from canonical root
  teamKey?: string;
  folderId?: string; // ALWAYS omitted for granted docs
  projectId?: string;
  status: string; // doc status or issue statusId
  tags: string[]; // docs: manual+inline tags; issues: labelIds
  score: number;
  snippet: string; // <= 240 chars, sentinels stripped
  matchedSection?: { index: number; path: string; text: string };
  updatedAt: number;
};

export type SearchWorkspaceResult = {
  hits: SearchHit[];
  notices: SearchNotice[];
};
```

#### Execution steps

1. **Tokenize & validate:** `tokenizeSearchQuery(query)` (shared pure function in `@rumik/domain/docs/searchScoring.ts`) trims `query` (1–200 chars), lowercases, splits on non-word boundaries, drops tokens > 32 bytes, keeps up to 16 unique tokens. If > 16 terms were present, push `{ code: "terms_truncated", message }`.
2. **Exact-key fast path:** scan query tokens with `parseIssueKey`. For any `DOC-N`, resolve via `requireDocByKey`-equivalent (nullable, guarded `ctx.db`). For any workspace issue prefix / `previousPrefixes`, resolve via `getIssueByKey`. Exact-key hits enter candidate map with `exactKeyMatch = true`.
3. **Scoped Tantivy fan-out:** determine target scopes from optional `teamKey`/`scopeKey` (never both -> `VALIDATION`) or `access.readableScopes` (ordered `ws`, sorted `team:*`, `user:<m>`). Cap at `MAX_SCOPES_PER_SEARCH = 16`; if truncated, emit `scopes_capped`.
   - For each scope partition: choose `filterField = "readKey"` (`user:<m>|agent:<agentId>`) for an agent without `personalScope` querying `user:<m>`, else `filterField = "scopeKey"`.
   - Query `searchHeaders.by_header` and `searchBodies.by_body` with `.eq("workspaceId", access.workspaceId).eq(filterField, value).eq("archived", false)` plus optional `.eq("entityKind", ...)` (when single type), `.eq("status", ...)` (for doc status or resolved single statusId), `.eq("folderId", ...)`, `.eq("projectId", ...)`. At most 7 filter expressions (Convex max 8).
4. **Separate `docGrants` discovery path:** when `"doc"` is included and no incompatible `scopeKey`/`folderId` filter excludes grants:
   - Enumerate active `docGrants` for each team in `access.teamIds` (`by_ws_scope`, capped at 200 per team; if hit, emit `grants_capped`).
   - Skip `docId`s already in `access.readableScopes`; deduplicate by `docId`.
   - Fetch each granted doc's `searchHeaders` row via guarded `ctx.db` (`by_entity`); if header tokens match, keep; for up to 32 remaining granted docs, fetch `searchBodies` via guarded `ctx.db` (if > 32 skipped, emit `grant_bodies_capped`). Score with the exact same pure scorer.
5. **Post-filters & global scoring (`scoreSearchCandidate` in `@rumik/domain/docs/searchScoring.ts`):**
   - Apply post-filters (`tag`, `updatedAfter`, multi-status `statusCategory` resolved from `statuses` table at query time). If post-filters drop candidates when candidate cap was saturated, emit `post_filter_applied`.
   - Deduplicate by `(entityKind, entityId)` and score globally using pure `scoreSearchCandidate`:
     - Exact key match: `+100`
     - Exact title substring (case-insensitive): `+40`
     - Header/title token coverage (`matchedHeaderTokens / totalQueryTokens`): `+0..30`
     - Outline heading token coverage: `+0..15`
     - Body token coverage + normalized Tantivy rank bonus (`1 / (60 + rank)`): `+0..20`
     - Recency tie-breaker (`updatedAt`): `+0..2`
   - Sort descending by `score`, then `updatedAt` desc, then `entityId`.
6. **Canonical root reload & snippet extraction (defense in depth):**
   - For the winning top `limit` (default 20, max 50) candidates, reload each canonical `docs` or `issues` row via guarded `ctx.db` (`by_logical_id`). Drop any missing or archived root. Take `title`, `scopeKey`, `status`, `updatedAt`, and derived `key` from the canonical root.
   - Strip `folderId` whenever a doc hit is reached via a grant (`!access.readableScopes.has(root.scopeKey)`). Also strip `folderId` for granted docs inside `toDocView` (`model/docs.ts:66-77`) so `docs.get`, `docs.list`, and `search` enforce the same zero-source-folder-leak invariant!
   - Extract snippet (`<= 240` chars) and `matchedSection` from `searchBodies.bodyText` using `extractSearchSnippet` (parsing `\u001eH<index>:\n` sentinels and mapping `<index>` to `searchHeaders.outline` or canonical body; stripping all sentinels before returning).

_Reactive UI note (for future `Cmd+K` PR):_ `search:searchWorkspace` is exposed as a `guardedQuery` (class `content`). One-shot agent calls pay zero reactivity cost; a future reactive web/desktop `Cmd+K` consumer should debounce or call on-demand so live OT materialization ticks every 5 s do not continuously re-run open search queries.

### 4. Pure ProseMirror section & surgical editing engine (`packages/domain/src/docs/sections.ts`)

Owned completely by `@rumik/domain/docs` (defines its own `ProseMirrorNode` / `ProseMirrorDoc` types; zero `remark`/`unified` imports). Re-exported by `@rumik/agent-sdk` so `@rumik/mcp` uses it without adding a direct `@rumik/domain` dependency.

#### Exact types

```ts
export type ProseMirrorNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: ProseMirrorNode[];
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
  text?: string;
};
export type ProseMirrorDoc = { type: "doc"; content: ProseMirrorNode[] };

export type SectionSummary = {
  /** 0 for leading intro blocks before first heading (only present if non-empty); 1..N for top-level headings. */
  index: number;
  /** 0 for intro; 1..6 for top-level heading blocks. */
  level: number;
  /** Trimmed heading plain text (`"(intro)"` for intro; `""` for an empty heading). */
  text: string;
  /** Ancestor breadcrumb (`"Architecture > Auth"`, `"(intro)"`, or `"(untitled)"` for empty heading segment). */
  path: string;
  /** Character count of plain text in this section (including owned subsections). */
  charCount: number;
};

export type SectionSelector = string | number;

export type SectionOp =
  | {
      kind: "replace";
      section: SectionSelector;
      expectedPath?: string; // optional safety check; required with numeric index during live OT
      content: ProseMirrorDoc; // replaces owned body blocks; heading block is preserved unless `heading` is set
      heading?: string; // optional rename of the section's heading (rejected on intro section 0)
    }
  | {
      kind: "append";
      section: SectionSelector;
      expectedPath?: string;
      content: ProseMirrorDoc; // inserted at end of section (before next sibling/parent heading)
    }
  | {
      kind: "prepend";
      section: SectionSelector;
      expectedPath?: string;
      content: ProseMirrorDoc; // inserted immediately after section's heading block (or doc start for intro)
    }
  | {
      kind: "delete";
      section: SectionSelector;
      expectedPath?: string; // removes heading block + all owned body/subsection blocks
    };
```

#### Semantics (zero ambiguity)

- **Top-level blocks only:** `extractSections(doc)` inspects only `doc.content` top-level nodes (`node.type === "heading"`). Headings nested inside blockquotes/callouts do NOT start sections (the UI's existing `extractOutline` in `explorer.ts` stays untouched so UI scroll-spy behavior is unchanged).
- **Empty headings start sections:** an empty `heading` block gets `text: ""`, path segment `"(untitled)"`, and a stable `index`.
- **Ownership range:** a heading of level `L` owns all following top-level blocks up to (not including) the next top-level heading with `level <= L`.
- **Selector resolution:**
  - `number`: exact `section.index`. If `expectedPath` is supplied and differs (case-insensitive trimmed), throws `SectionSelectorError("path_mismatch")`, mapped to `CONFLICT`.
  - `string`: first checks exact `path` match (case-insensitive trimmed); if none, checks `text` match (case-insensitive trimmed). If `0` matches -> `SectionSelectorError("not_found")` -> `NOT_FOUND`. If `> 1` matches -> `SectionSelectorError("ambiguous", candidates)` -> `VALIDATION` (`field: "section"`, `reason: "ambiguous"`, `options: candidates`).
- **Non-empty guarantee:** if `delete` or `replace` leaves `content: []`, `applyDocSectionOp` returns `{ type: "doc", content: [{ type: "paragraph" }] }`.
- **Server validation & replay (`children.ts:saveBodyWith`):**
  - Extract `saveBodyWith(ctx, access, ref, { operationId, baseRev }, transform)` in `packages/convex-api/convex/model/children.ts`:
    1. `findChildReplay` (replay succeeds BEFORE any staleness check!)
    2. `loadRoot` → `requireRootWrite` → `requireLiveRoot` → `requireLogicalId`
    3. `otSession` check (throws `OT_ACTIVE` on solo path)
    4. `baseRev === currentRev` staleness check (throws `CONFLICT` with `{ currentRev }`)
    5. Run `transform(existingContent)` → `neutralizeMentionLabels` → `editorSchema.nodeFromJSON(nextDoc).check()` (throws `VALIDATION` on invalid structure) → `serializeContent` (checks `MAX_BODY_BYTES`)
    6. `claimAttachments` → rate limit → `commitBody` (which runs `recordDocRevision`, `rebuildDocLinks`, `projectInlineTags`, and `syncDocSearch`!) → `orphanUnreferenced`.
  - `saveBody` becomes a 5-line wrapper around `saveBodyWith`.
- **Live OT `sectionOp` (`agentDocs.ts:updateDocForAgent` via existing `hooks.merge` seam — zero `docsCollab` import in `model/`):**
  - When `row.otSession !== undefined`:
    - Load latest materialized `bodies` row `R` (or empty doc at `rev: 0`).
    - Require selector to be a `string` (`path` or `heading`) OR a `number` paired with `expectedPath` (bare numeric index without `expectedPath` throws `VALIDATION` explaining that live sessions require a path/heading or `expectedPath`).
    - Apply `applyDocSectionOp(R.content, sectionOp)` and validate with `editorSchema.nodeFromJSON(nextDoc).check()`.
    - Call `hooks.merge(row, { baseBodyRev: R.rev, content: nextDoc, baseContent: R.content })` (passing `baseContent` prevents `BASE_UNAVAILABLE`).
    - Documented caveat (same as full-body OT merge in `docs/features/agents.md:86`): OT merge writes steps without recording `body.operationId`, so retrying a `merged` `append`/`prepend` can duplicate blocks; callers must re-read via `docs.get` before retrying.

### 5. `/agent/v1` routes & exact contracts (23 existing + 6 new = 29 routes)

New routes (6):

1. `search` (`read`):
   - Args: `{ query: string, types?: ("doc"|"issue")[], teamKey?: string, scopeKey?: string, status?: string, statusCategory?: StatusCategory, tag?: string, folderId?: string, projectId?: string, updatedAfter?: number, limit?: number (1..50, default 20) }`.
   - Returns: `SearchWorkspaceResult` (`{ hits: SearchHit[], notices: SearchNotice[] }`).
2. `docs.folders` (`read`):
   - Args: `{ teamKey?: string, scopeKey?: string }`.
   - Returns: `{ folders: Array<{ id: string; scopeKey: string; teamKey?: string; parentFolderId?: string; name: string; sortKey: string }> }` (no doc-count fan-out).
3. `docs.backlinks` (`read`):
   - Args: `{ key: string, cursor?: string }` (`DOC-N` or `ISSUE-N`; resolves target via `requireDocByKey`/`getIssueByKey` first so unreadable/unknown returns `NOT_FOUND`).
   - Returns: `{ backlinks: Array<{ docId: string; docKey: string; title: string; targetKey: string; label?: string }>, nextCursor: string | null }` (maps Convex `isDone ? null : continueCursor`).
4. `docs.revisions` (`read`):
   - Args: `{ key: string, cursor?: string }`.
   - Returns: `{ revisions: RevisionView[], nextCursor: string | null }`.
5. `docs.revision` (`read`):
   - Args: `{ key: string, revisionId: string }`.
   - Returns: `{ revision: RevisionView, content: unknown }`.
6. `drafts.list` (`read`):
   - Args: `{ limit?: number (1..100, default 50) }`.
   - Queries `changesets.by_ws_owner_status` with `status: "open"`, `.take(limit + 1)` via guarded `ctx.db` (enforcing `agentMayRead` / `personalScope`), loads up to 25 ops per changeset.
   - Returns: `{ drafts: Array<{ changesetId: string; name: string; source: string; status: "open"; opCount: number; createdAt: number; updatedAt: number; targets: Array<{ targetKind: "issue"|"doc"; opType: "create"|"update"|"archive"; targetId: string; key?: string; title?: string }> }>, truncated: boolean }`.

Extended existing routes:

- `docs.list`:
  - New optional args: `text?: string`, `status?: DocStatus`, `tag?: string`, `folderId?: string`, `updatedAfter?: number`, `sort?: "number" | "updated"` (default `"number"`).
  - Cursor format: `n<number>` for `sort: "number"`; `u<updatedAt>:<number>` for `sort: "updated"`.
  - When `text` is passed: runs `searchWorkspace({ query: text, types: ["doc"], ... })` returning one relevance-ordered page (`nextCursor: null`); sending both `text` and `cursor` returns `VALIDATION`.
  - Each `AgentDocView` adds `excerpt: string` and `outlineCount: number` (read from `searchHeaders.by_entity`, defaulting to `""` and `0` pre-backfill; `folderId` stripped on granted docs).
- `docs.get`:
  - New optional args: `mode?: "full" | "outline" | "section"` (default `"full"`), `section?: string | number`.
  - Validation: `section` without `mode: "section"` -> `VALIDATION`; `mode: "section"` without `section` -> `VALIDATION`.
  - `outline` is computed directly from the loaded `bodies` row via `extractSections` (always exact for `bodyRev`, uncapped).
  - `mode: "full"`: returns `{ doc, bodyRev, content, links, outline, backlinkCount, backlinkCountCapped }` (`backlinkCount` bounded via `docLinks.by_ws_target.take(101)`).
  - `mode: "outline"`: omits `content`, returns `{ doc, bodyRev, outline, totalChars, links, backlinkCount, backlinkCountCapped }`.
  - `mode: "section"`: returns `{ doc, bodyRev, section, content, links }`.
- `docs.update`:
  - New optional arg: `sectionOp?: { operationId: string, baseBodyRev: number, kind: "replace"|"append"|"prepend"|"delete", section: string|number, expectedPath?: string, content?: unknown, heading?: string }`.
  - Mutually exclusive with `body` (`VALIDATION` if both sent).
- `comments.list` & `comments.create`:
  - `key` accepts either `ISSUE-N` or `DOC-N` (dispatched by `parseIssueKey(key)?.prefix === "DOC"`).
  - For `DOC-N` on `comments.create`: explicitly checks `view.scopeKey === "ws"` and throws `FORBIDDEN` with `{ reason: "agent" }` (matching `updateDocForAgent`); `edit` grant or writable team doc allowed with `publish` scope.
- `issues.get`:
  - Adds `specDocKey?: string` (resolved via guarded `getDoc`, omitted if unreadable).
- `issues.list`:
  - When `text` is passed: sending `cursor` + `text` throws `VALIDATION`; otherwise queries `searchWorkspace({ query: text, types: ["issue"], teamKey, statusCategory, limit })` returning one relevance-ordered page (`nextCursor: null`) covering keys, titles, and descriptions. Update route summary in `AGENT_ROUTES`.

### 6. `@rumik/mcp` (14 tools) & copy updates

- Keep 10 existing tools (`rumik_context`, `rumik_issues_list`, `rumik_issue_get`, `rumik_issue_write`, `rumik_issue_start`, `rumik_issue_activity`, `rumik_comment_add`, `rumik_doc_get`, `rumik_doc_write`, `rumik_lease`) with upgrades:
  - `rumik_issue_get`: renders `- Spec document: DOC-3` (never raw UUID).
  - `rumik_doc_get`: adds `mode: "full" | "outline" | "section"`, `section`; renders `## Links` and `backlinkCount` (`100+` when capped).
  - `rumik_doc_write`: adds `section`, `sectionAction: "replace"|"append"|"prepend"|"delete"`, `expectedPath`, `heading` (supporting both live edits and `propose: true` / `onConflict: "propose"` by fetching current doc, splicing with `@rumik/agent-sdk`'s re-exported `applyDocSectionOp`, and parking via `client.drafts.proposeDocUpdate`).
  - `rumik_comment_add`: accepts `CORE-11` or `DOC-3`.
- Add 4 new read-only tools: `rumik_search`, `rumik_docs_list` (filters + optional `includeFolders`), `rumik_doc_graph` (`view: "backlinks"|"revisions"|"comments"|"all"`, optional `revisionId`), `rumik_drafts_list`.
- Update all "ten tools" references: `apps/fullstack-fn-and-convex/src/components/agents/connect-mcp.tsx`, `packages/mcp/package.json`, `packages/mcp/src/tools.ts:1`, `README.md`, and `docs/features/mcp.md`.

### 7. `rumik` CLI & `SKILL.md`

- `rumik search <query> [--types docs,issues] [--team KEY] [--status s] [--tag t] [--folder id] [--updated-after ISO] [--limit N] [--json]`
- `rumik docs list` adds `--text`, `--status`, `--tag`, `--folder`, `--updated-after`, `--sort number|updated`
- `rumik docs get <DOC-KEY>` adds `--outline`, `--section <index-or-path-or-heading>`
- `rumik docs update <DOC-KEY>` adds `--section <sel>`, `--expected-path <path>`, `--replace | --append | --prepend | --delete`, `--heading <title>`, `--propose`
- `rumik docs folders [--team KEY] [--scope <scopeKey>]`
- `rumik docs backlinks <DOC-OR-ISSUE-KEY> [--cursor c]`
- `rumik docs revisions <DOC-KEY> [--revision <id>] [--cursor c]`
- `rumik docs comments <DOC-KEY>` (and `rumik comments list|add` accepts `DOC-N` or `ISSUE-N` via shared `entityKeyArg`)
- `rumik drafts list [--limit N] [--json]`
- Update `packages/cli/skills/rumik/SKILL.md` (`<= 150` lines) with progressive retrieval workflow.

---

## Structural contract (per layer — supervised builder input)

### Layer 1 — Convex search tables, pure section/scoring engine, 10 write hooks, byte-budgeted backfill & `search:searchWorkspace`

- **Exemplars (`path:line`):**
  - `packages/domain/src/docs/explorer.ts:261-290` (pure ProseMirror traversal)
  - `packages/convex-api/convex/lib/noteExcerpt.ts:1-29` (plain-text extraction & 240-char excerpt)
  - `packages/convex-api/convex/model/children.ts:451-501` (atomic projection inside `commitBody` after `projectInlineTags`)
  - `packages/convex-api/convex/lib/policy.ts:250-298,472-477` (`asyncRule`, `docReadable`, `docWritable`)
  - `packages/convex-api/convex/model/docs.ts:375-460` (`moveDocScope` post-move `after` row)
  - `packages/convex-api/convex/model/moveIssue.ts:247-257` (`applyIssueMove` post-move `after` row)
- **Module map:**
  - `packages/domain/src/docs/sections.ts` (new): `ProseMirrorNode`/`ProseMirrorDoc`, `extractSections`, `extractDocSearchProjection`, `readDocSection`, `applyDocSectionOp`, `SectionSelectorError`.
  - `packages/domain/src/docs/searchScoring.ts` (new): shared `tokenizeSearchQuery`, `scoreSearchCandidate`, `extractSearchSnippet` (with `\u001eH<index>:\n` sentinel parsing/stripping).
  - `packages/domain/src/docs/index.ts` (edit): export section and scoring modules.
  - `packages/convex-api/convex/schema.ts` (edit): add `searchHeaders` and `searchBodies` tables + `by_header`/`by_body` search indexes.
  - `packages/convex-api/convex/lib/policy.ts` (edit): add `asyncRule` policies for `searchHeaders`/`searchBodies` (`docWritable` for doc insert/modify, `requireWrite` for issue insert/modify).
  - `packages/convex-api/convex/lib/functionClasses.ts` (edit): classify `search:searchWorkspace` and `model/search*` exports as `"content"`.
  - `packages/convex-api/convex/model/docBodies.ts` (edit): export existing `sha256Hex`.
  - `packages/convex-api/convex/model/searchIndex.ts` (new): `syncDocSearch`, `syncIssueSearch` taking `Pick<WriteCtx, "db">`.
  - `packages/convex-api/convex/model/search.ts` (new): `searchWorkspace` (exact-key fast path, per-`readKey`/`scopeKey` Tantivy fan-out, separate `docGrants` path, global scoring, canonical root reload, `folderId` stripping).
  - `packages/convex-api/convex/search.ts` (new): public `guardedQuery` `searchWorkspace` + `internalMutation` `backfillSearchIndex`.
  - `packages/convex-api/convex/model/docs.ts` (edit): wire `syncDocSearch` into `createDoc`, `updateDoc`, `archiveDoc`, `moveDocScope` (post-move `after` row), and strip `folderId` for granted docs in `toDocView`.
  - `packages/convex-api/convex/model/children.ts` (edit): wire `syncDocSearch`/`syncIssueSearch` into `commitBody` after `projectInlineTags`.
  - `packages/convex-api/convex/model/issues.ts`, `model/moveIssue.ts`, `lib/githubPullRequests.ts` (edit): wire `syncIssueSearch` into `applyIssueCreate`, `applyIssueUpdate`, `applyIssueArchive`, `applyIssueMove` (post-move `after` row), and GitHub raw status patch.
- **Seams / contracts:**
  - `@rumik/domain/docs`: `extractSections`, `extractDocSearchProjection`, `readDocSection`, `applyDocSectionOp`, `tokenizeSearchQuery`, `scoreSearchCandidate`, `extractSearchSnippet`.
  - `convex/model/searchIndex.ts`: `syncDocSearch(db, doc, options?)`, `syncIssueSearch(db, issue, options?)`.
  - `convex/model/search.ts`: `searchWorkspace(ctx, access, input) -> Promise<SearchWorkspaceResult>`.
- **Helpers to reuse:**
  - Export and reuse `sha256Hex` from `model/docBodies.ts`; reuse `docReadable`/`docWritable`/`canRead`/`requireWrite` from `lib/policy.ts`, `parseIssueKey`/`formatIssueKey` from `lib/issueKey.ts`, `getIssueByKey` from `model/issues.ts`, `docKey`/`getDoc` from `model/docs.ts`. Do not duplicate `extractOutline` inside `explorer.ts` for sections (keep `explorer.ts` UI outline untouched; `sections.ts` owns top-level section partitioning).
- **Structural criteria:**
  - **SC1:** No new `@rumik/markdown` subpath imports in `packages/convex-api` beyond the existing allowlist (`schema`, `mentions`, `attachments`, `links`, `tags`); all section/text/scoring logic lives in `@rumik/domain/docs`.
  - **SC2:** `searchHeaders` and `searchBodies` never appear in `ROOT_KINDS`, `BOOTSTRAP_TABLES`, or `operations`; `bodyText` <= 32 KiB UTF-8, `headerText` <= 4 KiB UTF-8, `outline` <= 32 entries / <= 4 KiB serialized.
  - **SC3:** Every `withSearchIndex` query passes `.eq("workspaceId", access.workspaceId)` and `.eq(filterField, value)` (`readKey` for agent `user:` without `personalScope`, else `scopeKey`) + `.eq("archived", false)` from `Access`; `searchBodies` reads obey hard global cap `<= 64`; winning hits reload canonical roots through guarded `ctx.db`.
  - **SC4:** Single source of truth for projection sync (`syncDocSearch`/`syncIssueSearch`) and ranking (`scoreSearchCandidate`), skipping `searchBodies` writes when `contentHash` (body + outline) is unchanged.
- **Lean test plan:**
  - `packages/domain/src/docs/__tests__/sections.test.ts`: top-level-only partitioning (ignoring headings inside callouts/blockquotes), empty headings, duplicate-heading path disambiguation, ambiguous error candidates, all 4 `SectionOp` kinds (including deleting last section -> non-empty paragraph), `## foo` inside code block never spoofed as heading sentinel, and pure `scoreSearchCandidate` / `tokenizeSearchQuery` / `extractSearchSnippet` fixture tests.
  - `packages/convex-api/tests/search.test.ts` (real `convex-test`, no mocked DB or policy): cross-workspace and cross-team isolation, `user:` draft `readKey` isolation (agent with vs without `personalScope`), `edit` grantee first `saveBody` succeeding without rollback, `moveDoc` / `moveIssue` / GitHub patch updating search scope immediately, `docGrants` live search + instant revoke + `folderId` stripped, 16-scope + grants/body cap `notices`, OT `materializeOt` sync + unchanged-hash skip, and byte-budgeted resumable `backfillSearchIndex`.
  - Existing `guardCoverage.test.ts`, `functionClasses.test.ts`, and `agentIssues.test.ts` markdown allowlist test must pass.

### Layer 2 — `/agent/v1` routes (29 total) + `@rumik/agent-sdk`

- **Exemplars (`path:line`):**
  - `packages/convex-api/convex/lib/agentRoutes.ts:406-525`
  - `packages/convex-api/convex/model/agentDocs.ts:140-252,364-464`
  - `packages/convex-api/convex/model/agentTracker.ts:70-160`
  - `packages/convex-api/convex/agentApi.ts:455-490` (`hooks.merge` seam)
  - `packages/agent-sdk/src/routes.ts:1-141` & `packages/agent-sdk/src/client.ts:1-120`
- **Module map:**
  - `packages/convex-api/convex/model/children.ts` (edit): introduce `saveBodyWith` (`findChildReplay` before staleness check + `editorSchema.nodeFromJSON().check()`), refactor `saveBody` as thin wrapper.
  - `packages/convex-api/convex/model/agentDocs.ts` (edit): extend `listDocsForAgent`, `getDocForAgent`, `updateDocForAgent` (`sectionOp` via `saveBodyWith` / `hooks.merge`); add `listDocFoldersForAgent`, `listBacklinksForAgent`, `listDocRevisionsForAgent`, `getDocRevisionForAgent`.
  - `packages/convex-api/convex/model/agentIssues.ts` (edit): add `specDocKey` to `getIssueForAgent`, back `listTeamIssuesPage` `text` with `searchWorkspace` (`cursor`+`text` -> `VALIDATION`), add bounded `listAgentDrafts` (`drafts.list`).
  - `packages/convex-api/convex/model/agentTracker.ts` (edit): dispatch `DOC-N` vs `ISSUE-N` in `listCommentsForAgent` / `createCommentForAgent` (explicit `ws` doc `FORBIDDEN` with `reason: "agent"`).
  - `packages/convex-api/convex/agentApi.ts`, `lib/agentRoutes.ts`, `lib/functionClasses.ts` (edit): register 6 new routes (`search`, `docs.folders`, `docs.backlinks`, `docs.revisions`, `docs.revision`, `drafts.list`) and extended validators/summaries.
  - `packages/agent-sdk/src/routes.ts`, `types.ts`, `client.ts`, `index.ts` (edit): sync `ROUTES`, add typed methods (`search`, `docs.folders/backlinks/revisions/revision/updateSection`, `drafts.list`, doc comments), and re-export `readDocSection`/`applyDocSectionOp`/`SectionOp` from `@rumik/domain/docs`.
- **Seams / contracts:**
  - Exact route inputs/outputs as defined in Detailed design §5.
- **Helpers to reuse:**
  - Reuse `listDocFolders` (`model/docFolders.ts`), `listBacklinks`/`listDocRevisions`/`getDocRevision` (`model/docs.ts`), `listComments`/`addComment` (`model/children.ts`), `resolveDocScope`/`requireDocByKey` (`model/agentDocs.ts`), `hooks.merge` seam in `agentApi.ts` (never import `docsCollab` from `convex/model/*`), and `editorSchema` from `@rumik/markdown/schema`.
- **Structural criteria:**
  - **SC5:** `AGENT_ROUTES` holds exactly 29 routes; every handler calls `requireRouteScope` first and invokes only `content` model functions; zero `convex/model/* -> docsCollab` imports.
  - **SC6:** `sectionOp` executes through `saveBodyWith` (solo, replay before staleness) and `hooks.merge` (live OT, with `baseContent: R.content`), validating with `editorSchema.nodeFromJSON().check()` and preserving untouched attachments.
  - **SC7:** `packages/agent-sdk/src/routes.ts` matches `AGENT_ROUTES` 1:1 (`agentSdkContract.test.ts` + `agentContextCatalog.test.ts`).
  - **SC8:** Unreadable/unknown keys return uniform `NOT_FOUND` (including `docs.backlinks`); ambiguous sections return `VALIDATION` with `options`; stale solo `baseBodyRev` or mismatched `expectedPath` returns `CONFLICT`.
- **Lean test plan:**
  - `packages/convex-api/tests/agentSearchAndDocs.test.ts` (real `convex-test` HTTP router via `t.fetch` + real `RumikClient`): `search` filters/notices, `docs.list` filters/sort/text+cursor validation + `excerpt`/`outlineCount`, `docs.get` full/outline/section/ambiguous/not-found/`backlinkCount` cap, `docs.update` `sectionOp` (solo, replay after success, stale conflict, untouched attachment preservation, live OT merge + bare-index refusal), `docs.folders`/`backlinks` (`NOT_FOUND` on unreadable)/`revisions`/`revision`, doc comments (`ws` `reason: "agent"` refusal, team + `edit` grant), `drafts.list` (`open` bound + `create` vs `update` targets), `issues.get` `specDocKey`, `issues.list` description match + `text`+`cursor` validation.
  - Existing `agentRoutes.test.ts`, `agentContextCatalog.test.ts`, `agentSdkContract.test.ts`, `functionClasses.test.ts` must pass.

### Layer 3 — `@rumik/mcp` (14 tools) + Settings/docs copy

- **Exemplars (`path:line`):**
  - `packages/mcp/src/tools.ts:56-438`
  - `packages/mcp/src/render.ts:88-199`
  - `packages/mcp/tests/tools.test.ts:1-80`
- **Module map:**
  - `packages/mcp/src/tools.ts` (edit): add `rumik_search`, `rumik_docs_list`, `rumik_doc_graph`, `rumik_drafts_list`; upgrade `rumik_doc_get`, `rumik_doc_write` (`sectionOp` + proposal splice via SDK re-export), `rumik_comment_add`; update header comment.
  - `packages/mcp/src/render.ts` (edit): add `searchMarkdown`, `docListMarkdown`, `docOutlineMarkdown`, `docGraphMarkdown`, `draftsListMarkdown`; render `specDocKey` in `issueMarkdown` and `links` + `backlinkCount` in `docMarkdown`.
  - `packages/mcp/package.json`, `README.md`, `apps/fullstack-fn-and-convex/src/components/agents/connect-mcp.tsx`, `docs/features/mcp.md` (edit): update "ten tools" copy to "fourteen tools".
  - `packages/mcp/tests/harness.ts`, `packages/mcp/tests/tools.test.ts`, `apps/fullstack-fn-and-convex/src/components/agents/__tests__/agentsView.test.tsx` (edit): update tests for 14 tools and rendering fixes.
- **Seams / contracts:**
  - `TOOLS` exports 14 `ToolSpec` items; all 9 read tools mark `readOnly: true`.
- **Helpers to reuse:**
  - Reuse `propose()`, `deriveId()`, `runTool()`, `errorMarkdown()`, `RumikClient`, and SDK-re-exported `applyDocSectionOp` (no direct `fetch` or `@rumik/domain` import).
- **Structural criteria:**
  - **SC9:** `@rumik/mcp` depends only on `@rumik/agent-sdk` and `@modelcontextprotocol/sdk` (MIT boundary intact).
  - **SC10:** `rumik_doc_write` with `sectionAction` + `propose: true` or `onConflict: "propose"` splices via SDK's `applyDocSectionOp` and parks a full-doc proposal without mutating the live doc.
  - **SC11:** Zero doc or issue UUIDs (`specDocId`, `docId`, `issueId`) or ProseMirror JSON appear in any tool's rendered Markdown (comment IDs stay rendered for `parentCommentId`).
- **Lean test plan:**
  - `packages/mcp/tests/tools.test.ts` (real in-memory MCP transport over fake `/agent/v1`): 14 tools + `readOnlyHint`, `rumik_search` + `notices`, `rumik_docs_list` + folders, `rumik_doc_get` outline/section/full + `links`, `rumik_doc_write` surgical section edit + conflict proposal, `rumik_doc_graph`, `rumik_drafts_list`, `rumik_issue_get` `DOC-N` (no UUID), `rumik_comment_add` on `DOC-N`.
  - `agentsView.test.tsx` updated for "fourteen tools".

### Layer 4 — `rumik` CLI parity + `SKILL.md`

- **Exemplars (`path:line`):**
  - `packages/cli/src/commands/docs.ts:19-271`
  - `packages/cli/src/commands/work.ts:1-80`
  - `packages/cli/skills/rumik/SKILL.md:1-108`
- **Module map:**
  - `packages/cli/src/commands/search.ts` (new): `rumik search <query>`.
  - `packages/cli/src/commands/docs.ts` (edit): filters/sort on `docs list`, `--outline`/`--section` on `docs get`, `--section`/`--expected-path`/`--replace`/`--append`/`--prepend`/`--delete`/`--heading`/`--propose` on `docs update`, and `docs folders`, `docs backlinks`, `docs revisions`, `docs comments`.
  - `packages/cli/src/commands/work.ts` (edit): add `drafts list` and `entityKeyArg` accepting `DOC-N` or `ISSUE-N` for `comments list|add`.
  - `packages/cli/src/index.ts`, `packages/cli/src/commands/orientation.ts` (edit): register commands and update `guide`.
  - `packages/cli/skills/rumik/SKILL.md` (edit): add progressive retrieval flow within 150-line budget.
  - `packages/cli/tests/fakeServer.ts`, `search.test.ts` (new), `docs.test.ts`, `work.test.ts`, `skill.test.ts` (edit): behavioral tests and fake server parity.
- **Seams / contracts:**
  - Deterministic sorted `--json`, zero ANSI, exit codes `0–4` via `exitCodeFor`.
- **Helpers to reuse:**
  - Reuse `readMarkdownFile`, `table`, `truncate`, `requireTeam`, `usageError`, `client.drafts.proposeDocUpdate`, and `applyDocSectionOp` from `@rumik/agent-sdk` (or `@rumik/domain/docs`).
- **Structural criteria:**
  - **SC12:** Zero third-party CLI parsers added; every flag lives in `Command.options` (`util.parseArgs`) and has a tested `--help` example.
  - **SC13:** `docs update --propose` (full or `--section`) never mutates live docs and exits `0` with deterministic changeset output.
  - **SC14:** `SKILL.md` stays `<= 150` lines and references only real commands and flags (`packages/cli/tests/skill.test.ts`).
- **Lean test plan:**
  - `packages/cli/tests/search.test.ts` and updated `docs.test.ts`, `work.test.ts`, `errors.test.ts`, `orientation.test.ts`, `skill.test.ts` (real `run(argv, runtime)` against `fakeServer`, never mocking `RumikClient`).
