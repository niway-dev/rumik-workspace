# ADR-0002: Tiered Local-First Sync Over Convex

- **Status:** proposed (2026-12-08 — 90% ready for Fable review). Amendment pending implementation: [one scope per row](0009-one-scope-per-row-drives-permissions-and-sync.md) filters the metadata feed by scope, with a cursor per scope, exit and enter events and an access version.
- **Decides:** How clients achieve instant UX and offline persistence on top of Convex without exploding reactive subscription fanout and I/O costs.

## Context

Convex provides strong real-time reactive queries, not a full offline persistent database. Subscribing every connected client to every document in a large workspace causes unacceptable Convex function calls and database I/O fanout (e.g., 1,000 users subscribed to 500 technical documents nobody is currently reading). At the same time, users expect active boards (Kanban/list) to update live, local search/filtering to feel instant, and cached documents to open without blocking when offline or switching views.

## Decision

Adopt a **3-tier subscription and caching architecture** separating structured issue metadata from heavy long-form documents:

1. **Tier 1 — HOT (Active Board / Project Metadata Feed):**
   - Only the currently open project/view holds a live Convex subscription to an incremental metadata feed (`workspaceSeq > lastSeq`, capped/paginated) containing compact issue/doc headers (`logicalId`, `key`, `title`, `statusId`, `priority`, `assigneeIds`, `headRev`, `updatedAt`, `deletedAt`).
   - Result: Kanban status movements appear live across the team with minimal byte payload (~80–150 B/item).
2. **Tier 2 — WARM (Persistent Local Store + Outbox):**
   - Local storage adapter behind a single TypeScript interface (`LocalStore`): **SQLite via OPFS** (or IndexedDB fallback) on Web; **native SQLite** (`op-sqlite` / `bun:sqlite`) on Desktop, Mobile, and CLI.
   - All filtering, sorting, view switching, and local search execute against the local store (0 Convex calls).
   - Optimistic local writes persist to an append-only local **outbox** before UI confirmation and drain idempotently via `operationId` when online.
3. **Tier 3 — COLD (On-Demand Heavy Documents & Comment Threads with Version-Hinted SWR):**
   - Long-form technical docs, issue descriptions, and comment threads hold **zero active subscriptions while closed**.
   - When the user opens `doc:1` (cached locally at `localRev = 3`, while the lightweight HOT index reports `headRev = 5`):
     - If `localRev === headRev`: render immediately at 0 ms with zero fetch; attach a scoped live subscription only while the doc remains open.
     - If `localRev < headRev` and online: use **Version-Hinted Adaptive** (because the HOT index already warned us `localRev < headRev`, wait at most **150 ms** for Convex to deliver `rev=5` so the user sees 5 items directly with **zero visual jump** on normal networks; if offline or > 150 ms slow network, immediately render cached `rev=3` + discreet `Syncing…` badge and hydrate when network completes).
     - If offline: render `rev=3` at 0 ms; local edits queue in outbox with `baseRev=3` and reconcile on reconnect.
   - Closing the document triggers automatic `unsubscribe()` (after a short ~15 s grace window for fast back/forward navigation).
4. **Conflict Semantics by Data Type:**
   - **Structured issue fields** (status, priority, assignee, labels): field-level merge for independent fields; explicit conflict prompt (or policy) only when two actors modify the exact same field from a stale `baseRev`.
   - **Collaborative rich text / lists** (specs, doc bodies): evaluate **Yjs CRDT** scoped _only_ to rich-text/list document bodies so offline list additions (e.g., server 3→5 items + offline +1 item) converge cleanly to 6 items without overwriting.
5. **Primary Local-First Engine (Locked Direction — Validated in Phase 0 Spike):**
   - **Structured data (boards, issues, projects, drafts, outbox):** Official **TanStack DB stack** — `@tanstack/db` + `@tanstack/convex-db-collection` + `@tanstack/browser-db-sqlite-persistence` (`wa-sqlite` + OPFS with Web Locks & BroadcastChannel multi-tab leader election) + `@tanstack/offline-transactions` (durable outbox with idempotency keys) — encapsulated behind `@rumik/core`'s `LocalStore` interface so we can swap or optimize any adapter without touching UI/CLI/MCP/Convex.
   - **Rich collaborative docs/specs (COLD tier):** **Tiptap (ProseMirror) + Yjs** scoped strictly to open document bodies (avoiding Yjs binary bloat across 100k structured tickets).
   - **Runtime SQLite drivers:** Web = `wa-sqlite` (OPFS) via TanStack persistence (note: configure COOP/COEP headers for SharedArrayBuffer mode or fallback); Tauri v2 Desktop/Mobile = native Rust `tauri-plugin-sql` (`sqlx`); CLI/MCP = native `bun:sqlite` (with optional `reylo` only if raw `.sql` / FTS5 queries are written directly in CLI/search modules).
   - **Replicate (`@trestleinc/replicate`):** Evaluated in Phase 0 only as a secondary reference/benchmark, since it wraps TanStack DB in Yjs CRDTs across all tables and is less mature than going directly on official TanStack DB + targeted Yjs for docs.

## Alternatives Rejected

- **Global workspace Convex subscriptions for all bodies:** Unbounded reactive fanout and DB I/O costs at 1,000+ users.
- **Remote-first (no local cache):** Every view switch, filter, and search hits Convex; breaks offline and hurts Linear-class responsiveness.
- **Full CRDT for every relational table from day 1:** Increases payload/storage footprint and complicates server-side invariants (e.g., valid workflow transitions, dependency cycles, RBAC checks).

## Consequences

- Requires disciplined separation between lightweight entity headers (synced in HOT feed) and heavy entity bodies (synced COLD on demand).
- Delivers both instant Linear-like UX and bounded Convex unit economics.
- Requires Phase 0 chaos tests (kill mid-sync, prolonged offline, duplicate outbox delivery, permission revocation while offline).

## Non-goals

- Supporting multi-user sub-50ms cursor presence across 500 unopen documents simultaneously.

## Reopen Condition

Reopen if Phase 0 benchmarks show `@trestleinc/replicate` handles 100k structured issues within target I/O, storage, and mobile memory budgets without custom sync code.
