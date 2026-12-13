# Web local replica on SQLite WASM (OPFS)

- **Status:** proposed (2026-12-13). Tracker: [NIW2-966](https://linear.app/niway/issue/NIW2-966/rumik-web-local-replica-on-sqlite-wasm-opfs). Parent: [NIW2-963](https://linear.app/niway/issue/NIW2-963). Related: [NIW2-960](https://linear.app/niway/issue/NIW2-960/rumik-web-read-private-drafts-from-the-replica), [GitHub #43](https://github.com/niway-dev/rumik-workspace/issues/43).

## Summary (one minute)

The web app reloads all rows from Convex on every visit because `IndexedDbLocalStore` persists only the outbox. This design adds a persistent browser SQLite replica (`@sqlite.org/sqlite-wasm` over OPFS `opfs-sahpool`) behind `ILocalStore`, so warm teams render from OPFS immediately and revalidate against Convex (stale-while-revalidate). It shares desktop's v1 schema and FTS5 title search, caches opened bodies under a bounded LRU cap, coordinates tabs via a worker-held Web Lock and `BroadcastChannel` without COOP/COEP headers, and falls back to `MemoryLocalStore` when OPFS or WASM is unavailable.

```mermaid
flowchart LR
  UI["Web UI + @rumik/sync-react"]
  Leader["Leader Tab (SyncEngine)"]
  Follower["Follower Tabs (Unstarted Engine + RPC)"]
  Worker["Dedicated Worker (Web Lock + SQLite)"]
  OPFS[("OPFS opfs-sahpool")]
  Fallback["MemoryLocalStore (Online Fallback)"]
  Convex[("Convex (Source of Truth)")]

  UI --> Leader
  UI --> Follower
  Follower <--> Leader
  Leader <--> Worker
  Worker <--> OPFS
  Leader <--> Convex
  UI -. "OPFS/WASM unavailable" .-> Fallback
  Fallback <--> Convex

  style UI fill:#1e293b,stroke:#64748b,color:#f8fafc
  style Leader fill:#1e3a5f,stroke:#38bdf8,color:#f8fafc
  style Follower fill:#1e293b,stroke:#94a3b8,color:#f8fafc
  style Worker fill:#14532d,stroke:#4ade80,color:#f8fafc
  style OPFS fill:#0f3d2e,stroke:#34d399,color:#f8fafc
  style Fallback fill:#422006,stroke:#fbbf24,color:#fef3c7
  style Convex fill:#3b0764,stroke:#c084fc,color:#faf5ff
```

## What changes

| Thing                 | Today                                                    | After                                                                    |
| --------------------- | -------------------------------------------------------- | ------------------------------------------------------------------------ |
| Web persistence       | Outbox-only IndexedDB; rows re-bootstrap every reload    | Full OPFS SQLite replica (`opfs-sahpool`), stale-while-revalidate        |
| Multi-tab sync        | Every tab runs its own engine and outbox lock            | One leader runs `watchHeads`; worker holds Web Lock; followers proxy RPC |
| Web full-text search  | In-memory linear title scan (`MemoryLocalStore`)         | SQLite FTS5 title search (`issue_search`), parity with desktop           |
| Cached issue bodies   | Dropped on reload; no eviction policy                    | Opened bodies cached with bounded LRU eviction                           |
| Unavailable OPFS/WASM | Falls back to `MemoryLocalStore` on IDB failure          | Falls back to `MemoryLocalStore` online mode with zero broken writes     |
| Private drafts (web)  | Live Convex queries (`use-draft.ts`, `WorkspaceSidebar`) | Read and written through replica (`useReplicaDraft`, NIW2-960)           |

## Decisions

| #   | Decision                                                                                                      | Why                                                                                                                                          | Reopen when                                                       | Lands in    |
| --- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | ----------- |
| 1   | Use official `@sqlite.org/sqlite-wasm` with `opfs-sahpool` VFS                                                | Needs no COOP/COEP or `SharedArrayBuffer`, ships FTS5, ~340 KB compressed. Rejected: `opfs` (COOP/COEP), `wa-sqlite`, PGlite, IndexedDB.     | Spike hits Safari/Firefox bug; test `wa-sqlite` `OPFSCoopSyncVFS` | Layer 1     |
| 2   | Acquire the Web Lock inside the Dedicated Worker; load WASM after winning                                     | Couples lock lifetime 1:1 to OPFS handles; avoids `SharedWorker` Safari gap. Rejected: main-thread lock, `SharedWorker` OPFS.                | Browsers allow OPFS sync handles in `SharedWorker`                | Layers 1, 3 |
| 3   | Leader runs `engine.start()`; followers run unstarted `createSyncEngine` over RPC                             | Reuses `engine.ts` without breaking `infra-*` import rules; avoids duplicate `watchHeads`. Rejected: engine per tab, custom follower engine. | Multi-connection OPFS removes RPC need                            | Layer 3     |
| 4   | Share desktop v1 SQL file; create web `body_lru` outside numbered `user_version`                              | Keeps desktop/web `user_version` aligned and avoids body FTS dead code. Rejected: web-only v2 migration, body indexing.                      | Desktop adds `body_lru` or body search                            | Layer 2     |
| 5   | Move `titleWords` to `@rumik/domain`; put store and RPC in `@rumik/infra-sync/web-sqlite`                     | Triggers `scoped-sync.md` third-store reopen rule; subpath keeps desktop/Node WASM-free. Rejected: new workspace package.                    | Non-sync package needs SQLite WASM                                | Layer 2     |
| 6   | Fall back to `MemoryLocalStore` on OPFS/WASM/lock/schema errors; never lose online writes                     | Keeps private mode and stale deploys online and writable; `LiveTeam` stays intact. Rejected: read-only fallback.                             | Offline support needed without OPFS                               | Layers 1, 4 |
| 7   | Per-user OPFS dirs wiped under lock on sign-out; expired sessions stay isolated                               | Prevents cross-user leaks and handle races; other users stay isolated at rest. Rejected: RPC `clear()` during sign-out.                      | Compliance requires wiping expired sessions                       | Layers 3, 4 |
| 8   | Release strategy: dev-gated spike (`safe`), core/multi-tab (`safe`), seam cutover (`safe`), NIW2-960 (`safe`) | Spike ships 0 prod bytes; cutover sits behind `openWebReplica` with automatic fallback. Rejected: big-bang rewrite.                          | Rollout needs staged cohorts (add flag)                           | Layers 1–5  |

## Layers

| #   | Goal                                                                                                                                                                                                      | Criteria               | Risk      | Depends on |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | --------- | ---------- |
| 1   | Spike: dev-only `/dev/sqlite` proving `@sqlite.org/sqlite-wasm` (`opfs-sahpool`), worker-held Web Lock, FTS5, SSR exclusion, Node Vitest load, and fallback in Chrome, Firefox, Safari                    | AC1, AC2, AC3          | 🔴 High   | —          |
| 2   | Core SQLite WASM `ILocalStore` (`@rumik/infra-sync/web-sqlite`): shared v1 SQL, `titleWords` in `@rumik/domain`, FTS5 title search, `body_lru` eviction, `TRUNCATE`/`FULL` pragmas, contract suite        | AC4, AC5, AC6, AC7     | 🟡 Medium | 1          |
| 3   | Multi-tab coordination: worker Web Lock election, heartbeat liveness, versioned `BroadcastChannel` RPC with batched table invalidations, leader/follower engine wiring, lock-guarded sign-out wipe        | AC8, AC9, AC10, AC11   | 🔴 High   | 2          |
| 4   | Web seam integration (`openWebReplica`, `SyncProvider`, SSR `userId`, `use-workspace.ts` SWR hints): instant cached paint, dual-channel legacy IDB outbox migration, revocation/quota/corruption recovery | AC12, AC13, AC14, AC15 | 🟡 Medium | 3          |
| 5   | Fold NIW2-960 (web private drafts from replica via `@rumik/sync-react`), retire unused `IndexedDbLocalStore` runtime path, fold decisions into `docs/features/scoped-sync.md`                             | AC16, AC17             | 🟢 Low    | 4          |

## Open questions

None — owner pre-approved execution ("Todo ya está decidido, solo ejecuta"). Defaults in Decisions (100 bodies / 20 MiB cap; `MemoryLocalStore` fallback) apply.

## Out of scope

- PWA service worker, offline page shell, and offline sign-in ([GitHub #43](https://github.com/niway-dev/rumik-workspace/issues/43)).
- Client-side comments storage, body FTS indexing, or web body prefetch (`prefetchBodies` stays `false`).
- Rewriting web UI screens edited by NIW2-965 and Layer 5 threads.
- COOP/COEP headers on Cloudflare Workers or Convex server changes.

## Failures this must protect against

1. **Private browsing / missing OPFS or WASM:** Safari Private, restricted contexts, or old browsers throw `SecurityError` or lack `createSyncAccessHandle`; app falls back to `MemoryLocalStore` with full online read/write.
2. **Simultaneous tab open / SAH handle lock race:** Web Lock acquired inside the Dedicated Worker ties lock lifetime 1:1 to OPFS handles; a short bounded retry absorbs OS handle-close lag, and failure releases the lock cleanly.
3. **Busy leader vs dead leader:** A busy leader applying bootstrap batches must never trigger follower fallback; liveness uses heartbeats (3 missed beats while lock held) plus a `leader-ready` handshake, not request latency.
4. **In-flight write retry duplication:** Retrying `enqueue` on `LEADER_CHANGED` reuses the exact `OutboxItem` (`operationId`) and treats an already-present `operationId` as committed success in the RPC retry layer while keeping `ILocalStore.enqueue` contract strict.
5. **Cross-deploy skew (`NewerSchema` and RPC mismatch):** Messages carry `protocolVersion`; a leader hitting `NewerSchemaError` releases its Web Lock immediately, stops queuing, and falls back to `MemoryLocalStore` so newer tabs take over.
6. **Sign-out leaving OPFS data behind:** Signing out writes a per-user `retired` marker, broadcasts on both new and legacy `rumik-outbox-sign-out` channels, acquires each workspace lock so active workers close first, and deletes the OPFS folders directly.
7. **Workspace revocation (`MEMBER_REVOKED`):** `engine.ts` stops without purging on `MEMBER_REVOKED`; web catches `MEMBER_REVOKED` or disappearance from `listMyWorkspaces` and wipes that workspace's OPFS folder and SWR hint.
8. **Dual-tab IndexedDB handover during deploy:** Legacy migration holds the old `rumik-outbox:*` lock across read -> SQLite commit -> IDB delete; server `operationId` replay absorbs any retry if IDB delete fails.
9. **Leader screen missing follower writes offline:** Applying a follower RPC notifies the leader's local `ReplicaReader` directly, even when `SyncEngine` status stays `"offline"`.
10. **Quota exhaustion (`SQLITE_FULL`), corruption, and Safari 7-day eviction:** `auto_vacuum = INCREMENTAL` frees space after dropping cached bodies without needing 2x disk; corruption wipes only `SQLITE_CORRUPT`/`SQLITE_NOTADB` after best-effort outbox rescue; browser eviction re-bootstraps cleanly.
11. **Body eviction vs offline edit safety & read-write loops:** Evicting a body keeps `child_heads` intact so `openBody` fails `OFFLINE` instead of returning an empty doc; LRU timestamps never mutate inside `getRow` or emit `store-changed`.
12. **SSR (`workerd`) bundling crash & BFCache:** Guard dynamic imports with build-time `import.meta.env.SSR`; `pagehide` calls `worker.terminate()` synchronously (rollback journal + `operationId` replay recover cleanly).
13. **Schema upgrades across deploys (`syncSchema` backfill):** Persisted web replicas must survive `ENTITY_TABLES` growth via `reconcileSchema` backfill without losing cursors or duplicating rows.

## Acceptance criteria

- [ ] **AC1** `/dev/sqlite` proves OPFS (`opfs-sahpool`), worker-held Web Lock, FTS5 (`unicode61`), `TRUNCATE`/`FULL` pragmas, and reload persistence in Chrome, Firefox, and Safari.
- [ ] **AC2** Production `vite build` puts 0 sqlite-wasm bytes in `dist/server` or `/dev/sqlite`, passes `bun run verify`, and needs no COOP/COEP headers.
- [ ] **AC3** In private browsing or simulated OPFS failure, `/dev/sqlite` activates the fallback cleanly with zero unhandled rejections; Vitest Node loads `@sqlite.org/sqlite-wasm`.
- [ ] **AC4** `WebSqliteLocalStore` passes `runLocalStoreContract`, `titleWords.fixture.json`, and `syncSchema` backfill tests against real `@sqlite.org/sqlite-wasm` (`:memory:`) in `bun run verify`.
- [ ] **AC5** Desktop and web share one v1 `.sql` file; opening a higher `PRAGMA user_version` throws `NewerSchemaError` without modifying the file.
- [ ] **AC6** Cached bodies enforce 100-body / 20 MiB LRU eviction without writing inside `getRow`, preserving `child_heads` so `openBody` stays safe offline.
- [ ] **AC7** `titleWords` lives in `@rumik/domain`; `@rumik/application` and `@rumik/infra-sync` share it with zero duplicate Latin folding code.
- [ ] **AC8** Two tabs elect one worker-locked leader; only the leader opens OPFS and `watchHeads`, while followers run unstarted `createSyncEngine` over versioned RPC.
- [ ] **AC9** Leader close, `pagehide`, or crash promotes a follower, replays in-flight writes by `operationId`, and notifies both leader and follower readers via batched table events.
- [ ] **AC10** A busy leader never trips fallback; a leader missing 3 heartbeats or hitting `NewerSchemaError` releases/degrades cleanly without losing queued writes.
- [ ] **AC11** Sign-out retires all new and legacy tabs, acquires each workspace lock, wipes every OPFS folder for `(deploymentUrl, userId)`, and isolates other users.
- [ ] **AC12** SSR `getAuthSession` provides `userId`; reloading a warm team paints cached issues from OPFS before Convex answers, then revalidates via `syncOnce`.
- [ ] **AC13** Stranded `rumik-web-outbox` records migrate under the legacy Web Lock across read -> SQLite commit -> IDB delete without blocking open on IDB errors.
- [ ] **AC14** `SQLITE_FULL` drops bodies + `incremental_vacuum` and retries; `SQLITE_CORRUPT`/`NOTADB` rescues outbox and resets; `MEMBER_REVOKED` and OPFS eviction wipe/re-bootstrap cleanly.
- [ ] **AC15** Private mode or disabled OPFS/WASM falls back to `MemoryLocalStore` online mode with working issue read, create, update, and body editing.
- [ ] **AC16** Web private drafts read and write through the replica (`useReplicaDraft` in `@rumik/sync-react`), removing `listMyChangesets` and `getChangeset` live queries (NIW2-960).
- [ ] **AC17** Surviving decisions fold into `docs/features/scoped-sync.md` (reopening web persistence, leader-tab, and `titleWords` decisions) and this spec is deleted.

---

## 1. State of the art and technology comparison

### 1.1 Browser SQLite WASM & alternatives

| Option                                                  | Persistence VFS                              | COOP/COEP & SAB?                                                           | FTS5                          | Compressed size          | Multi-tab model                                                                   | Verdict                                                                                                                                                         |
| ------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------- | ----------------------------- | ------------------------ | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **`@sqlite.org/sqlite-wasm` (`opfs-sahpool`)**          | OPFS `FileSystemSyncAccessHandle` pool       | **No**                                                                     | Built-in (`unicode61`)        | ~340 KB WASM + ~25 KB JS | Exclusive per pool dir; coordinated via worker-held Web Lock + `BroadcastChannel` | **Selected**                                                                                                                                                    |
| `@sqlite.org/sqlite-wasm` (`opfs`)                      | OPFS async proxy worker                      | **Yes** (`COOP: same-origin` + `COEP: require-corp` + `SharedArrayBuffer`) | Built-in                      | Same (~365 KB)           | Native SQLite locking with `SQLITE_BUSY` retries                                  | Rejected: COOP/COEP breaks embeds/OAuth and complicates self-hosting                                                                                            |
| `wa-sqlite` (`OPFSCoopSyncVFS` / `AccessHandlePoolVFS`) | Cooperative Web-Lock OPFS VFS or handle pool | No                                                                         | Custom build option           | ~350–450 KB              | Multi-connection cooperative locks (`OPFSCoopSyncVFS`)                            | Deferred fallback: single-maintainer community wrapper; **Layer 1 spike exit gate** re-evaluates `OPFSCoopSyncVFS` if `opfs-sahpool` hits Safari/Firefox issues |
| PGlite (ElectricSQL)                                    | IndexedDB (`idbfs`) or OPFS                  | No                                                                         | Postgres `tsvector` (no FTS5) | ~3 MB gz (~10 MB raw)    | Single worker / leader proxy                                                      | Rejected: ~9x larger bundle, different SQL dialect from desktop `rusqlite`, backend is Convex                                                                   |
| IndexedDB object store                                  | Native IDB                                   | No                                                                         | None                          | 0 KB                     | Native multi-tab transactions                                                     | Rejected by owner; no SQL/FTS5 parity with desktop                                                                                                              |

**License & install:** `@sqlite.org/sqlite-wasm` is `Apache-2.0` (SQLite C core is public domain), compatible with Rumik's MIT core invariant (`docs/architecture.md`), and ships prebuilt WASM with zero `postinstall` scripts (`CLAUDE.md`).

### 1.2 How Notion and Linear solved browser local caching

- **Notion** ([How we sped up Notion in the browser with WASM SQLite](https://www.notion.com/blog/how-we-sped-up-notion-in-the-browser-with-wasm-sqlite), July 2024): moved their browser cache from IndexedDB (slow, unpredictable) to official SQLite WASM + `opfs-sahpool` inside a Dedicated Worker. Because `opfs-sahpool` is exclusive and Safari forbids `createSyncAccessHandle()` inside `SharedWorker`, Notion used a `SharedWorker` as a message router plus Web Locks (adapted from Roy Hashimoto) to route queries to one active tab's Dedicated Worker. Result: ~20% faster navigation globally (~28–33% in slower regions). Crucial lesson: on slow/throttled disks, OPFS cold open can occasionally lose to the network, so non-blocking fallback and telemetry matter.
- **Linear** (Tuomas Artman, _Scaling the Linear Sync Engine_ / _Building a synchronous experience with asynchronous data_; summaries at [fujimon.com](https://fujimon.com) and [marknotfound.com](https://marknotfound.com)): keeps a normalized MobX object graph in memory persisted to IndexedDB, synced via a monotonic `lastSyncId` WebSocket delta stream and partial bootstrap (`onlyModels`). Linear has no native Rust SQLite replica to share schema/FTS5 with. Rumik already ships a Rust SQLite desktop replica (`apps/desktop-tauri/src-tauri/src/replica/`) with scoped feeds and FTS5, and the owner rejected IndexedDB for the replica.

### 1.3 References consulted

- SQLite WASM persistence & `opfs-sahpool` API (`installOpfsSAHPoolVfs`, `pauseVfs`, `unpauseVfs`, `removeVfs`): `https://sqlite.org/wasm/doc/trunk/persistence.md`
- SQLite forum on `opfs-sahpool` exclusive access: `https://sqlite.org/forum/info/58a377083cd24a?t=c`
- Notion WASM SQLite blog post: `https://www.notion.com/blog/how-we-sped-up-notion-in-the-browser-with-wasm-sqlite`
- Roy Hashimoto's `wa-sqlite` (`OPFSCoopSyncVFS`): `https://github.com/rhashimoto/wa-sqlite`
- PGlite documentation: `https://pglite.dev`
- MDN Storage Quotas & Eviction (`navigator.storage.persist()`): `https://developer.mozilla.org/en-US/docs/Web/API/Storage_API/Storage_quotas_and_eviction`
- MDN `FileSystemSyncAccessHandle` (Dedicated Worker only): `https://developer.mozilla.org/en-US/docs/Web/API/FileSystemSyncAccessHandle`
- MDN Web Locks API: `https://developer.mozilla.org/en-US/docs/Web/API/Web_Locks_API`
- WebKit 7-day cap on script-writable storage: `https://webkit.org/blog/10218/full-third-party-cookie-blocking-and-more/`
- Repo hub rules on safe local-store migrations: `general-knowledge/architecture/local-store-migration.md`

---

## 2. Browser matrix, Cloudflare deployment, and Vite/TanStack Start bundling

### 2.1 Browser compatibility matrix

| Browser                                               | OPFS + `createSyncAccessHandle()`             | Web Locks + `BroadcastChannel` | Private browsing                                                          | Eviction policy                                    |
| ----------------------------------------------------- | --------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------- | -------------------------------------------------- |
| Chrome / Edge (102+)                                  | Dedicated Workers                             | Supported (desktop + Android)  | Ephemeral or restricted; fallback if blocked                              | Best-effort LRU unless `persist()` granted         |
| Firefox (111+)                                        | Dedicated Workers                             | Supported                      | Ephemeral `storage/private/` wiped on close; fallback if blocked          | LRU under disk pressure; `persist()` prompts user  |
| Safari / WebKit (16.4+ / verify exact min in Layer 1) | Dedicated Workers only (never `SharedWorker`) | Supported (15.4+)              | Blocks/throws `SecurityError` -> falls back cleanly to `MemoryLocalStore` | 7-day script-writable cap without user interaction |
| Older browsers / WebViews                             | Missing                                       | May be missing                 | —                                                                         | Falls back cleanly to `MemoryLocalStore`           |

### 2.2 Why no COOP/COEP headers

`apps/fullstack-fn-and-convex` deploys to Cloudflare Workers (`wrangler.jsonc`, `https://rumik.dev`, `"assets": { "directory": "dist/client", "binding": "ASSETS" }`). Adding `COOP: same-origin` + `COEP: require-corp` would break cross-origin images/embeds without explicit `CORP: cross-origin` (Safari lacks `COEP: credentialless`), sever `window.opener` for future OAuth popups, and complicate self-hosted reverse proxies. `opfs-sahpool` needs neither COOP/COEP nor `SharedArrayBuffer`.

### 2.3 Vite + TanStack Start + Cloudflare Assets setup

1. **Build-time SSR exclusion (not runtime `typeof window`):** Guard all SQLite WASM / Worker dynamic imports with Vite's build-time constant `if (import.meta.env.SSR) return memoryFallback();` so Rollup eliminates them completely from the `ssr` (`workerd`) server bundle. AC2 asserts `dist/server` contains zero references to `@sqlite.org/sqlite-wasm` or `sqlite3.wasm`.
2. **Worker entry in the web app:** `apps/fullstack-fn-and-convex/src/lib/sync/sqlite.worker.ts` stays a tiny shell (<5 KB) that acquires the Web Lock first and only then dynamically imports `@sqlite.org/sqlite-wasm` and `@rumik/infra-sync/web-sqlite`. Instantiated via `new Worker(new URL("./sqlite.worker.ts", import.meta.url), { type: "module" })`.
3. **Vite config (`apps/fullstack-fn-and-convex/vite.config.ts`):**
   - `optimizeDeps: { exclude: ["@sqlite.org/sqlite-wasm"] }`
   - `worker: { format: "es" }`
4. **Immutable WASM caching on Cloudflare Assets:** Cloudflare static assets revalidate by default unless configured; add `public/_headers` (copied into `dist/client/_headers`) setting `Cache-Control: public, max-age=31536000, immutable` on `/assets/*` (all Vite content-hashed assets including `sqlite3-*.wasm`), verified in Layer 1.
5. **Package exports (`@rumik/infra-sync`):** Add `./web-sqlite` to `package.json` (`exports` AND `publishConfig.exports`) and `tsdown.config.ts` entry map so `@rumik/infra-sync` main entry and `desktop-tauri` never pull SQLite WASM.
6. **SQLite durability pragmas under `opfs-sahpool`:** Set `PRAGMA journal_mode = TRUNCATE; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA auto_vacuum = INCREMENTAL;` immediately after `refuseNewer()`. `synchronous = FULL` protects queued outbox writes against abrupt tab/power loss; `auto_vacuum = INCREMENTAL` allows freeing pages in-place during quota recovery without needing 2x disk space.

---

## 3. Schema parity with desktop, FTS5 search, and bounded body LRU

### 3.1 Single shared v1 SQL file + out-of-band web `body_lru`

To prevent desktop (`apps/desktop-tauri/src-tauri/src/replica/schema.rs`) and web `PRAGMA user_version` numbers from drifting or colliding on future v2 migrations (e.g., Layer 7b desktop `mirror_manifest`):

- **Shared v1 SQL:** Move the exact v1 DDL from `schema.rs` into one shared file `packages/domain/src/sync/replica-v1.sql` (zero runtime dependencies, MIT core).
  - Desktop `schema.rs` loads it with `include_str!("../../../../../packages/domain/src/sync/replica-v1.sql")` (verified by `bun run verify:rust`).
  - Web `@rumik/infra-sync/web-sqlite` loads the exact same file so v1 tables (`rows`, `sync_cursors`, `access_state`, `outbox`, `rejected_outbox`, `pending_hydration`, `child_heads`, `issue_search` FTS5, `issue_search_ids`) can never drift.
- **Web `body_lru` metadata table (outside numbered `user_version`):** Created idempotently on web open via `CREATE TABLE IF NOT EXISTS body_lru (id TEXT PRIMARY KEY, scope_key TEXT NOT NULL, last_accessed_at INTEGER NOT NULL, byte_size INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS body_lru_accessed ON body_lru (last_accessed_at ASC);`. Because it sits outside `REPLICA_MIGRATIONS`, desktop and web share identical `user_version` semantics forever.
- **Migrations:** Before any mutating pragma, read `PRAGMA user_version`; if `> MIGRATIONS.length`, close and throw `NewerSchemaError` without modifying the file. Each pending step runs inside `BEGIN IMMEDIATE` (re-reading `user_version`, applying DDL, bumping `user_version`, committing).

### 3.2 FTS5 title search and `titleWords` unification

- **Unify `titleWords`:** Move `titleWords` (`packages/application/src/sync/title-words.ts`) into `@rumik/domain/sync` and re-export from `@rumik/application/sync`. Delete the duplicate fold in `MemoryLocalStore`. This fulfills the exact `Reopen when: a third store needs the fold` rule in `docs/features/scoped-sync.md:98`.
- **Title-only FTS5 (no dead body indexing):** Verified in `apps/desktop-tauri/src-tauri/src/replica/store.rs:234-235`: `search_issues` queries `title:"<word>"*` only ("The body column never matches"). Web therefore leaves `issue_search.body` empty (preserving the exact FTS5 v1 DDL), drops any need to port `plain_text` ProseMirror traversal to JS, and skips touching FTS5 when bodies are evicted.
- **Contract & schema-upgrade tests:** Run `runLocalStoreContract`, `titleWords.fixture.json`, and a build-N -> build-(N+1) `syncSchema` backfill test against `SqliteReplicaCore` on real `@sqlite.org/sqlite-wasm` (`:memory:`) in Vitest's Node environment during `bun run verify`.

### 3.3 Bounded body caching and LRU eviction (no write-on-read loop)

- `prefetchBodies` remains `false` on web; only bodies opened via `engine.openBody(issueId)` are stored.
- **LRU touch without read-write loops:** Never execute a SQLite `UPDATE` or emit `store-changed` inside `getRow("bodies", id)` (a hook reading bodies via `useReplicaRow` would loop infinitely). Instead:
  - Record `last_accessed_at` in `body_lru` when `applyBatch` upserts `tbl = 'bodies'`.
  - Keep an in-memory `Map<string, number>` of recent `getRow("bodies", id)` hits inside the worker and flush updated `last_accessed_at` timestamps passively inside the next mutating transaction (or before running eviction), with zero `store-changed` broadcast.
- **Cap & eviction:** When `applyBatch` upserts `tbl = 'bodies'`, enforce `maxBodies` (default **100**) and `maxBodyBytes` (default **20 MiB**, configurable for tests) inside the same transaction. Evict oldest rows by `last_accessed_at ASC, id ASC` (never evicting bodies upserted in the current batch unless a single batch exceeds the cap):
  1. `DELETE FROM rows WHERE tbl = 'bodies' AND id = ?`
  2. `DELETE FROM body_lru WHERE id = ?`
  3. **Keep `child_heads` untouched!** Verified in `engine.ts:575`: keeping `child_heads` guarantees `openBody` sees `cached === null && head > 0`, so online it re-fetches from Convex and offline it throws `OFFLINE` rather than opening an empty editor.
- **`purgeScope(scopeKey)` and `delete_row("bodies" | "issues", id)`** delete matching `body_lru` entries in the same transaction.

---

## 4. Multi-tab coordination (clean dependency boundary)

### 4.1 Package placement (strict `domain <- application <- infra-*`)

- **`@rumik/infra-sync/web-sqlite`** imports ONLY `@rumik/domain` (and `@sqlite.org/sqlite-wasm`):
  - `SqliteReplicaCore`, schema/migrations, `body_lru`, `NewerSchemaError`, `CorruptReplicaError`
  - Worker RPC message schemas (`protocolVersion: 1`) and `RemoteSqliteLocalStore` (`ILocalStore` client over `BroadcastChannel`)
  - Leader worker bridge (`WorkerSqliteLocalStore`, `ILocalStore` over `postMessage`)
- **`apps/fullstack-fn-and-convex/src/lib/sync/`** (app composition root, allowed to import both `@rumik/application` and `@rumik/infra-sync`):
  - `sqlite.worker.ts` (Dedicated Worker: acquires Web Lock `rumik-sqlite:${profileKey}`, then dynamically imports `@sqlite.org/sqlite-wasm` + `SqliteReplicaCore`)
  - `web-sqlite-coordinator.ts` (coordinates leader/follower roles, heartbeats, `SyncEngine` lifecycle, `pagehide`, cross-tab sign-out)
  - `open-web-replica.ts` and `sync-provider.tsx`

### 4.2 Worker-held Web Lock, heartbeat liveness, and unstarted follower engine

```mermaid
sequenceDiagram
  participant TabA as Tab A (Leader)
  participant WorkerA as Worker A (Lock + OPFS)
  participant BC as BroadcastChannel (v1)
  participant TabB as Tab B (Follower)

  TabA->>WorkerA: spawn (small shell)
  WorkerA->>WorkerA: acquire Web Lock + load WASM + open OPFS
  WorkerA-->>TabA: leader-ready
  TabA->>TabA: engine.start() (watchHeads)
  TabA->>BC: leader-ready + heartbeat (every 2s)
  TabB->>BC: rpc(listRows, reqId, tabId)
  BC->>TabA: rpc(listRows, reqId, tabId)
  TabA->>WorkerA: listRows
  WorkerA-->>TabA: rows
  TabA->>BC: rpcResult(reqId, tabId, rows)
  TabB->>BC: rpc(enqueue, reqId, item) + nudge-sync
  TabA->>WorkerA: enqueue
  TabA->>TabA: notify local reader + engine.syncOnce()
  TabA->>BC: store-changed(tables) + sync-status
```

- **Per-profile naming:**
  - `userHash = sha256(deploymentUrl + "\n" + userId).slice(0, 24)`
  - `wsHash = sha256(workspaceId).slice(0, 24)`
  - `profileKey = `${userHash}_${wsHash}``
  - Lock: `rumik-sqlite:${profileKey}` (acquired **inside the Dedicated Worker**, coupling lock lifetime 1:1 to OPFS handles!).
  - RPC channel: `BroadcastChannel("rumik-sqlite-rpc:" + profileKey)`
  - Auth channels: `BroadcastChannel("rumik-sqlite-auth:" + userHash)` **and** legacy `BroadcastChannel("rumik-outbox-sign-out")`.
  - OPFS pool directory: `/rumik-replicas/${userHash}/${wsHash}` (or flat `/rumik-r-${userHash}-${wsHash}` if Layer 1 spike finds any browser rejects nested paths in `installOpfsSAHPoolVfs`).
- **Leader tab:**
  1. Spawns `sqlite.worker.ts`; worker acquires `rumik-sqlite:${profileKey}` (only _then_ loads `@sqlite.org/sqlite-wasm` and opens `opfs-sahpool` with `initialCapacity: 8` and a defensive 3-attempt short retry on `NoModificationAllowedError`). If open fails (`NewerSchemaError`, OPFS unavailable), worker exits immediately—releasing the Web Lock so newer tabs are never blocked—and Tab A falls back to `MemoryLocalStore` without re-queuing for the lock.
  2. Runs real `createSyncEngine` with `engine.start()` (the single Convex `watchHeads` subscription and outbox pusher).
  3. Emits heartbeats every 2 s on `rumik-sqlite-rpc:${profileKey}` and answers `ping` immediately on the main thread (never blocked behind a slow SQLite batch!).
  4. Handles follower RPCs serialized through the worker. After any mutating follower RPC (`enqueue`, `applyBatch`, `dismissRejected`), **notifies its own local `ReplicaReader` directly** (so offline follower writes appear immediately in the leader tab too!) and calls `engine.syncOnce()`.
  5. Coalesces `store-changed` broadcasts per animation frame / sync pass with `{ protocolVersion: 1, type: "store-changed", tables: string[] }` so followers only re-read affected keys (avoiding O(ops × tabs × keys) storms).
- **Follower tab (no custom follower engine!):**
  1. Uses `RemoteSqliteLocalStore` (`ILocalStore` backed by versioned `BroadcastChannel` RPC) wrapped in the **real `createSyncEngine`** — with `engine.start()` **NOT** called while follower!
     - `engine.write(...)` reuses real `operationId` injection (`engine.ts:536-541`), sends `enqueue` over RPC, and sends `{ type: "nudge-sync" }` to the leader.
     - `engine.openBody(...)` reuses real offline guard (`engine.ts:572-576`) over RPC.
     - `SyncProvider` mirrors leader's `SyncStatus` into `useSyncStatus()` and triggers follower's `ReplicaReader` on `store-changed` events matching held tables.
  2. Waits for `leader-ready` during cold start (never timing out while the leader loads WASM or applies a large bootstrap!).
  3. **Idempotent RPC retry:** If the leader changes mid-RPC (`leader-ready` with new `leaderId`), in-flight RPCs retry with the exact same `OutboxItem` (`operationId`). For `enqueue` retries only, the leader RPC handler checks if `operationId` already exists in `outbox` and returns success without violating `ILocalStore.enqueue`'s duplicate-throw contract for fresh calls.
  4. **Heartbeat-based dead-leader detection (not request latency):** If 3 consecutive heartbeats (6 s) are missed while the lock is still held AND a direct `ping` gets no answer in 1 s, the follower degrades gracefully to `MemoryLocalStore` (keeping its lock request queued; on later promotion, any pending in-memory outbox items migrate into SQLite before `engine.start()`).
  5. **No `visibilitychange` leadership ping-pong:** Because Web Locks are FIFO and message events run even in background tabs, we drop proactive `visibilitychange` handoff and rely on the heartbeat (Layer 1 spike verifies whether Chrome freezes a tab holding a Web Lock).
  6. **Synchronous `pagehide`:** On `pagehide`, Leader calls `worker.terminate()` synchronously (never `await engine.idle()`). Rollback journal (`TRUNCATE` + `synchronous=FULL`) recovers the DB cleanly, and server `operationId` replay absorbs any interrupted push. On `pageshow` (`event.persisted`), tab re-enters election cleanly.
  7. **Protocol mismatch:** Messages with a different `protocolVersion` receive `{ type: "protocol-mismatch", protocolVersion }` and are ignored; the mismatched older tab stops queuing and falls back to `MemoryLocalStore`.

---

## 5. Persistence lifecycle: migrations, legacy outbox, quota, revocation, sign-out

Follows `general-knowledge/architecture/local-store-migration.md`.

### 5.1 Idempotent handover from legacy `IndexedDbLocalStore` (`rumik-web-outbox`)

On Leader open for `(deploymentUrl, userId, workspaceId)`:

1. Probe `indexedDB` inside `try/catch` (short-circuit with zero overhead if absent or no matching keys).
2. For each key matching `[deploymentUrl, userId, workspaceId, tabId]`, acquire the legacy Web Lock `rumik-outbox:${JSON.stringify(key)}` with `{ ifAvailable: true }` and **hold it across the entire transfer**:
   - Read `{ outbox, rejected, optimistic }` from IDB.
   - Commit in **one SQLite transaction**: `INSERT OR IGNORE` into `outbox` and `rejected_outbox`, plus upsert optimistic rows into `rows` only where no higher `rev` exists.
   - **Only after** SQLite commits, delete that key from IndexedDB `rumik-web-outbox`, then release the legacy Web Lock.
3. Holding the lock across read -> commit -> delete prevents an open pre-deploy tab (`indexed-db-local-store.ts:443-459`) from adopting the same record concurrently. If the IDB delete fails after SQLite commits, a later reload may re-import an already-pushed item; **server-side `operationId` replay (`scoped-sync.md:105`)** makes the retry a no-op. Any IDB failure logs and never blocks opening SQLite.

### 5.2 Storage quota, corruption recovery, and mid-session fallback

- **Persistence request:** Call `navigator.storage?.persist?.()` once silently on Chromium/WebKit; skip on Firefox (where `persist()` triggers a disruptive browser permission prompt unless user-initiated).
- **`SQLITE_FULL` / `QuotaExceededError`:**
  1. Delete all `bodies` rows + `body_lru` (preserving `child_heads`, metadata, and outbox) and run `PRAGMA incremental_vacuum;` (frees pages in-place without needing 2x disk space).
  2. Retry the failed write once.
  3. If it still fails, trigger **mid-session fallback**: emit `onFatalFallback` from `WebReplica`, carry any unpushed outbox items from memory/worker into a fresh `MemoryLocalStore`, broadcast `{ type: "leader-fallback" }` so followers fall back too, and remount `ReplicaSyncProvider` with a non-fatal warning toast.
- **Corruption (`SQLITE_CORRUPT` / `SQLITE_NOTADB` ONLY):**
  - Never trigger on `SQLITE_BUSY`, lock contention, `NewerSchemaError`, or generic I/O.
  - Attempt a best-effort read of `outbox` and `rejected_outbox` before wiping.
  - Wipe ONLY this profile's OPFS directory via `poolUtil.removeVfs()`, recreate fresh SQLite, re-insert any rescued outbox items, and let `SyncEngine` re-bootstrap from Convex.
- **Browser eviction (Safari 7-day cap, Firefox LRU):** Missing OPFS directory initializes an empty DB (`access_state = null`, `cursors = {}`) and `SyncEngine` automatically re-bootstraps all warm scopes.

### 5.3 Workspace revocation (`MEMBER_REVOKED`) & cross-tab sign-out wipe

- **Workspace revocation (`MEMBER_REVOKED`):** Because `engine.ts:68-69` stops without purging on `MEMBER_REVOKED`, `SyncProvider` and `WorkspaceLayout` watch for `errorCode === "MEMBER_REVOKED"` OR `listMyWorkspaces` answering without `workspaceId`. Either triggers: stop engine, acquire `rumik-sqlite:${profileKey}` (waiting for worker close), delete ONLY that workspace's OPFS folder, and delete that slug from the `localStorage` workspace hint.
- **Sign-out wipe (lock-guarded, dual-channel, never via RPC `clear()`):**
  1. Server `authClient.signOut()` succeeds first (`use-session.ts:44-47`); failed offline sign-out wipes nothing.
  2. Write `localStorage.setItem("rumik.sqlite.retired:" + userHash, String(Date.now()))` (cleared on next fresh sign-in for that `userHash`). Every open/promotion path checks this marker first and aborts if set.
  3. Broadcast sign-out on **both** `rumik-sqlite-auth:${userHash}` AND legacy `rumik-outbox-sign-out` (`{ deploymentUrl, userId, tabId }`). Every listening tab (new or pre-deploy) immediately aborts queued lock requests, stops its engine, terminates its worker, and retires.
  4. The signing-out tab stops its own engine, closes its own worker, then enumerates every OPFS workspace folder under `userHash`. For each `wsHash`, it acquires `rumik-sqlite:${userHash}_${wsHash}` (guaranteeing the previous worker closed its sync handles) and deletes that folder directly via OPFS `removeEntry(..., { recursive: true })` (plus deleting matching legacy IDB keys and `localStorage` hints).
  5. **Explicit trade-off (expired sessions):** Only explicit sign-out (or `MEMBER_REVOKED` for one workspace) wipes OPFS. If a session expires without signing out and another user signs in on the same browser, the new user gets an isolated `userHash` directory while the first user's replica stays at rest (same model as desktop profiles).

---

## 6. Seam and integration plan (zero-conflict with active threads)

Layers 1–4 stay strictly behind existing sync/hook seams so UI threads (NIW2-965, Layer 5 views/today) and agent routes (8a.1, 8a.1b) incur zero merge conflicts:

| File / package                                                                             | Layer | Change                                                                     | Conflict risk           |
| ------------------------------------------------------------------------------------------ | ----- | -------------------------------------------------------------------------- | ----------------------- |
| `apps/fullstack-fn-and-convex/src/routes/dev/sqlite.tsx` (new)                             | 1     | Dev-only spike route (`import.meta.env.DEV`)                               | None                    |
| `apps/fullstack-fn-and-convex/vite.config.ts`, `public/_headers`                           | 1     | `optimizeDeps.exclude`, `worker.format: "es"`, `/assets/*` cache header    | None                    |
| `packages/domain/src/sync/replica-v1.sql` + `title-words.ts`                               | 2     | Shared v1 SQL + unified `titleWords`                                       | None                    |
| `apps/desktop-tauri/src-tauri/src/replica/schema.rs`                                       | 2     | Load v1 SQL via `include_str!`                                             | None                    |
| `packages/infra-sync/src/web-sqlite/*` + `tsdown.config.ts`                                | 2–3   | Core SQLite store, `body_lru`, versioned RPC transport                     | None                    |
| `apps/fullstack-fn-and-convex/src/lib/sync/sqlite.worker.ts` + `web-sqlite-coordinator.ts` | 1, 3  | Worker-locked SQLite + multi-tab coordinator                               | None                    |
| `apps/fullstack-fn-and-convex/src/lib/auth/get-auth-session.ts`, `routes/__root.tsx`       | 4     | Return SSR `userId` alongside `token` so OPFS opens on first paint         | None                    |
| `apps/fullstack-fn-and-convex/src/lib/sync/open-web-replica.ts`, `sync-provider.tsx`       | 4     | Swap to `WebSqliteCoordinator`, legacy IDB migration, mid-session fallback | None                    |
| `apps/fullstack-fn-and-convex/src/hooks/use-workspace.ts`                                  | 4     | SWR workspace hint + replica-backed `useTeamByKey`                         | None (42-line hook)     |
| `packages/sync-react/src/use-replica-draft.ts`, `use-draft.ts`, thin call sites            | 5     | Fold NIW2-960 after UI layers land                                         | Isolated to final layer |

### Instant cached first paint (`getAuthSession` + `use-workspace.ts`)

1. **`getAuthSession` returns `userId` on SSR:** Today `SyncProvider` (`sync-provider.tsx:29-37`) waits for `authClient.getSession()` over the network before opening anything. Extending `getAuthSession` (`lib/auth/get-auth-session.ts`, already run in `__root.tsx` `beforeLoad`) to return `{ token, userId }` lets `SyncProvider` and `useWorkspaceBySlug` key the replica and hint on the very first client render with zero extra auth round-trip.
2. **`useWorkspaceBySlug` SWR hint:** Caches `{ [slug]: { workspaceId, memberId } }` in `localStorage` under `rumik.wsHint:v1:${deploymentUrl}|${userId}` (cleared on sign-out and workspace revocation). While `listMyWorkspaces` is `undefined`, returns `{ status: "ready", workspaceId, role: "member" }` (**never** caching `isAdmin: true`, so a demoted admin never opens live queries for non-warm teams before live confirmation!). Once `listMyWorkspaces` resolves, real `role` applies and any missing slug triggers `WorkspaceLayout`'s existing redirect + OPFS wipe.
3. **`useTeamByKey` replica fallback:** While `listTeams` is `undefined`, reads `teams` (`ws` scope), derives `isMember` from `useWarmScope(scopeKey.team(team.id))` (`access_state.scopes`), and derives `myRole` from `useReplicaRows("teamMembers", { scopeKey: scopeKey.team(team.id) })` matching `memberId` from the `user:<memberId>` warm scope (so `team/$teamKey/settings.tsx` gets accurate permissions). Live `listTeams` overrides as soon as it arrives.
4. `ReplicaTeam` (`team-issues.tsx`) already reads issues, statuses, labels, projects, members, and workspaces via `useReplicaRows` — zero edits to `team-issues.tsx` in Layers 1–4.

---

## 7. Layer-by-layer build contracts

### Layer 1 — Spike (`/dev/sqlite`) — 🔴 High (de-risking gate)

Every later layer depends on this spike passing in **Chrome, Firefox, and Safari** on a dev deploy:

- Add pinned `@sqlite.org/sqlite-wasm` (Apache-2.0, zero `postinstall`).
- Update `vite.config.ts` (`optimizeDeps.exclude`, `worker.format: "es"`) and `public/_headers` (`/assets/*` immutable caching).
- Add dev-only `/dev/sqlite` (`beforeLoad` throws `notFound()` in `PROD`; lazy-loaded behind `import.meta.env.DEV`; SSR guarded with `import.meta.env.SSR`).
- Self-test inside Dedicated Worker acquiring a Web Lock before loading WASM + `opfs-sahpool`:
  1. Test nested `/rumik-replicas/...` vs flat directory paths across Chrome, Firefox, Safari; record which works everywhere.
  2. Create desktop v1 schema (`rows`, `issue_search` FTS5 `unicode61 remove_diacritics 2`, `issue_search_ids`), set `PRAGMA journal_mode = TRUNCATE; PRAGMA synchronous = FULL; PRAGMA auto_vacuum = INCREMENTAL;`.
  3. Insert 500 synthetic issues with diacritics, verify `json_valid`, run FTS5 prefix search, reload page, verify persistence from OPFS, test `pauseVfs()`/`removeVfs()`.
  4. Verify fallback in Private Browsing (Safari Private, Firefox Private, Chrome Incognito) and via simulated OPFS error.
  5. Confirm minimum Safari version, Chrome background-tab Web Lock behavior, `dist/server` has 0 sqlite-wasm bytes, and `@sqlite.org/sqlite-wasm` loads in Vitest Node (`:memory:`).
- **Exit gate:** If `opfs-sahpool` hits an unfixable Safari/Firefox bug, test `wa-sqlite` `OPFSCoopSyncVFS` in the same spike before committing Layer 2.

### Layer 2 — Core SQLite WASM `ILocalStore` — 🟡 Medium

- Move desktop v1 DDL into `packages/domain/src/sync/replica-v1.sql` (`schema.rs` uses `include_str!`; run `bun run verify:rust`).
- Move `titleWords` into `@rumik/domain/sync`; re-export from `@rumik/application/sync`; delete duplicate fold in `MemoryLocalStore`.
- Implement `SqliteReplicaCore` in `packages/infra-sync/src/web-sqlite/` (subpath `./web-sqlite` in `package.json`, `publishConfig.exports`, `tsdown.config.ts`):
  - `refuseNewer` + transactional migrations + out-of-band `CREATE TABLE IF NOT EXISTS body_lru`.
  - Full `ILocalStore` with FTS5 title search (`title:"<word>"*`), `TRUNCATE`/`FULL`/`auto_vacuum=INCREMENTAL`, passive `body_lru` eviction (100 bodies / 20 MiB, preserving `child_heads`), `SQLITE_FULL` body drop + `incremental_vacuum`.
- Run `runLocalStoreContract`, `titleWords.fixture.json`, migration/NewerSchema tests, `body_lru` eviction tests, and build-N -> build-(N+1) `syncSchema` backfill tests against real `@sqlite.org/sqlite-wasm` (`:memory:`) in Vitest Node (`bun run verify`).

### Layer 3 — Multi-tab coordination — 🔴 High

- In `packages/infra-sync/src/web-sqlite/`: versioned RPC protocol (`protocolVersion: 1`), `RemoteSqliteLocalStore`, `WorkerSqliteLocalStore`, coalesced table-scoped `store-changed` events.
- In `apps/fullstack-fn-and-convex/src/lib/sync/`: `sqlite.worker.ts` (worker-held Web Lock + lazy WASM import) and `web-sqlite-coordinator.ts`:
  - Leader runs `engine.start()`, heartbeats every 2 s, notifies local reader on follower writes, releases lock immediately on `NewerSchemaError` or `pagehide` (`worker.terminate()`).
  - Followers run unstarted `createSyncEngine` over `RemoteSqliteLocalStore`, wait for `leader-ready`, retry in-flight RPCs idempotently by `operationId` on `LEADER_CHANGED`, degrade to `MemoryLocalStore` after 3 missed heartbeats (migrating queued items on later promotion).
  - Lock-guarded cross-tab sign-out wipe (`retired` marker, dual channels `rumik-sqlite-auth:${userHash}` + `rumik-outbox-sign-out`, per-workspace lock acquisition before OPFS delete).
- Full unit test suite with injected `LockManagerLike` and fake `BroadcastChannel` covering crash, slow batch (no false fallback), stale deploy, offline follower write visible in leader, and cross-tab sign-out.

### Layer 4 — Web seam integration, SWR hints, legacy migration — 🟡 Medium

- Extend `getAuthSession` (`lib/auth/get-auth-session.ts`) to return `userId` during SSR.
- Wire `WebSqliteCoordinator` into `open-web-replica.ts` and `sync-provider.tsx` with automatic fallback to `MemoryLocalStore` (initial + mid-session outbox rescue), `MEMBER_REVOKED` workspace wipe, `SQLITE_CORRUPT`/`NOTADB` rescue + reset, and silent non-Firefox `navigator.storage.persist()`.
- Add `migrateLegacyIdbOutbox` holding legacy `rumik-outbox:*` Web Lock across read -> SQLite commit -> IDB delete (tested with `fake-indexeddb`).
- Add SWR hints to `use-workspace.ts` (`useWorkspaceBySlug` without caching `isAdmin: true`; `useTeamByKey` deriving `isMember` from `useWarmScope` and `myRole` from `teamMembers`).

### Layer 5 — Fold NIW2-960 + cleanup + docs — 🟢 Low

- Extract `useReplicaDraft` into `@rumik/sync-react` (shared by desktop `useDesktopDraft` and web `use-draft.ts`).
- Wire `use-draft.ts`, `team-issues.tsx`, and `workspace-sidebar.tsx` to read/write private drafts from the replica (closing NIW2-960).
- Remove unused `IndexedDbLocalStore` runtime fallback (retain only minimal `migrateLegacyIdbOutbox`).
- Fold surviving decisions into `docs/features/scoped-sync.md` (updating all three reopened entries in place) and delete this spec.

---

## 8. Recorded decisions touched

This design reopens and will rewrite in place (in Layer 5) three recorded decisions in `docs/features/scoped-sync.md` (and resolves one follow-up in `docs/features/desktop-tauri.md`):

1. **`docs/features/scoped-sync.md:110` — "The web persists only its outbox, the rejected list and the optimistic rows of queued writes, in IndexedDB; rows bootstrap again on every load"**
   - _Recorded `Reopen when`:_ "a member needs to read the web replica offline after a reload."
   - _Reopen basis:_ Owner directed (NIW2-966) instant stale-while-revalidate reloads and desktop-parity FTS5 on web via SQLite WASM + OPFS, rejecting an IndexedDB replica.
2. **`docs/features/scoped-sync.md:111` — "Each web tab owns its outbox under a tab id held by a Web Lock... _Rejected:_ a leader tab running the only engine (followers would need a message channel for every read)"**
   - _Recorded `Reopen when`:_ "a browser without Web Locks must be supported." (_Signal not met; explicitly reversed._)
   - _Why the reversal is now justified:_ `opfs-sahpool` allows only one active handle pool per OPFS directory, so multiple tabs cannot each run independent SQLite writers. Running one leader `SyncEngine` + worker eliminates duplicate `watchHeads` subscriptions and outbox contention, while `ReplicaReader` caching + coalesced table-scoped invalidations keep `BroadcastChannel` RPC traffic small (and Layer 1's exit gate allows `wa-sqlite` `OPFSCoopSyncVFS` if needed).
3. **`docs/features/scoped-sync.md:112` — "The web is reliable, not offline"**
   - _Recorded `Reopen when`:_ "members need the web itself offline; GitHub #43."
   - _Clarification:_ The web remains online-gated for initial page load/auth (no service worker yet), while warm reloads now paint cached scopes immediately from OPFS and revalidate against Convex.
4. **`docs/features/scoped-sync.md:98` — "`MemoryLocalStore` repeats the title fold instead of importing it"**
   - _Recorded `Reopen when`:_ "a third store needs the fold." (_Signal met._)
   - _Update:_ `WebSqliteLocalStore` is the third store; `titleWords` moves to `@rumik/domain`.
5. **`docs/features/desktop-tauri.md:83` — "moving the web drafts onto the replica [is] follow-up work (NIW2-960)"**
   - _Update:_ Resolved in Layer 5 via shared `useReplicaDraft` in `@rumik/sync-react`.
