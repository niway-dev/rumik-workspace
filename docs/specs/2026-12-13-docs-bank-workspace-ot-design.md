# Docs bank workspace, `docGrants`, Convex OT and offline ADE merge (Layer 7)

- **Status:** proposed (2026-12-13), revised after one independent verifier review (`claude-opus-5-5`, high effort). Tracker: [GitHub #77 — Docs bank workspace](https://github.com/niway-dev/rumik-workspace/issues/77).
- **Parent:** Layer 7 delta of the approved [scoped data model spec](2026-12-09-scoped-data-model-design.md) (Layers 7a–7b, §3.4, §6, AC10–AC11, AC20). Reopens Decision 1 (`docGrants` additive sharing), `docs/features/docs-bank.md` (single-writer body & key-only wiki-links), `docs/features/scoped-sync.md` (single-writer body), and `docs/features/issues.md` (`specDocId` move rule).
- **UI baseline:** Rumik v7 Page 1 (contextual Docs Explorer, workspace-wide repo, Knowledge bank table, 3-way offline merge + ADE; Claude Design `Rumik Workspace v7`).

## Summary (one minute)

Rumik's Docs Bank makes documents permanent workspace memory independent of tickets (`Issue.specDocId`). Documents are leaves inside explicit VS Code-style folders across workspace (`ws:`), team (`team:`), cross-team shared (`docGrants` online-only with minimal shell), and private draft (`user:`) scopes. ProseMirror JSON (`bodies.contentJson`) stays the sole canonical format—zero Yjs. Solo editing uses `baseRev`; `@convex-dev/presence` (30 s) and batched Convex OT attach only when two or more editors overlap, with a server-owned session handover and scheduled materialization. Offline edits in Web/Desktop SQLite reconcile via deterministic block-level LCS 3-way merge and a tool-disabled local ADE CLI resolver.

```mermaid
flowchart LR
  subgraph Scopes["Document Scopes & Access"]
    WS["ws: Workspace Docs\n(warm replica)"]
    TM["team: Team Folders & Docs\n(warm replica)"]
    GR["docGrants → Grantee Feed\n(shell synced; doc online-only)"]
    US["user: Private Drafts\n(warm replica)"]
  end
  subgraph Storage["Canonical Storage (ProseMirror JSON)"]
    BD["bodies.contentJson + rev"]
    OT["Conditional Convex OT\n(>=2 editors, 400ms/1s batch,\nserver otSession + scheduled flush)"]
    PR["@convex-dev/presence (30s)"]
    SQ["SQLite (Web OPFS + Desktop)\ndoc_search FTS5 + offline_doc_drafts"]
  end
  WS & TM & US --> SQ
  WS & TM & GR & US --> BD
  PR -->|">=2 editors"| OT
  OT -->|"scheduled materialize"| BD
  SQ -->|"reconnect: LCS 3-way + sandboxed ADE"| BD
  BD <-->|"@rumik/markdown"| MD["Desktop .md Mirror & /agent/v1"]
```

## What changes

| Thing                 | Today (on `main`)                                  | After                                                                                                                |
| --------------------- | -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Document model        | `@rumik/markdown` spike only; no Convex doc tables | `docCounters`, `docFolders`, `docs`, `docRevisions`/`docRevisionBodies`, `docLinks`, `docGrants`, `issues.specDocId` |
| Bodies & changesets   | Hardcoded to `rootKind: "issue"`                   | Generalized to `"issue" \| "doc"` with async `policy.ts` + JSON-text body patches                                    |
| Cross-team sharing    | Not supported (strict single `scopeKey`)           | `docGrants` shell syncs to grantee; doc/body read online-only; scrubbed on revoke                                    |
| Docs navigation       | Docs tree nested inside team sidebar (v6)          | Global `Workspace Docs` + flat team `Docs`; contextual 256 px Docs Explorer (v7 Page 1)                              |
| Live collaboration    | Single-writer `baseRev` only                       | Solo stays `baseRev`; ≥2 editors enter server-managed `otSession` with batched OT                                    |
| Offline editing       | Conflict error on stale `baseRev`                  | Local SQLite draft → deterministic LCS 3-way block merge + sandboxed local ADE CLI                                   |
| Agents & `.md` mirror | `/agent/v1` covers issues only; no file mirror     | `/agent/v1/docs.*` routes + Desktop `.md` mirror (`mirror_manifest` + canonical path jail)                           |

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                             | Why                                                                                                                                                                                                                                               | Reopen when                                                                                  | Lands in                     |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- | ---------------------------- |
| 1   | Keep `bodies.contentJson` (ProseMirror JSON + `rev`) as sole canonical format; no Yjs                                                                                                                                                                                                                                                                                                                | One format serves `@rumik/markdown`, FTS5, diffs, and `/agent/v1`; Convex cost is driven by write frequency × fan-out. Rejected: Yjs hybrid (two formats, binary opacity)                                                                         | Offline P2P multi-hour auto-merge without human review is required                           | `docs/features/docs-bank.md` |
| 2   | Solo editing uses `baseRev`; ≥2 editors attach `@convex-dev/presence` (30 s, server-derived `userId`, no `sendBeacon`) and batched Convex OT (400 ms/1,000 ms) behind 5 `guarded*` wrappers + server-owned `otSession` handover & scheduled materialization                                                                                                                                          | Preserves `guardCoverage.test.ts`, avoids solo/OT handover loss and client-crash split-brain, and keeps costs bounded. Rejected: unbatched OT; client-only snapshot flush; 60 Hz DB cursors                                                       | Spike 7.0 fails a cost/reliability gate (switch to Plan-B ~900-line OT fork in Rumik tables) | `docs/features/docs-bank.md` |
| 3   | Layer 7.0 spike runs before production OT (7.4) to benchmark real Log Streams I/O, `@rumik/markdown/schema` in Convex V8, custom guarded hooks, 3-way `transform`, and 10-writer OCC                                                                                                                                                                                                                 | Honors `AGENTS.md`: validate Convex V8 schema import, auth I/O, and contention before committing to production OT. Rejected: shipping unmeasured OT                                                                                               | Never                                                                                        | `docs/features/docs-bank.md` |
| 4   | Explicit `docFolders` table (NFC-normalized, traversal-safe names); `docs` are always leaves with optional `compactFolders` (`a/b`)                                                                                                                                                                                                                                                                  | VS Code/Figma tree clarity, zero hidden Notion subpages, and safe Desktop `.md` mirror paths. Rejected: page-as-folder trees                                                                                                                      | Folders must hold rich page bodies                                                           | `docs/features/docs-bank.md` |
| 5   | Immutable workspace-wide `DOC-N` keys via `docCounters`, reserving `"DOC"` out of workspace `issuePrefix`                                                                                                                                                                                                                                                                                            | Prevents `[[DOC-N]]` ambiguity with issues and keeps wiki-links stable across scope moves (accepts minor draft numbering gaps). Rejected: per-team or path keys                                                                                   | Workspaces need customizable doc prefixes                                                    | `docs/features/docs-bank.md` |
| 6   | Cross-team sharing uses additive `docGrants` (`team:` docs only, max 20/doc, single row per `(ws, doc, grantee)`): only the minimal shell syncs to `team:<grantee>`; the granted doc and body are read/edited online-only via guarded queries; revoke scrubs snapshot fields and archives; `edit` grants cannot patch `scopeKey`/`folderId`/`archivedAt`                                             | Matches existing admin live-query pattern (`model/sync.ts`), avoids breaking `engine.ts` warm-scope invariants or `headRev` counters, and leaks zero source folders or revoked titles. Rejected: grantee replica projection                       | Teams need offline editing or FTS5 over cross-team shared docs                               | `docs/architecture.md`       |
| 7   | Docs are permanent and independent of tickets (`issues.specDocId` + `by_ws_spec_doc`): closing/canceling an issue never touches its doc; writing `specDocId` requires team-wide readability; `moveIssue`, grant revoke, and doc archive/move clear unreadable `specDocId` links                                                                                                                      | Preserves engineering memory after ticket closure while preventing cross-team existence leaks. Rejected: ticket-as-doc; unconditional clear on move                                                                                               | Teams require coupled issue-doc archival                                                     | `docs/features/issues.md`    |
| 8   | Publishing a `user:` doc to `team:` or `ws:` hard-deletes draft-era `docRevisions`, `comments`, and OT deltas, bumps `otEpoch` (OT key `${docId}:${otEpoch}`), and writes fresh `rev: 1`                                                                                                                                                                                                             | Enforces private-draft invariant even under child-table inheritance where old rows would otherwise become team-readable. Rejected: leaving draft child rows attached                                                                              | Teams opt in to draft audit trails                                                           | `docs/features/docs-bank.md` |
| 9   | Split revision metadata (`docRevisions`) from revision payloads (`docRevisionBodies`), drop `headBodyRev` on `docs`/`docGrants`, and store doc body patches in `changesetOps.patch` as JSON text (`contentJson`)                                                                                                                                                                                     | Keeps history listing cheap (avoiding 25 MiB reads), eliminates body-vs-title OCC conflicts, and respects Convex's 16-level nesting limit. Rejected: inline revision bodies; nested ProseMirror objects in `changesetOps`                         | Convex adds field projection or raises nesting limits                                        | `docs/features/docs-bank.md` |
| 10  | Offline edits (warm scopes only) persist in `offline_doc_drafts`; reconnect runs deterministic block-level LCS 3-way merge (`@rumik/domain/docs`) where delete-vs-modify, same-anchor insert-vs-insert, and ambiguous repeated blocks always conflict; `Resolve with ADE` runs a sandboxed local CLI (no shell, fixed `argv`, tools disabled, empty temp cwd, timeout) with mandatory human approval | Prevents silent CRDT semantic corruption, stops prompt injection from untrusted team text into local shells (`docs/architecture.md`), and preserves "use your own subscription". Rejected: silent CRDT merge; shell-interpolated/tool-enabled CLI | Users need sub-paragraph inline conflict markers                                             | `docs/features/docs-bank.md` |
| 11  | Navigation follows v7 Page 1: global sidebar adds `Workspace Docs` and keeps flat `Docs` per team; Docs swaps to one contextual 256 px Explorer (`← Workspace`, `Inbox`/`Agents` badges, `⌘K`); editable Properties appear once below title, right `Inspector` holds only Outline, technical metadata, and Linked Issues                                                                             | Eliminates double-scroll clutter, scales to 30+ teams without illegible monogram rails, preserves Web badge visibility, and removes property duplication. Rejected: dual sidebars; 48 px team-monogram rail                                       | App adds 5+ global modules needing a fixed module rail                                       | `docs/features/docs-bank.md` |
| 12  | Agents (`/agent/v1/docs.*`) follow `agentMayRead` for `user:` docs, cannot write `ws:` directly (propose via draft), require `publish` key scope for live creates, and apply updates over active OT via 3-way merge + `transform` (falling back to `CONFLICT`/draft on overlap)                                                                                                                      | Preserves server authority, `FUNCTION_CLASSES`, and zero silent revert of live human edits. Rejected: blind `base -> next` step replay over diverged OT docs                                                                                      | Agents gain delegated `ws:` write scopes                                                     | `docs/features/agents.md`    |

## Layers

| #   | Goal                                                                                                                                                                                                                                                                                                                                                                              | Criteria   | Risk      | Depends on                  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | --------- | --------------------------- |
| 7.0 | Convex OT & Presence spike (dev-only route): `@rumik/markdown/schema` V8 import, custom guarded wrappers + 400 ms/1,000 ms batching, Log Streams I/O benchmark (1/3/10 editors), 3-way `transform`, 10-writer OCC, Go/Plan-B record                                                                                                                                               | AC1        | 🟡 Medium | Umbrella 1, 3b (shipped)    |
| 7.1 | Docs data model, `docGrants` & `@rumik/markdown`: Convex tables (`docCounters`, `docFolders`, `docs`, `docRevisions`/`docRevisionBodies`, `docLinks`, `docGrants`, `issues.specDocId` + `by_ws_spec_doc`), `policy.ts` `asyncRule`/`child`, `"DOC"` reservation, publish draft purge, `changesetOps` JSON-text body patches, `@rumik/markdown` links/frontmatter                  | AC2–AC7    | 🔴 High   | Umbrella 1, 3b, 4 (shipped) |
| 7.2 | Docs Workspace UI (v7 Page 1) & `doc_search` FTS5: `replica-v2.sql` (`doc_search`/`doc_search_ids`, typed Desktop Rust commands, `purgeScope` & `withBodyDrop` for docs), Web/Desktop global `Workspace Docs`, contextual Docs Explorer, `Editor` (solo `baseRev`, Properties, technical `Inspector`, `Share`, `Publish`), `Table`, online-only `docGrants` UI, `Issue.specDocId` | AC8–AC10   | 🟡 Medium | 7.1                         |
| 7.3 | Offline 3-way merge & sandboxed ADE: `replica-v3.sql` (`offline_doc_drafts`, export-before-purge guard), deterministic LCS 3-way merge in `@rumik/domain/docs` with golden tests, `Offline Conflict` 3-column Git diff UI, open `ConflictResolver` hook + sandboxed Desktop CLI ADE (no shell, tools disabled, empty temp cwd, hostile-input test)                                | AC11, AC12 | 🟡 Medium | 7.1, 7.2                    |
| 7.4 | Live Presence & conditional Convex OT: `@convex-dev/presence` (30 s, server `userId`), server-owned `otSession` handover (`saveBody` → `OT_ACTIVE`, scheduled server materialization), batched OT wrappers or Plan-B fork, 3-way `transform` on draft `Publish`                                                                                                                   | AC13, AC14 | 🔴 High   | 7.0, 7.1, 7.2               |
| 7.5 | `/agent/v1/docs.*` routes (`docs.list`, `docs.get`, `docs.create`, `docs.update`, `docs.publish`) with `FUNCTION_CLASSES`, `agentMayRead`, `ws:` write guard, `publish` scope enforcement, and 3-way `transform` over active OT                                                                                                                                                   | AC15       | 🟡 Medium | 7.1, 7.4                    |
| 7.6 | Desktop `.md` mirror (`replica-v4.sql` `mirror_manifest`, team-id-safe layout, Rust canonicalized root jail ↔ `classifyMirrorScan`, stale edits → private changeset per umbrella AC11) + feature docs absorption and spec deletion                                                                                                                                                | AC16       | 🔴 High   | 7.1, 7.2, 7.4               |

## Open questions

Each carries a default applied unless the owner overrides it:

1. **Doc deletion vs. archive.** Default: soft archive (`archivedAt`), matching issues and views; archiving a doc scrubs/archives active `docGrants` and clears dangling `specDocId` links.
2. **Who manages top-level `ws:` folders.** Default: workspace owners and admins create/rename/archive `ws:` folders; any active member can publish a doc into `ws:` or edit `ws:` docs.
3. **Who can grant/revoke `docGrants` and whether `view` grantees can comment.** Default: members with `canWrite(a, doc.scopeKey)` grant/revoke; `view` grantees are read-only (cannot comment, matching `child` write rules).
4. **Ghost links `[[Uncreated Doc]]`.** Default: stored in `docLinks` (`targetKind: "ghost"`) and rendered muted; only writers can click to create a doc and convert the link in that source doc (readers see muted text; other docs' ghost links stay untouched until opened/edited).
5. **Default ADE CLI presets in Desktop.** Default: disabled until configured in Settings; built-in presets for `claude`, `codex`, and `opencode` using verified tool-disabled flags (no arbitrary shell template interpolation; only `{promptFile}`).

## Out of scope

- Yjs / CRDT binary sync and offline peer-to-peer auto-merge without human review.
- Real-time 60 Hz cursor coordinates stored in Convex tables.
- Offline editing, local FTS5, or `.md` mirroring of cross-team `docGrants` docs (online-only in v1).
- Folder-level `docGrants`, individual-user `docGrants`, and external guest/public link sharing.
- Nested subpages inside documents (Notion page-as-folder model).
- Server-hosted or Rumik-billed AI conflict resolution.
- `rumik docs checkout` CLI workflow (waits for Layer 8b CLI).
- Binary image uploads / Convex File Storage attachments (base64 images remain rejected by `MAX_BODY_BYTES`).
- Daily notes automation and workspace-level saved views.

## Failures this must protect against

None has been observed; nothing in Layer 7 is built yet beyond `@rumik/markdown`.

1. **Unbatched OT blows up Convex bill:** keystroke-level mutations spike calls/I/O. Countered by Decision 2, AC1, AC13.
2. **Auth-check I/O or stock hook mismatch breaks OT/Presence:** `guarded*` requires `workspaceId`, and `sendBeacon` cannot authenticate. Countered by Spike 7.0 custom hooks, Decision 2, AC1, AC13.
3. **Component bypasses `guardCoverage.test.ts` or `FUNCTION_CLASSES`:** raw `syncApi` lacks `__rumikGuard`. Countered by 5 `guarded*` wrappers + `FUNCTION_CLASSES` entries and AC2, AC13, AC15.
4. **Solo ↔ OT handover drops edits or causes split-brain:** Editor #2 seeds OT while Editor #1 has unsaved solo typing, or both editors crash before client `onSnapshot`. Countered by server-owned `otSession` (`OT_ACTIVE`) + scheduled server materialization (Decision 2, AC14).
5. **Cross-team leakage through `docGrants` or revoked rows:** grantee sees source folders/siblings, revoked `docTitle` lingers in bootstrap, or `edit` grantee patches `scopeKey`/`folderId`/`archivedAt`. Countered by Decision 6 minimal shell, revoke scrub, and model field allowlist (AC4).
6. **Draft history leaks on `Publish`:** child `docRevisions`, `comments`, or OT deltas (`docId`) become team-readable once `doc.scopeKey` changes. Countered by hard-deleting draft child rows + `${docId}:${otEpoch}` OT keying (Decision 8, AC5).
7. **Closing or moving a ticket destroys or leaks a doc:** closing archives the doc, or `moveIssue` / grant revoke leaves a cross-team `specDocId`. Countered by Decision 7 team-readability check + `by_ws_spec_doc` cleanup (AC6).
8. **`DOC-N` collides with workspace `issuePrefix: "DOC"`:** `[[DOC-5]]` becomes ambiguous. Countered by reserving `"DOC"` in `validateUppercaseKey` (Decision 5, AC7).
9. **Path traversal escapes Desktop `.md` mirror root:** a folder named `..` writes outside the mirror root. Countered by NFC + strict folder name validation + Rust canonical path containment check (Decision 4, AC3, AC16).
10. **Hostile doc text hijacks local ADE CLI (prompt/command injection):** malicious `theirs` text executes shell commands or reads `~/.ssh` before user approval. Countered by no-shell fixed `argv`, tool-disabled preset flags, empty temp cwd, timeout, and adversarial test (Decision 10, AC12).
11. **Silent semantic corruption on offline merge or agent `transform`:** guessing ambiguous LCS blocks or replaying stale `base -> next` steps reverts human edits. Countered by deterministic conflict rules + 3-way merge before `transform` (Decisions 10, 12, AC11, AC14, AC15).
12. **Leaving a scope leaves orphaned local doc state or silently wipes offline drafts:** `purgeScope` misses `doc_search`/mirror files or deletes unsynced `offline_doc_drafts`. Countered by full scope cleanup + warning/export guard (AC8, AC11).
13. **Revision history or changeset patches hit Convex limits:** 50 inline 512 KiB revisions exceed read limits, or nested ProseMirror JSON in `changesetOps.patch` exceeds 16 levels. Countered by `docRevisionBodies` split + JSON-text body patches (Decision 9, AC2).
14. **Agent escalates scope via `ws:` write, `docs.create`, or `docGrants`:** agent writes `ws:` or reads a grant outside its key's `teamIds`. Countered by `a.teamIds` grant intersection, `ws:` write denial, and `publish` scope gate (Decision 12, AC15).
15. **Stale `.md` file save silently overwrites web edits:** desktop mirror writes older content over newer server `rev`. Countered by `classifyMirrorScan` + private changeset conflict flow (AC16).

## Acceptance criteria

- [ ] **AC1** Spike 7.0 validates `@rumik/markdown/schema` in Convex V8, custom guarded OT/Presence hooks, and Log Streams calls/`database_io_read_bytes`/OCC for 1, 3, and 10 editors with 400 ms/1,000 ms batching plus 3-way `transform`, and records the Go/Plan-B decision.
- [ ] **AC2** Convex schema adds `docCounters`, `docFolders`, `docs`, `docRevisions`, `docRevisionBodies`, `docLinks`, `docGrants`, and `issues.specDocId` (`by_ws_spec_doc`); `bodies`, `comments`, `changesetOps` (JSON-text body patch), `policy.ts` (`asyncRule` + `child`), and `FUNCTION_CLASSES` generalize to `"issue" | "doc"` while `guardCoverage.test.ts` and `functionClasses.test.ts` pass.
- [ ] **AC3** `docs` are leaves inside NFC-normalized, traversal-safe `docFolders` (unique sibling names per scope/parent via Convex OCC); `ws:` docs read across active members, `team:` by members/admins, and `user:` by owner only (`agentMayRead` for agents).
- [ ] **AC4** `docGrants` shares an individual `team:` doc (`view` or `edit`, max 20/doc, single row per `(ws, doc, grantee)`): only the minimal shell syncs, the doc/body are read online-only, `edit` grantees get `FORBIDDEN` on `scopeKey`/`folderId`/`archivedAt`, and revoke scrubs snapshot fields and hides the doc immediately.
- [ ] **AC5** Publishing a `user:` doc to `team:` or `ws:` hard-deletes draft `docRevisions`, `comments`, and OT state, bumps `otEpoch` (`${docId}:${otEpoch}`), and writes `rev: 1`; a teammate listing revisions/comments/steps sees only `rev: 1`.
- [ ] **AC6** Closing, canceling, or archiving an issue never touches its linked `specDocId` doc; setting `specDocId` requires team-wide readability, and `moveIssue`, grant revoke, and doc archive/move clear unreadable `specDocId` links.
- [ ] **AC7** `"DOC"` is reserved out of `issuePrefix`; `@rumik/markdown` round-trips `DOC-N` wiki-links, `[[Ghost Title]]` ghost links (writer-only conversion), and typed frontmatter (`icon`, `status`, `owner`, `tags`) while strictly rejecting unsupported Markdown/HTML.
- [ ] **AC8** Append-only `replica-v2.sql` adds `doc_search` (FTS5) + `doc_search_ids` on Web (WASM OPFS) and Desktop (typed Rust commands), `withBodyDrop` handles `docs`, and `purgeScope` cleans `doc_search` without breaking v1 upgrades.
- [ ] **AC9** Web and Desktop ship v7 Page 1 navigation: global sidebar adds `Workspace Docs` and keeps flat `Docs` per team; Docs swaps to a single 256 px Docs Explorer (`← Workspace`, `Inbox`/`Agents` badges, `⌘K`, `a/b`, 4 sections).
- [ ] **AC10** Docs Workspace renders `Editor` (editable Properties strip below title, deduplicated technical right `Inspector`, solo `Confluence · rev N` save via `bodies.ts`, `Share` `docGrants` popover, online-only viewer/editor for granted docs), `Table / Knowledge bank`, and `Issue.specDocId` picker.
- [ ] **AC11** `replica-v3.sql` adds `offline_doc_drafts` (with export/warning guard on scope purge); pure LCS 3-way block merge in `@rumik/domain/docs` passes golden tests (untouched auto-merge, delete-vs-modify, same-anchor inserts, repeated identical blocks → conflict) and drives the 3-column `Offline Conflict` view.
- [ ] **AC12** Open `ConflictResolver` hook powers `Resolve with ADE (Local CLI)` using no-shell fixed `argv`, tool-disabled preset flags, empty temp cwd, timeout, and output cap; a hostile `theirs` block attempting shell/file access executes zero tools, and publishing always requires explicit `Accept Merge & Publish`.
- [ ] **AC13** `@convex-dev/presence` (30 s, server-derived `userId`, no 60 Hz cursors) and conditional batched Convex OT (5 `guarded*` wrappers or Plan-B fork, 400 ms/1,000 ms) attach only when ≥2 editors overlap.
- [ ] **AC14** Server-owned `otSession` prevents solo↔OT races (`saveBody` returns `OT_ACTIVE` so Editor #1 replays unsaved steps; scheduled server materialization flushes to `bodies.contentJson`/`docRevisions`/`docLinks` even if all clients crash), and draft `Publish` uses 3-way merge + transactional `transform`.
- [ ] **AC15** `/agent/v1/docs.*` (`docs.list`, `docs.get`, `docs.create`, `docs.update`, `docs.publish`) enforces delegator + key `teamIds` + `docGrants`, denies direct `ws:` writes, requires `publish` scope for live creates, and uses 3-way `transform` over active OT.
- [ ] **AC16** Desktop `.md` mirror (`replica-v4.sql` `mirror_manifest`, team-id-safe layout, Rust canonicalized path jail ↔ `classifyMirrorScan`) routes stale file edits to a private changeset without silent overwrites, and Layer 7.6 absorbs surviving decisions into feature docs and deletes this spec.

---

## 1. Database schema and relationship changes

### 1.1 Entity-Relationship Diagram (Convex)

```mermaid
erDiagram
  WORKSPACES ||--|| DOC_COUNTERS : "allocates DOC-N"
  WORKSPACES ||--o{ DOC_FOLDERS : "ws: / team: / user:"
  WORKSPACES ||--o{ DOCS : "ws: / team: / user:"
  DOC_FOLDERS |o--o{ DOC_FOLDERS : "parentFolderId"
  DOC_FOLDERS |o--o{ DOCS : "folderId (docs are leaves)"
  TEAMS ||--o{ ISSUES : "teamId"
  DOCS |o--o{ ISSUES : "specDocId (by_ws_spec_doc)"
  DOCS ||--o| BODIES : "rootKind='doc', rootId"
  DOCS ||--o{ COMMENTS : "rootKind='doc', rootId"
  DOCS ||--o{ DOC_REVISIONS : "docId (metadata)"
  DOC_REVISIONS ||--|| DOC_REVISION_BODIES : "revisionId (payload)"
  DOCS ||--o{ DOC_LINKS : "fromDocId (wiki/ghost links)"
  DOCS ||--o{ DOC_GRANTS : "docId (max 20/doc)"
  TEAMS ||--o{ DOC_GRANTS : "granteeTeamId (scopeKey=team:grantee)"
  CHANGESETS ||--o{ CHANGESET_OPS : "targetKind='issue'|'doc'"
```

### 1.2 New Convex tables (`packages/convex-api/convex/schema.ts`)

1. **`docCounters`** (`policy: serverOnly`, mirrors `issueCounters`):
   - Fields: `workspaceId: v.string()`, `next: v.number()`
   - Index: `by_ws: ["workspaceId"]`
   - Allocates immutable workspace-wide `DOC-N` numbers. `"DOC"` is reserved out of `workspaces.issuePrefix` in `validateUppercaseKey` (`model/validation.ts`) so `[[DOC-N]]` never collides with an issue key. Note: personal drafts consume a number on creation (accepted trade-off for immutable keys across `user:` → `team:`/`ws:` publish).

2. **`docFolders`** (`policy: rule`, synced root kind `docFolder`):
   - Fields:
     - `...rootFields`
     - `parentFolderId: v.optional(v.string())` (same `workspaceId` and `scopeKey`; cycle check on move, max depth 8)
     - `name: v.string()` (1–80 chars, **NFC-normalized**; rejects `.`, `..`, leading/trailing dots or spaces, `/`, `\`, control chars, and Windows reserved names `CON`/`PRN`/`AUX`/`NUL`/`COM1`–`9`/`LPT1`–`9`)
     - `nameLower: v.string()` (`name.normalize("NFC").toLowerCase()`)
     - `sortKey: v.string()`
   - Indexes:
     - `by_logical_id: ["id"]`
     - `by_ws_scope: ["workspaceId", "scopeKey"]`
     - `by_ws_scope_parent_name: ["workspaceId", "scopeKey", "parentFolderId", "nameLower"]` — queried with `q.eq("parentFolderId", parentFolderId)` (`undefined` for root folders, which Convex indexes); sibling uniqueness among non-archived folders is enforced by Convex OCC rechecking the index range on concurrent inserts.

3. **`docs`** (`policy: asyncRule` with `docGrants` check, synced root kind `doc`):
   - Fields:
     - `...rootFields` (`scopeKey` is `ws`, `team:<id>`, or `user:<memberId>`)
     - `number: v.number()` (immutable from `docCounters`)
     - `folderId: v.optional(v.string())` (nullable = scope root; validated to match `doc.scopeKey`)
     - `title: v.string()` (1–200 chars)
     - `slug: v.string()` (kebab-case derived from title, max 80 chars, sanitized ASCII `[a-z0-9-]`)
     - `icon: v.optional(v.string())` (closed lucide token name or single emoji grapheme, max 16 chars)
     - `status: v.union(v.literal("draft"), v.literal("in_review"), v.literal("published"), v.literal("deprecated"))`
     - `ownerMemberId: v.string()`
     - `tags: v.array(v.string())` (max 12 normalized tags, 1–32 chars each)
     - `publishedAt: v.optional(v.number())`
     - `otEpoch: v.number()` (starts at `0`; bumped on `Publish` or OT reset; OT component document key is `${doc.id}:${doc.otEpoch}`)
     - `otSession: v.optional(v.object({ epoch: v.number(), baseBodyRev: v.number(), activeUntil: v.number(), materializeJobId: v.optional(v.id("_scheduled_functions")) }))` — server-owned handover state; `materializeJobId` is stripped in `toLogicalRow` (same pattern as `issueLeases.expireJobId`).
   - **Explicitly omitted:** `headBodyRev` (body staleness already travels via `pointer` ops and `child_heads`; omitting it prevents write amplification and OCC conflicts between title edits and body saves).
   - Indexes:
     - `by_logical_id: ["id"]`
     - `by_ws_number: ["workspaceId", "number"]`
     - `by_ws_scope: ["workspaceId", "scopeKey"]`
     - `by_ws_scope_folder: ["workspaceId", "scopeKey", "folderId"]`

4. **`docRevisions` + `docRevisionBodies`** (`policy: child` of `docs`, never synced on the warm feed; loaded on demand):
   - Split so listing 50 revisions reads ~10 KB of metadata instead of up to 25 MiB of bodies (Convex queries read whole documents):
   - `docRevisions`: `id`, `workspaceId`, `rootKind: v.literal("doc")`, `rootId: v.string()`, `epoch: v.number()`, `rev: v.number()` (monotonic per epoch: `1, 2, …`), `bodyRev: v.number()`, `contentHash: v.string()`, `author: actorValidator`, `changesetId: v.optional(v.string())`, `source: v.union(v.literal("save"), v.literal("publish"), v.literal("ot_snapshot"), v.literal("agent"), v.literal("mirror"))`, `createdAt: v.number()`.
     - Indexes: `by_logical_id: ["id"]`, `by_root_epoch_rev: ["rootId", "epoch", "rev"]`, `by_root_body_rev: ["rootId", "bodyRev"]`.
   - `docRevisionBodies`: `id`, `workspaceId`, `rootKind: v.literal("doc")`, `rootId: v.string()`, `revisionId: v.string()`, `contentJson: v.string()` (`≤ MAX_BODY_BYTES = 524_288`).
     - Indexes: `by_logical_id: ["id"]`, `by_revision: ["revisionId"]`, `by_root: ["rootId"]`.
   - Retention: keep latest 50 revisions per doc; `ot_snapshot` creates a revision only when `contentHash` changed and either ≥5 min elapsed since the previous `ot_snapshot` or the author changed.

5. **`docLinks`** (`policy: child` of `docs`, loaded on demand / paginated backlinks):
   - Fields: `id`, `workspaceId`, `rootKind: v.literal("doc")`, `rootId: v.string()`, `targetKind: v.union(v.literal("issue"), v.literal("doc"), v.literal("ghost"))`, `targetId: v.optional(v.string())`, `targetKey: v.string()`, `label: v.optional(v.string())`.
   - Indexes: `by_root: ["rootId"]`, `by_ws_target: ["workspaceId", "targetId"]`.
   - Backlinks query paginates (max 50 per page) and runs through RLS `ctx.db` so unreadable source docs are hidden.

6. **`docGrants`** (`policy: rule`, synced root kind `docGrant`):
   - Fields:
     - `...rootFields` — **`scopeKey` is `"team:<granteeTeamId>"`** so the minimal shell rides the grantee team's warm sync feed and `bootstrapScope`.
     - `docId: v.string()`
     - `sourceTeamId: v.string()` (displayed as `Design (shared)` using `teams` in `ws:`)
     - `sourceScopeKey: v.string()` (`"team:<sourceTeamId>"`; grants allowed on `team:` docs only)
     - `granteeTeamId: v.string()` (must differ from `sourceTeamId`)
     - `role: v.union(v.literal("view"), v.literal("edit"))`
     - `grantedByMemberId: v.string()`
     - Minimal display snapshot (updated only on doc metadata change, never on body save): `docNumber: v.number()`, `docTitle: v.string()`, `docSlug: v.string()`, `docStatus: v.string()`, `docIcon: v.optional(v.string())`.
   - Indexes:
     - `by_logical_id: ["id"]`
     - `by_ws_scope: ["workspaceId", "scopeKey"]`
     - `by_ws_doc_grantee: ["workspaceId", "docId", "granteeTeamId"]` (**at most one row per `(workspaceId, docId, granteeTeamId)`**; re-granting revives and patches the existing row so `.first()` never returns a stale archived row!)
     - `by_ws_doc: ["workspaceId", "docId"]` (**hard cap: 20 active grants per doc**).

### 1.3 Changes to existing Convex tables

| Table          | Change                                                                                                                                                                                                                              | Invariant / Detail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `issues`       | Add `specDocId: v.optional(v.string())` + index `by_ws_spec_doc: ["workspaceId", "specDocId"]`                                                                                                                                      | Setting `specDocId` requires the doc to be readable by `issue.teamId` (`ws:`, `team:<issue.teamId>`, or active `docGrant` to `issue.teamId`). Closing/canceling/archiving an issue never touches the doc. `moveIssue` clears `specDocId` whenever the target team cannot read the doc (including Team C granted to `from` but not `to`). Revoking a `docGrant` or archiving/moving a doc queries `by_ws_spec_doc` to clear newly unreadable `specDocId` links. Narrows `moveIssue.ts:77` and `docs/features/issues.md:71`. |
| `bodies`       | Widen `rootKind: v.union(v.literal("issue"), v.literal("doc"))`                                                                                                                                                                     | Single canonical ProseMirror JSON text store (`MAX_BODY_BYTES = 524_288`, `rev`, `headRev`).                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `comments`     | Widen `rootKind: v.union(v.literal("issue"), v.literal("doc"))`                                                                                                                                                                     | Threaded comments on docs; `view` grantees cannot comment (child write rule).                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `changesetOps` | Widen `targetKind: v.union(v.literal("issue"), v.literal("doc"))`                                                                                                                                                                   | Doc body patches store `contentJson: string` (JSON text, `≤ MAX_BODY_BYTES`) inside `patch`—never nested ProseMirror objects (respecting Convex's 16-level nesting limit). Update `model/changesets.ts:145` shape validator.                                                                                                                                                                                                                                                                                               |
| `rootKinds.ts` | Add `docFolder`, `doc`, `docGrant`; strip `docs.otSession.materializeJobId` in `toLogicalRow`. `BOOTSTRAP_TABLES`: `ws` adds `docFolders`, `docs`; `team` adds `docFolders`, `docs`, `docGrants`; `user` adds `docFolders`, `docs`. | Shared docs stay online-only; only `docGrants` shells sync on grantee feeds.                                                                                                                                                                                                                                                                                                                                                                                                                                               |

### 1.4 Shared SQLite replica migrations (`packages/domain/src/sync/`)

All migrations are append-only (never edit `replica-v1.sql`) and ship paired typed Rust commands + regenerated Tauri bindings for Desktop (the webview never sends raw SQL):

1. **`replica-v2.sql` (Layer 7.2 — `doc_search` FTS5):**

   ```sql
   CREATE VIRTUAL TABLE doc_search USING fts5(
     id UNINDEXED,
     scope_key UNINDEXED,
     title,
     body,
     tokenize = 'unicode61 remove_diacritics 2'
   );
   CREATE TABLE doc_search_ids (id TEXT PRIMARY KEY);
   ```

   - `withBodyDrop` in `apply.ts` widens from `table === "issues"` to `table === "issues" || table === "docs"`.
   - `purgeScope` clears `doc_search` and `doc_search_ids` for the departed scope.

2. **`replica-v3.sql` (Layer 7.3 — `offline_doc_drafts`):**

   ```sql
   CREATE TABLE offline_doc_drafts (
     doc_id TEXT PRIMARY KEY,
     scope_key TEXT NOT NULL,
     base_body_rev INTEGER NOT NULL,
     base_content_json TEXT NOT NULL CHECK (json_valid(base_content_json)),
     draft_content_json TEXT NOT NULL CHECK (json_valid(draft_content_json)),
     updated_at INTEGER NOT NULL
   );
   ```

   - `base_body_rev` stores `bodies.rev` (integer body revision, never `headRev` scope seq).
   - On `purgeScope` (leaving/removed from a team), if an unsynced `offline_doc_drafts` row exists for that scope, export its Markdown to a local recovery copy (or prompt download on Web) before purging the table row so unsynced user work is never silently destroyed.

3. **`replica-v4.sql` (Layer 7.6 — Desktop `mirror_manifest`):**

   ```sql
   CREATE TABLE mirror_manifest (
     doc_id TEXT PRIMARY KEY,
     scope_key TEXT NOT NULL,
     rel_path TEXT NOT NULL UNIQUE,
     synced_body_rev INTEGER NOT NULL,
     synced_content_hash TEXT NOT NULL,
     last_file_hash TEXT NOT NULL,
     last_synced_at INTEGER NOT NULL
   );
   ```

   - On `purgeScope`, delete mirrored `.md` files for that scope (after canonical containment check) and clear `mirror_manifest` rows.

---

## 2. Authorization (`policy.ts`), `docGrants` online-only model, and privacy boundaries

### 2.1 `policy.ts` changes

1. **Add `asyncRule` mode to `TablePolicy` (`lib/policy.ts:69-82`):**
   - Existing `mode: "rule"` callbacks are synchronous without `rawDb`. Add:
     ```ts
     | {
         mode: "asyncRule";
         read(a: Access, row: Doc<T>, rawDb: DatabaseReader): Promise<boolean>;
         insert(a: Access, row: WithoutSystemFields<Doc<T>>, rawDb: DatabaseReader): Promise<true>;
         modify(a: Access, row: Doc<T>, rawDb: DatabaseReader): Promise<true>;
       }
     ```
   - Widen `mode: "child"` from `{ mode: "child"; rootTable: "issues" }` to `{ mode: "child"; rootTables: readonly ("issues" | "docs")[] }`, dispatching `loadChildRoot` on `row.rootKind` and consulting `hasDocGrant` when `row.rootKind === "doc"`.
2. **`hasDocGrant(rawDb, a, doc, requiredRole)`:**
   - Fast path: `canRead(a, doc.scopeKey)` / `canWrite(a, doc.scopeKey)` returns `true` with **zero DB reads**.
   - Slow path (only for `team:` docs): iterate `a.teamIds` (which `computeAgentAccess` already intersects with `agentKey.teamIds`), query `docGrants` via `by_ws_doc_grantee`, check `row !== null && row.archivedAt === undefined && (requiredRole === "view" || row.role === "edit")`.
3. **Table rules:**
   - **`docs` (`asyncRule`):**
     - `read`: `user:` scope → `canRead(a, row.scopeKey) && (a.actor.kind !== "agent" || agentMayRead(a, row))` (mirrors `changesets`); `ws:` / `team:` → `canRead(a, row.scopeKey) || hasDocGrant(rawDb, a, row, "view")`.
     - `insert`: `ws:` / `team:` → `a.actor.kind === "member" ? canWrite(a, row.scopeKey) : (row.scopeKey !== "ws" && canWrite(a, row.scopeKey))`; `user:` → `allowDraftWrite(a, row)`.
     - `modify`: same as `insert` OR `(row.scopeKey.startsWith("team:") && hasDocGrant(rawDb, a, row, "edit"))`. **Model-level field guard:** an `edit` grantee (caller without `canWrite(a, doc.scopeKey)`) is permitted to modify **body, comments, and OT steps only**—any attempt to patch `scopeKey`, `folderId`, `archivedAt`, `ownerMemberId`, `title`, `status`, or `docGrants` throws `FORBIDDEN`.
   - **`docFolders` (`rule`):**
     - `read`: `canRead(a, row.scopeKey)` (never via `docGrants`).
     - `insert` / `modify`: `ws:` → `a.actor.kind === "member" && a.isAdmin`; `team:` → `canWrite(a, row.scopeKey)`; `user:` → `allowDraftWrite(a, row)`.
   - **`docGrants` (`rule`):**
     - `read`: `(canRead(a, row.scopeKey) || canRead(a, row.sourceScopeKey)) && row.archivedAt === undefined` (archived/revoked grants are unreadable).
     - `insert` / `modify`: `a.actor.kind === "member" && canWrite(a, row.sourceScopeKey)` (agents never create or revoke grants).
   - **`bodies`, `comments`, `docRevisions`, `docRevisionBodies`, `docLinks` (`child`):** inherit root access (`canRead`/`canWrite` + `hasDocGrant` for `rootKind: "doc"`).
   - **`docCounters` (`serverOnly`).**
   - Every new public and internal function is registered in `FUNCTION_CLASSES` (`lib/functionClasses.ts`, verified by `functionClasses.test.ts` and `guardCoverage.test.ts`).

### 2.2 `docGrants` online-only lifecycle (zero replica protocol changes)

- **Grant (`docs:grantToTeam`):** upserts the single `docGrants` row for `(workspaceId, docId, granteeTeamId)` with `scopeKey = "team:<granteeTeamId>"`, enforcing max 20 active grants per doc. The `docGrants` row syncs via `team:<granteeTeamId>`'s normal warm feed and `bootstrapScope`, painting `Design (shared) → DOC-42` immediately with zero source folders or sibling counts.
- **Opening a granted doc:** because `team:design` is not warm for a `team:dev` member, the client does **not** store the doc or body in SQLite; it opens the doc through live guarded queries (`docs:getDoc`, `bodies:getBody`, `comments:listComments`), matching how web admins already read non-warm teams (`model/sync.ts:4-8`). `fetchRoot` `asOfSeq` is not used for grant reads.
- **Revoke (`docs:revokeGrant`) or doc move/archive:** inside one mutation, the server sets `archivedAt: now` and scrubs `docTitle: ""`, `docSlug: ""`, `docIcon: undefined`, `docStatus: "revoked"`, emits an `archive` op on `team:<granteeTeamId>`, and clears any `issues.specDocId` in `granteeTeamId` referencing `docId` via `by_ws_spec_doc`. Active live queries on grantee clients immediately return `null` / `FORBIDDEN` and drop the doc view.

### 2.3 Personal draft `Publish` privacy invariant (Failure #6)

When publishing a `user:<memberId>` doc to `team:<id>` or `ws`:

1. In the single `Publish` mutation: hard-delete every draft-era `docRevisions`, `docRevisionBodies`, and `comments` row for `doc.id`, and clear any OT component state for the prior `${doc.id}:${doc.otEpoch}`.
2. Bump `doc.otEpoch += 1`, move `doc.scopeKey` to the target scope (`exit` on `user:` + `enter` on target scope), set `bodies.rev = 1` with the final ProseMirror JSON, and insert one clean `docRevisions` + `docRevisionBodies` pair (`epoch: doc.otEpoch, rev: 1, source: "publish"`).
3. Any `changesets`/`changesetOps` remain in `user:<memberId>` (marked `published`), unreadable by teammates or admins.

---

## 3. Convex-native collaboration architecture (Zero Yjs)

### 3.1 Single canonical format + server-managed solo ↔ OT handover

- **Canonical truth:** `bodies.contentJson` (ProseMirror JSON) + integer `rev`.
- **Presence (`@convex-dev/presence`, Apache-2.0):**
  - Wrapped behind custom `guardedMutation` (`heartbeat`, `leave`) and `guardedQuery` (`list`) in `convex/docsPresence.ts` (never stock `usePresence`, because `guarded*` requires `workspaceId`, `userId` MUST come from `ctx.access.member.id` rather than client args, and unauthenticated `sendBeacon` `disconnect` is omitted in favor of scheduled timeout + explicit guarded `leave` on unmount).
  - **Heartbeat: 30 s** (illustrative estimate: ~2.6M calls/mo at 1,000 users with 1 h/day open-doc time; validated in Spike 7.0). `updateRoomUser({ activeBlockIndex })` updates only on block change, never cursor coordinates.
- **Tier 1 — Solo editor (Confluence mode, default):**
  - When `doc.otSession` is unset and presence reports ≤1 writer, edits save via `bodies:saveBody` (`baseRev` optimistic lock, ~1.5 s debounce + dirty guard).
- **Tier 2 — Conditional Convex OT (≥2 writers present):**
  - **Server-owned handover (`docsCollab.ts`, 5 `guarded*` functions calling `components.prosemirrorSync.lib.*`):**
    1. **Enter (`docsCollab:enterOt`):** inside one mutation, verifies `canWrite || hasDocGrant("edit")`. If `doc.otSession` is absent, bumps `otEpoch`, seeds component snapshot version 0 from `bodies.contentJson` at key `${doc.id}:${otEpoch}`, sets `doc.otSession = { epoch: otEpoch, baseBodyRev: bodies.rev, activeUntil: now + 60_000 }`, and returns `{ otEpoch, baseBodyRev }`.
    2. **Preventing Race 1 (Editor #1 unsaved solo typing):** while `doc.otSession` is active, `bodies:saveBody` returns `CONFLICT` (`reason: "OT_ACTIVE"`, `{ otEpoch, baseBodyRev }`). Editor #1's client catches `OT_ACTIVE` (or observes `presence >= 2`), diffs its unsaved local doc against `baseBodyRev`, submits those steps into OT (or routes through the 3-way merge if diverged), and attaches cleanly—zero lost keystrokes.
    3. **Client step batching (custom Tiptap hook, NOT stock `useTiptapSync`):** wraps `submitSteps` with **400 ms trailing debounce + 1,000 ms `maxWait` throttle** (plus flush on blur/unmount), passing `workspaceId` and `otEpoch`.
    4. **Preventing Race 2 (all clients close/crash before `onSnapshot`):** every guarded `submitSteps` extends `doc.otSession.activeUntil` and reschedules a server `internalMutation` (`docsCollab:materializeOt`, 5 s after the last step, mirroring `issueLeases.expire`). `materializeOt` reads authoritative OT state on the server using `@rumik/markdown/schema`, writes `bodies.contentJson` (`rev++`), appends a pointer op, refreshes `docLinks`, conditionally appends `docRevisions`/`docRevisionBodies`, and clears `doc.otSession` once no editors remain past the grace window—never depending on a client staying alive.
- **Transactional 3-way `transform` for Draft `Publish` and `/agent/v1` writes:**
  - Callers supply `baseBodyRev` matching either current `bodies.rev` or an existing `docRevisions` row (looked up via `by_root_body_rev`).
  - If `doc.otSession` is active, the server reads `currentOtDoc` from the OT component, runs the pure block-level 3-way merge `(baseDoc, incomingDoc, currentOtDoc)`, converts `(currentOtDoc -> mergedDoc)` into ProseMirror steps, and applies via `prosemirrorSync.transform` inside one mutation. If the 3-way merge has a conflict, the mutation returns `CONFLICT` (routing the caller to a draft/conflict view) instead of silently reverting human edits.

### 3.2 Plan B (triggered by Spike 7.0)

If Spike 7.0 fails any cost, bundle, or reliability gate (§8), Layer 7.4 replaces the component backend with a ~900-line OT protocol in Rumik tables (`docOtSnapshots`, `docOtDeltas` with `policy: child` and single-subscription delta push), keeping the exact same `otSession` handover, client batching adapter, and `bodies.contentJson` materialization contract.

---

## 4. Offline SQLite drafts, deterministic LCS 3-way merge, and sandboxed ADE

Applies to **warm scopes only** (`ws:`, joined `team:`, `user:`) across both Web (SQLite WASM OPFS) and Desktop (Tauri SQLite):

1. **Offline capture:**
   - Body edits made while offline persist to `offline_doc_drafts(doc_id, scope_key, base_body_rev, base_content_json, draft_content_json, updated_at)`.
   - Offline title/property edits ride the existing `outbox` (checked against `docs.rev` on reconnect), decoupled from body merges.
2. **Deterministic block-level LCS 3-way merge (`@rumik/domain/docs/merge.ts`):**
   - On reconnect, fetch `bodies.rev` (`headBodyRev`) and `bodies.contentJson` (`theirs`).
   - If `headBodyRev === base_body_rev` and no `otSession` is active: fast-path `bodies:saveBody`.
   - Otherwise, run LCS alignment over canonicalized top-level ProseMirror blocks `(base, mine)` and `(base, theirs)` with **strict deterministic rules (golden-file tested)**:
     - Only one side changed a block → **clean auto-merge**.
     - Both sides modified the same block differently → **conflict**.
     - **Delete vs. modify** (including moving a section on one side while editing it on the other) → **conflict**.
     - **Insert vs. insert** at the same anchor (different content) → **conflict**.
     - **Ambiguous LCS alignment over repeated identical blocks** (e.g. empty paragraphs, `---`, `"TBD"`) → **conflict** (never guess).
   - Once resolved (0 conflicts, or user resolves in `Offline Conflict` view), submit via `bodies:saveBody` (or 3-way `transform` if `doc.otSession` is active).
3. **Sandboxed `ConflictResolver` & ADE ("Use your own subscription"):**
   - Core `@rumik/domain/docs` defines `ConflictResolver` (`ConflictBlockInput` → `ConflictResolutionProposal` validated via `markdownToProsemirror()`).
   - **Desktop Tauri security contract (enforces `docs/architecture.md` untrusted-data rule):**
     - Spawn via OS process API with **no shell** and a **fixed `argv`**; never interpolate `docTitle`, `slug`, or body content into arguments.
     - Pass `base`/`mine`/`theirs` Markdown strictly via stdin or a temp file (`{promptFile}` is the sole allowed placeholder).
     - Preset flags **must disable all CLI tools/filesystem/shell capabilities** (verified per CLI in Layer 7.3).
     - Execute inside a fresh **empty temporary working directory** outside any repository, with a hard timeout (30 s) and stdout byte cap (128 KiB).
     - Restrict Tauri command capabilities to the user-configured binary only.
     - Always display the 2-line intent summary + proposed block and require explicit user click on **`Accept Merge & Publish`**.
   - **Web:** degrades cleanly to manual resolution (`Keep Mine`, `Keep Theirs`, inline edit) with zero server-hosted AI.

---

## 5. `@rumik/markdown` extensions & Desktop `.md` mirror

1. **`packages/markdown` updates (Layer 7.1):**
   - Export `@rumik/markdown/schema` (pure `prosemirror-model` / Tiptap schema without `remark`/`unified`) for Convex V8 `transform` / `materializeOt` (validated in Spike 7.0).
   - Extend `remark-wiki-link.ts` to recognize `DOC-N` keys (guaranteed non-colliding via `"DOC"` reservation) and `[[Ghost Title]]` ghost links (`kind: "ghost"`). Note: reopens `docs/features/docs-bank.md`'s key-only wiki-link decision and widens its plain-text `[[text]]` round-trip gotcha (documented in `docs-bank.md`).
   - Add `frontmatter.ts` typed YAML parser/serializer for `id`, `key`, `title`, `icon`, `status`, `owner`, `tags` (preserving unknown keys deterministically; `UnsupportedMarkdownError` stays strict).
2. **Desktop `.md` mirror (Layer 7.6 — Umbrella 7b):**
   - Uses `replica-v4.sql` `mirror_manifest` + `classifyMirrorScan`.
   - Directory layout inside user-chosen mirror root (warm scopes only; no `shared/` mirror for online-only `docGrants`):
     - `workspace/<folders>/<DOC-N-slug>.md` (`ws:`)
     - `teams/<teamId>/<folders>/<DOC-N-slug>.md` (`team:` — keyed by immutable `teamId` with a human-readable `.team-name` hint or managed rename step so renaming a team key never breaks paths)
     - `drafts/<folders>/<DOC-N-slug>.md` (`user:`)
   - **Canonical path jail:** Rust canonicalizes every target path and asserts it stays inside the canonicalized mirror root before any filesystem read, write, or delete.
   - **Umbrella AC11 alignment:** stale file edits detected by `classifyMirrorScan` create a private changeset (`source: "file"`) rather than silently overwriting newer server edits. `rumik docs checkout` waits for Layer 8b CLI.

---

## 6. UI architecture & component breakdown (v7 Page 1)

Shared components live in `packages/web-ui/src/components/rumik/docs/`; thin adapters bind them to `@rumik/sync-react` in Web and Desktop:

| Component              | Package           | Responsibility                                                                                                                                                                                                                                                                                                                           |
| ---------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GlobalSidebar` update | `packages/web-ui` | Add top-level `Workspace Docs` (`ws:`) under `Agents`; keep one flat `Docs` link under each team.                                                                                                                                                                                                                                        |
| `DocsExplorerSidebar`  | `packages/web-ui` | Single contextual 256 px sidebar (1 scroll, collapsible `⌘\`) with `← Workspace`, discrete `Inbox` & `Agents` activity badges, `⌘K`, filter, `a/b` (`compactFolders`), `+ Folder`, `+ Doc`, scope pills, and 4 explicit folder trees (`WORKSPACE ws:`, `<TEAM> team:`, `SHARED WITH <TEAM> docGrants` minimal shell, `MY DRAFTS user:`). |
| `DocsHeaderBar`        | `packages/web-ui` | Breadcrumb, view tabs (`Editor`, `Table`, `Offline Conflict (N)`), mode pill (`Confluence · rev N` ↔ `HOT · Convex OT (1s batch)` + Presence avatars), `Share`, `Publish`, `Inspector` toggle.                                                                                                                                           |
| `DocPropertiesStrip`   | `packages/web-ui` | Single editable metadata strip below title (`Status`, `Owner`, `Linked ticket`, `Scope`, `Tags`, `.md mirrored`).                                                                                                                                                                                                                        |
| `DocInspectorDrawer`   | `packages/web-ui` | Right panel holding only `Outline`, technical metadata (`Revision`, `Sync`, `Presence`, `.md mirror`), and `Linked Issues` (no duplicate editable properties).                                                                                                                                                                           |
| `DocEditorCanvas`      | `packages/web-ui` | Full-page Tiptap editor over `@rumik/markdown`, slash menu, `[[DOC-N]]`/`[[RMK-N]]`/ghost links (writer-only conversion), dirty guard.                                                                                                                                                                                                   |
| `KnowledgeBankTable`   | `packages/web-ui` | Filterable table over Properties backed by SQLite + `doc_search` FTS5 (warm scopes + online-only `docGrants` shell rows).                                                                                                                                                                                                                |
| `DocSharePopover`      | `packages/web-ui` | `docGrants` UI for `team:` docs (list active grants, grant `view`/`edit`, revoke).                                                                                                                                                                                                                                                       |
| `OfflineConflictView`  | `packages/web-ui` | Block status chips, 3-column Git diff (`Base`, `Your offline draft`, `Team head`), `Keep Mine`/`Keep Theirs`, sandboxed `Resolve with ADE (Local CLI)` panel + `Accept Merge & Publish`.                                                                                                                                                 |
| `IssueSpecDocPicker`   | `packages/web-ui` | `Spec` (`specDocId`) picker/link in Web & Desktop issue screens/peeks (restricted to docs readable by the issue's team).                                                                                                                                                                                                                 |

---

## 7. `/agent/v1` docs routes (Layer 7.5)

Added to `AGENT_ROUTES` (`lib/agentRoutes.ts`) and `FUNCTION_CLASSES` (`lib/functionClasses.ts`, zero governance access):

| Route          | Kind  | Required Key Scope                        | Behavior                                                                                                                                                                                                                           |
| -------------- | ----- | ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs.list`    | read  | `read`                                    | Lists docs readable by the agent (`ws:`, `a.teamIds`, `docGrants` matching `a.teamIds`, plus `user:` via `agentMayRead`); cursor paginated (max 100).                                                                              |
| `docs.get`     | read  | `read`                                    | Returns doc metadata, `bodyRev`, ProseMirror JSON body, and readable `docLinks`.                                                                                                                                                   |
| `docs.create`  | write | `drafts:write` (draft) / `publish` (live) | Without `publish` scope (or targeting `ws:`): creates a `user:<delegator>` draft or changeset and returns `{ draft: true }`. Live `team:` creation requires `publish` scope; direct `ws:` writes are refused (`guard.ts:181-185`). |
| `docs.update`  | write | `publish`                                 | Updates `team:` / `edit`-granted doc metadata or body with `baseBodyRev`; direct `ws:` writes are refused (propose via draft). Over an active `otSession`, applies 3-way merge + `transform` (or returns `CONFLICT`).              |
| `docs.publish` | write | `publish`                                 | Publishes an agent-created `user:` doc/changeset to a writable `team:` (never `ws:` directly), hard-deleting draft revisions/comments and writing `rev: 1`.                                                                        |

---

## 8. Layer 7.0 validation spike protocol & Go/Plan-B gates

Dev-only route `/dev/docs-ot-spike` (excluded from production builds) measured via Convex Log Streams before Layer 7.4 starts:

1. **Bundle & V8 import check:** confirm `@rumik/markdown/schema` builds into `packages/convex-api` with zero DOM polyfills and executes `prosemirrorSync.transform` / `materializeOt` inside Convex V8.
2. **Guarded hooks & Presence:** verify custom client hooks passing `workspaceId`, server-derived Presence `userId`, and explicit leave without `sendBeacon`.
3. **Cost & I/O benchmark (Playwright typists, 60 WPM × 5 min, 20 KB doc):** measure calls/min and `database_io_read_bytes` (isolating auth-check I/O) for 1 solo editor (`baseRev`), 3 editors, and 10 editors—comparing unbatched vs. **400 ms/1,000 ms** batching.
4. **Handover, 3-way `transform`, and 10-writer OCC:** test solo→OT join with unsaved typing, all-clients-crash scheduled materialization, 3-way `transform` + `@rumik/markdown` round-trip, and 10-writer OCC retry/failure rates.
5. **Go vs. Plan-B gate (recorded in this spec before 7.4):**
   - **Go with `@convex-dev/prosemirror-sync`:** 3-editor batched calls/min ≤ 220, auth-check read I/O ≤ 12 KB/call, V8 schema + 3-way `transform` + handover tests pass, OCC failure rate < 1%.
   - **Trigger Plan B (~900-line OT fork in Rumik tables):** if any gate fails or component isolation blocks backup/export or cost targets.

### 8.1 Result of the Layer 7.0 build (what was measured, what was not)

**Go vs. Plan B is not decided yet.** Four checks passed in tests, one gate fails on the model, and two gates cannot be measured without a live deployment. A modelled failure does not trigger Plan B by itself: the model counts client calls only, and the gate does not say whether a reactive rerun is a call. Layer 7.4 does not start until the live run below fills the open rows.

**Layer 7.4 outcome: Go with the wrappers (Plan B not built).** The live gates (auth-check I/O, 10-writer OCC) still could not be run from the build environment, so the decision is made on the model and recorded as a blocker on the PR and the tracker issue. Plan B does not change the dominant cost (client submit and read calls), and the production code keeps the component's tested OT. It is reopened by the signal in the feature doc's decision "Wrappers over the prosemirror-sync component". Layer 7.4 reads other editors' steps at most every 2 s (the model gives 362 calls a minute at 3 editors, over the 220 gate, so that gate stays failed on the model and open live) and counts only client-initiated calls toward the 220 a minute gate (subscription reruns are server-side and reported separately); the production merge is `docDiffTransform` (a minimal block replacement), not the spike's whole-document replace.

| Gate (§8 step 5)                           | Result                                                                 | How it was measured                                                                                                                                                                                                                                                                |
| ------------------------------------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@rumik/markdown/schema` runs in Convex V8 | Pass in the test environment; a real `convex dev` push is not verified | `docsOtSpike.test.ts` runs the schema, `transform` and `materializeOt` in the `edge-runtime` environment (no DOM). `docsOtSpikeBundle.test.ts` bundles `docsCollab.ts` and `docsOtSpike.ts` with esbuild: about 1.4 MiB, 150 inputs, no remark, unified, mdast, micromark or jsdom |
| Solo to OT handover, all-clients-crash     | Pass                                                                   | Convex-test with fake timers: `OT_ACTIVE` while a session is live, replay, scheduled materialization 5 s after the last step, solo works again                                                                                                                                     |
| 3-way `transform` + Markdown round trip    | Pass for the spike merge, with a limit (below)                         | A per-index block merge applied through `prosemirrorSync.transform`; disjoint edits merge, same-block edits answer `MERGE_CONFLICT`. The production LCS merge is Layer 7.3                                                                                                         |
| Guarded hooks and Presence                 | Pass                                                                   | 13 new `content` entries in `FUNCTION_CLASSES`, `guardCoverage.test.ts` green; the presence `userId` is `ctx.access.member.id`; `leave` is explicit; the heartbeat is 30 s; there is no `sendBeacon`                                                                               |
| 3-editor batched calls/min <= 220          | **Fails on the model** (499; 331 with a 5 s pull throttle)             | `load-model.test.ts`: real controller, fake component server, fake timers, 60 WPM x 5 min on a 20 KB document. Client-initiated calls only; Convex Log Streams were not available                                                                                                  |
| Auth-check read I/O <= 12 KB/call          | **Open**                                                               | `database_io_read_bytes` exists only in Convex Log Streams on a deployment                                                                                                                                                                                                         |
| 10-writer OCC failure rate < 1%            | **Open**                                                               | convex-test serializes mutations, so it shows the `needs-rebase` path (1 synced, 9 rebase) but not an OCC retry rate                                                                                                                                                               |

Modelled calls per minute, all editors together (heartbeats included, subscription reruns in the last column):

| Editors | Unbatched | Batched 400/1,000 ms | Batched + `getSteps` at most every 2 s | Batched + every 5 s | Batched, with reruns |
| ------- | --------- | -------------------- | -------------------------------------- | ------------------- | -------------------- |
| 1       | 302       | 57                   | 57                                     | 57                  | 111                  |
| 3       | 2,407     | 499                  | 362                                    | 331                 | 991                  |
| 10      | 10,829    | 5,478                | 1,653                                  | 1,581               | 10,322               |

What the numbers say:

- Batching alone cuts `submitSteps` by 5 to 11 times, but each peer then re-reads the new steps on every version bump of the others, so `getSteps` dominates at 3 and 10 editors (1,641 and 21,653 reads in 5 minutes). Throttling those reads (the new `remotePullMs` option) cuts them by 40 to 87%. The 220 calls/min gate is not reachable by client-side batching of writes alone at 3 typists; it needs the read throttle and probably a looser definition of "call".
- The gate does not say whether a reactive query rerun is a call. Counting reruns, the 3-editor figure is 797 to 991. Layer 7.4 must fix the definition before the live run, or the gate cannot pass or fail honestly.
- Zero lost keystrokes in every modelled configuration: every editor converges to the same document and the typed characters in it equal the typed keystrokes. Each modelled typist writes in their own paragraph, so same-position conflicts are not modelled, and the model does not make a transport fail.
- The throttle has a price: with `getSteps` at most every 5 s, an editor sees the others' text up to 5 s late. Layer 7.4 chooses the interval against that, not only against the call count.
- Limit of the 3-way row: `spikeMergeIncoming` replaces the whole document through `transform` (`tr.replaceWith(0, size, merged)`). An online editor's unconfirmed steps inside a replaced block would be dropped on rebase. The production merge in Layers 7.3 and 7.4 must produce a minimal step set (or a rebase-safe replace) and test it with concurrent unconfirmed typing; the spike has no such test.

**Findings that change the spec text:**

- The component's first snapshot is version 1, not 0: `ProsemirrorSync.create` submits version 1. `enterOt` records `materializedVersion` 1.
- `@rumik/markdown/schema` is a new package export (`src/schema.ts`). `convex-api` may import only that subpath; the AC20 test in `agentIssues.test.ts` now allows exactly it, and the `issues.get` decision in `docs/features/agents.md` is rewritten to match.
- The stock `useTiptapSync` submits on every transaction and cannot pass `workspaceId`, so it is not used. The spike controller (`ot-sync-controller.ts`) reproduces its loop (catch up, send, apply the answer) behind the batcher and a custom transport. A pull that overlaps a submit would apply the editor's own steps twice, so the controller applies only the part of an answer that is newer than the local version.
- Open risks for Layer 7.4, found in review and not fixed in the spike:
  - `submitSteps` and `submitSnapshot` accept unvalidated step and snapshot strings with no size bound. A step that cannot be applied makes `materializeOt` throw on every run, so the session never closes and `saveBody` answers `OT_ACTIVE` for good; a forged snapshot is served to new joiners. 7.4 validates steps against the schema and bounds sizes.
  - Every `submitSteps` cancels and reschedules the materialization job and patches the single `docOtSpike` row, which every guarded call also reads: an OCC hotspot the model does not include. With continuous typing the debounced job never fires, so `contentJson` is stale for as long as people type.
  - The spike closes a session by time (`activeUntil`), not on "no editors remain" as section 3.1 says. An idle open tab then gets `OT_INACTIVE`, and the controller has no re-enter path. 7.4 must re-enter or extend the session from presence.
  - Every reader that applies remote steps is a potential duplicate `submitSnapshot` at the same version, which the component rejects ("Snapshot already exists"). The controller now submits a snapshot only after its own send, but the live run must count rejected snapshot calls.
- The spike functions are gated by `DOCS_OT_SPIKE=1` on the Convex deployment and answer `NOT_FOUND` otherwise, so the spike tables and routes cannot be used in production by accident.

**Not done in this layer:** the Playwright typists (the dev screen has a virtual typist and the model stands in for the rest) and the solo `baseRev` baseline (the "1 editor" column is one editor on OT, not the solo tier).

**Live run (open, needs a dev deployment and a Log Streams sink):**

_Layer 7.4 removed the spike route and its `DOCS_OT_SPIKE` functions (they stay in the Layer 7.0 PR history); the live run below now uses two editors on the production Docs screen and the same Log Streams queries._

1. On a dev deployment, open the same doc in 1, 3 and 10 tabs (members with write access) and type in each for 5 minutes per configuration.
2. For 5 minutes per configuration, read from the Log Streams sink: function calls per minute by name, and `database_io_read_bytes` of `docsCollab:getSteps`, `latestVersion` and `submitSteps`. Isolate the auth-check I/O by comparing with the reads of the component call alone (the guard's own reads are the rest).
3. For the OCC rate, count `submitSteps` retries (`OptimisticConcurrencyControl` entries) over total calls in the 10-tab run.
4. Fill the three open rows above, then record Go or Plan B here.

---

## 9. Recorded decisions touched & feature docs produced

- **Reopened:**
  - `docs/specs/2026-12-09-scoped-data-model-design.md` Decision 1 (_"Someone needs to share one object outside its scope"_) → additive `docGrants` online-only model (Decision 6).
  - `docs/features/docs-bank.md` (_"concurrent editing of one document body is needed"_ and _"links must point at something that has no key"_) → conditional Convex OT without Yjs (Decisions 1–2) and `[[Ghost Title]]` ghost links (Decision 7 / §5.1).
  - `docs/features/scoped-sync.md` (_"two people need to edit one description live"_) → conditional Convex OT (Decision 2).
  - `docs/features/issues.md:71` (`moveIssue` unconditionally clearing `specDocId`) → conditional clear only when target team cannot read the doc (Decision 7).
- **Absorbed at Layer 7.6:** surviving decisions land in `docs/features/docs-bank.md`, `docs/features/scoped-sync.md`, `docs/features/issues.md`, `docs/features/agents.md`, and `docs/architecture.md`, and this spec is deleted per `cs-kitchen`.
