# Audit brief — Rumik (rumik-workspace) Pre-Implementation Architecture & Decision Map

**Repo** `niway-dev/rumik-workspace` (`/home/cristian/Documents/Workspace/Personal/rumik-workspace`) · **Branch** `main` · **Generated** 2026-12-08 · **Imported into the repo** 2026-12-09  
**Check** `not run` — pure architecture/documentation workspace; zero production code or tests exist yet (`find . -maxdepth 3 -type f` confirmed 30 documentation/visual files; zero runtime or benchmark checks executed).

---

## Intent

> "estamos cerrando poco a poco todos los puntos. los quiero en una lista porque mandaremos a fable a auditarlo asi que necesitamos un mapa claro de las decisiones y documento x decision para que fable lo detalle aun mas. esto acabara siendo construido por sonnet + haiku todas las decisiones dificiles las estamos haciendo aqui"

**What this is actually for:** Produce a tight, contradiction-free architectural package — with **1 dedicated ADR document per major architectural decision** — so a fresh auditor (**Fable**) can:

1. Attack every weak technical seam, hidden failure mode, and unverified assumption in our design _before_ writing code; and
2. Detail the exact schemas, state machines, API/SDK contracts, and Phase 0 spike acceptance criteria so downstream **Sonnet + Haiku** execution workers can build Phases 0–2 without guessing architectural decisions.

**Delivered beyond the literal ask:**

- Created `docs/design/rumik-design-system-and-dashboard-prompt.md` (Claude Design + Nano Banana prompts) and `docs/visuals/sync-and-drafts-flow.html` — explicitly requested in prior turns of this same design session.
- Preserved raw historical Oct–Dec 2026 conversation notes under `notes/01..03` alongside the canonical `docs/01..11` bundle so nothing was lost.

---

## State

This brief now lives in the `rumik-workspace` repository (`/home/cristian/Documents/Workspace/Personal/rumik-workspace`, branch `main`), initialized on 2026-12-09 from `niway-dev/monorepo-template` (Fullstack + Convex, TanStack Start, StyleX, Tauri v2 desktop). The repository contains only the template's starter apps and packages; none of the Rumik architecture below is implemented yet, and no cloud deployments exist. All claims about Convex runtime behavior, TanStack DB SQLite/OPFS limits, Better Auth self-hosted compatibility, and Log Stream egress overhead are **web-researched only** — none have been executed in a live benchmark yet (that is explicitly Phase 0).

---

## Decision-to-Document Map (1-to-1 Architecture Index)

| #     | Architectural Area                                                                                                                                                           | Dedicated Document                                                                                                 | Owner                                                             | Status                                                               | What Fable Should Do                                                                                                                                                                             |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **0** | Repo-wide invariants (living memory)                                                                                                                                         | `docs/architecture.md`                                                                                             | user + agent                                                      | settled                                                              | Check for internal contradictions across ADRs 0001–0008.                                                                                                                                         |
| **1** | Logical IDs (`UUIDv7`), `workspaceSeq`, `headRev`, oplog & tombstones                                                                                                        | `docs/adr/0001-logical-ids-and-operation-model.md`                                                                 | agent (approved by user)                                          | open (detailing)                                                     | Attack `workspaceSeq` OCC write contention; specify exact Convex tables, indexes, and idempotency window.                                                                                        |
| **2** | Tiered Sync (HOT/WARM/COLD), TanStack DB SQLite/OPFS + `offline-transactions`, Version-Hinted Adaptive (`150 ms`), Yjs on open docs                                          | `docs/adr/0002-tiered-local-first-sync-over-convex.md`                                                             | user (stack + UX) / agent (protocol)                              | **stack & 150ms UX: settled** · protocol details: open               | Attack the boundary between `@tanstack/convex-db-collection`, `@tanstack/offline-transactions`, and Tiptap/Yjs; detail exact sync/reconciliation state machine and `LocalStore` interface.       |
| **3** | Confluence-style private drafts & AI agent changesets (`ownerId` overlay + `Publish`)                                                                                        | `docs/adr/0003-confluence-style-private-drafts-and-changesets.md`                                                  | user (model) / agent (publish protocol)                           | **Confluence privacy model: settled** · batch publish protocol: open | Attack draft overlay query cost, live-drift conflict UX (`baseRev < headRev`), and partial failure handling in multi-chunk `Publish`.                                                            |
| **4** | Shared `@rumik/core` SDK, CLI (`bun:sqlite` + Reylo), MCP, Claim Leases & Playbooks                                                                                          | `docs/adr/0004-shared-core-sdk-cli-mcp-and-playbooks.md`                                                           | user (SDK + CLI/MCP + Reylo) / agent (leases)                     | **SDK/CLI/MCP/Reylo: settled** · exact schemas & leases: open        | Detail exact `@rumik/core` package boundaries, CLI JSON contract, MCP tool schemas, lease renewal/expiry rules, and prompt-injection defenses.                                                   |
| **5** | Decentralized Auth (`@convex-dev/better-auth` local per deployment, Google/Okta/OIDC/SAML, API keys, Device Flow, Threadbear-style BYOC)                                     | `docs/adr/0005-decentralized-auth-better-auth-and-byoc.md`                                                         | user (no central DB, Better Auth + Okta/Google) / agent (plugins) | **decentralized auth: settled** · self-hosted plugin matrix: open    | Attack `@convex-dev/better-auth` + `@better-auth/sso` + Device Flow inside Convex self-hosted Docker and Tauri v2 custom schemes (`rumik://` / `tauri://`).                                      |
| **6** | Zero-Write Metering (Convex Log Streams), Bridge Multi-Tenancy & Tenant Migration (`routingEpoch`)                                                                           | `docs/adr/0006-zero-write-amplification-metering-and-tenancy.md`                                                   | user (metering in MVP) / agent (Log Streams + cutover)            | open (validate + detail)                                             | Attack Log Stream correlation accuracy (especially reactive query re-runs vs. caller `workspaceId`), egress overhead, and migration freeze/cutover edge cases.                                   |
| **7** | License (**MIT** Core + Managed Cloud / Managed BYOC / optional `ee/`)                                                                                                       | `docs/adr/0007-open-source-license-and-commercial-boundary.md`                                                     | **user**                                                          | **settled**                                                          | Do not overturn MIT; flag any packaging/boundary traps (e.g., keeping `ee/` cleanly decoupled so MIT repo never imports commercial code, and documenting Convex backend's `FSL-1.1-Apache-2.0`). |
| **8** | Frontend (`React 19` + `TanStack Start` SSR/SPA), Styling (`StyleX` + `Base UI` / `stylexui.dev`), Shell (`Tauri v2` Rust + `sqlx`), Editor (`Tiptap + Yjs`), SQLite Drivers | `docs/adr/0008-frontend-desktop-mobile-editor-and-sqlite-drivers.md`                                               | **user**                                                          | **settled**                                                          | Attack TanStack Start SPA inside Tauri v2 (`tauri://` routing, auth cookies/tokens), COOP/COEP headers for Web OPFS, and `@stylexjs/unplugin` + TanStack Start build integration.                |
| **9** | Master Spec, Phased Validation Plan (Phase 0→4) & Acceptance Criteria (`AC1`–`AC10`)                                                                                         | `docs/specs/2026-12-08-open-linear-architecture-design.md` & `docs/plans/2026-12-08-validation-and-mvp-roadmap.md` | agent                                                             | open                                                                 | Tighten `AC1`–`AC10` and Phase 0 spikes so they translate cleanly into `cs-write-execution-plan` Wave 1/2 issue docs for Sonnet + Haiku.                                                         |

---

## What Changed (Consequential)

All 30 files in this workspace were authored or organized in this planning session to establish the baseline architecture:

- **Consequential additions:** `docs/architecture.md`, `docs/adr/0001`–`0008`, `docs/specs/2026-12-08-open-linear-architecture-design.md`, `docs/specs/2026-12-08-layered-stack-and-tools.md`, `docs/specs/2026-12-08-brand-and-design-system.md`, `docs/design/rumik-design-system-and-dashboard-prompt.md`, `docs/plans/2026-12-08-validation-and-mvp-roadmap.md`, `docs/visuals/sync-and-drafts-flow.html`, and updated `docs/11-decisions-and-open-questions.md` + `README.md`.
- **Incidental:** `14` baseline context files imported verbatim into `AGENTS.md`, `docs/01`–`10`, and `notes/01`–`03`.

---

## Decisions Summary (Owner & Settled vs. Open)

| Decision                                                                                                                                                                                                                   | Alternative Rejected                                                                 | Why                                                                                                                                             | Owner | Status      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ----------- |
| **MIT License** on entire open-source core + Managed Cloud / Managed BYOC / optional `ee/`                                                                                                                                 | Fair Source / AGPL-3.0 / Apache-2.0                                                  | Deliberate growth bet (Threadbear / T3 Code playbook): zero friction for forks, sponsors, and Convex co-marketing.                              | user  | **settled** |
| **Convex** as primary Data Plane (BYOC + self-hosted Docker + Managed)                                                                                                                                                     | Cloudflare Workers + Durable Objects                                                 | 1-click OAuth BYOC, reactive queries, storage, cron, and log streams without complex user infra setup.                                          | user  | **settled** |
| **TanStack Start** (Web SSR + Tauri v2 SPA mode) + **React 19**                                                                                                                                                            | Vite-only / Next.js                                                                  | User preference + native fit with TanStack Router/Query/DB + 95% shared Web/Desktop/Mobile codebase.                                            | user  | **settled** |
| **StyleX + Base UI (`stylexui.dev`)** as sole app styling system                                                                                                                                                           | Tailwind in app / ObsidianUI Tailwind directly                                       | Zero-runtime atomic CSS, compile-time type safety for AI workers, CSS vars for Obsidian-like themes.                                            | user  | **settled** |
| **Tauri v2** (Rust + `tauri-plugin-sql` `sqlx`) for Desktop & Mobile                                                                                                                                                       | Electron / GPUI / GPUIX for MVP                                                      | Far lower RAM than Electron; avoids 6–12 month GPUI block-editor rewrite and dual-UI maintenance.                                               | user  | **settled** |
| **TanStack DB stack** (`@tanstack/db`, `@tanstack/convex-db-collection`, `@tanstack/browser-db-sqlite-persistence`, `@tanstack/offline-transactions`) behind `@rumik/core` `LocalStore` + **Yjs** only on open Tiptap docs | `@trestleinc/replicate` across all tables / building custom sync engine from scratch | Official TanStack persistence/outbox + Web Locks leader election; avoids CRDT bloat on 100k structured tickets while keeping adapter swappable. | user  | **settled** |
| **Version-Hinted Adaptive** (`0 ms` if fresh; max `150 ms` wait if stale & online; `0 ms` offline fallback)                                                                                                                | Pure SWR (visual 3→5 jump) / Blocking Network-First                                  | Zero visual jump on normal networks, zero offline blocking, zero background subscription on closed docs.                                        | user  | **settled** |
| **Confluence-style Private Drafts** (`ownerId` server-backed overlay, invisible until `Publish`)                                                                                                                           | Device-local-only drafts / forcing Publish on every live edit                        | Allows agents on Mac mini / CLI to draft batches reviewed & published from user's web/mobile UI.                                                | user  | **settled** |
| **Decentralized Auth via `@convex-dev/better-auth`** inside each deployment (Google, Okta/OIDC/SAML, API keys, Device Flow)                                                                                                | Central Niway user DB / Clerk lock-in                                                | True data/identity ownership per deployment; cleanly isolates personal vs. corporate workspaces.                                                | user  | **settled** |
| **Reylo + `bun:sqlite`** as default CLI SQL layer                                                                                                                                                                          | Raw untyped SQL strings / heavy ORM in CLI                                           | Compile-time SQL type inference and production driver pruning for CLI cache & FTS5 search.                                                      | user  | **settled** |
| **Open formats & BYO-AI interoperability** (`.md`, `.json`, `.sqlite` + CLI `rumik`, MCP & APIs)                                                                                                                           | Proprietary cloud-only context silo requiring vendor APIs / corporate consortia      | Any AI (Claude, Codex, Gemini, Cursor, local models, scripts) reads/drafts directly without vendor lock-in or per-call API tollbooths.          | user  | **settled** |
| **Brand & Repo (`Rumik` / `rumik-workspace` · `rumik.*`)**                                                                                                                                                                 | `Open Linear` / `Away`                                                               | Grounded in Cusco's 12-Angled Stone (`Rumi` + `K'uchu`); `rumik.dev` targets devs/OSS/BYOC, `rumik.app` targets Managed Cloud.                  | user  | **settled** |
| **No complex Notion relational databases** in MVP editor                                                                                                                                                                   | Full Notion database parity                                                          | Focus on Obsidian Markdown + Frontmatter Properties + clean `/` blocks first.                                                                   | user  | **settled** |
| `workspaceSeq` granularity vs. `projectSeq`                                                                                                                                                                                | Sharded per-entity seq                                                               | Simplicity vs. Convex OCC write contention under 50+ concurrent agents.                                                                         | agent | **open**    |
| Multi-chunk `Publish` protocol for changesets > Convex mutation limit                                                                                                                                                      | Single-mutation hard cap                                                             | Need exact resumable/compensating protocol and hard size cap.                                                                                   | agent | **open**    |
| Convex Log Streams correlation for reactive query re-runs                                                                                                                                                                  | Per-query DB counter writes                                                          | Zero write amplification, but needs exact proof of how reactive re-executions attribute to `workspaceId` and exact egress cost.                 | agent | **open**    |
| Exact `LocalStore` interface & `@tanstack/convex-db-collection` vs. Tauri `sqlx` bridging                                                                                                                                  | Direct coupling to browser OPFS only                                                 | Must specify how Web (`wa-sqlite` OPFS) and Tauri (`tauri-plugin-sql` IPC) plug into the exact same TanStack DB persistence layer.              | agent | **open**    |

---

## Evidence and Gaps

**Verified (by web search on 2026-12-08, not yet executed in code):**

- `@tanstack/db`, `@tanstack/browser-db-sqlite-persistence` (`wa-sqlite` + OPFS + Web Locks + BroadcastChannel), `@tanstack/offline-transactions` (Leader Election + idempotent outbox), and `@tanstack/convex-db-collection` exist as documented packages.
- `@convex-dev/better-auth` exists as an official Convex component; Better Auth provides `@better-auth/sso` (OIDC/SAML/Okta), `@better-auth/api-key`, and Device Authorization Grant.
- Convex Log Streams emit JSON `function_execution` events containing `database_io_read_bytes`, `database_io_write_bytes`, `execution_time_ms`, `action_memory_used_mb`, file reads, and network egress on Pro+.
- Convex OAuth 2.0 Platform APIs provide team-scoped and deployment-scoped tokens; Convex self-hosted Docker backend is licensed under `FSL-1.1-Apache-2.0`.
- `mikecann/threadbear` uses MIT + `./threadbear setup` to provision directly into a user's personal Convex account.
- StyleX (`@stylexjs/unplugin`), Base UI (`@base-ui-components/react`), `stylexui.dev`, and Reylo (`colinhacks/reylo` with `bun:sqlite` + driver pruning) exist and are actively maintained.

**Carried over, unchecked (MUST validate in Phase 0 — do not treat as proven):**

- Synthetic 1,000-user Convex cost scenarios in `docs/08-pricing-and-unit-economics.md` (exclude auth compute, action compute, log stream egress, support, and payment fees).
- Exact current Convex pricing quotas, S256 concurrency ceilings, and single-mutation read/write/doc limits (must re-verify directly against live `docs.convex.dev` during Step 0.5).
- Whether `@tanstack/browser-db-sqlite-persistence` can seamlessly swap its underlying SQLite executor to Tauri's async `tauri-plugin-sql` IPC bridge without serializing/bottlenecking 100k rows.
- Whether `@convex-dev/better-auth` + `@better-auth/sso` + Device Flow all run cleanly inside **Convex self-hosted Docker** (not only Convex Cloud).
- Whether `COOP`/`COEP` headers required for SharedArrayBuffer Web OPFS break OAuth popup flows (Google/Okta/Convex OAuth) in browsers!

---

## Surfaced, Not Caused

- **Repository exists, product code does not:** `niway-dev/rumik-workspace` was initialized from the template on 2026-12-09; the template's CI workflows are present but Rumik-specific implementation is out of scope until Fable's audit is approved.
- **No local checkout of `general-knowledge` hub found in `~`** — out of scope here; hub cross-check skipped.
- **Older narrative files (`docs/01`–`10` and `notes/01`–`03`) still contain earlier hypotheses** (e.g., `08-pricing-and-unit-economics.md` pre-dates the MIT decision and Log Streams metering finding) — intentionally preserved as raw historical input; `docs/architecture.md`, `docs/adr/0001`–`0008`, and `docs/11-decisions-and-open-questions.md` are authoritative.

---

## Where to Attack (Weakest Seams First)

1. **Tauri v2 (`tauri-plugin-sql` async IPC) ↔ TanStack DB SQLite persistence seam (ADR-0002 & ADR-0008):** TanStack DB's `@tanstack/browser-db-sqlite-persistence` targets browser `wa-sqlite`/OPFS in a Web Worker. Does TanStack DB support a clean Tauri `sqlx` SQLite adapter, or will Tauri desktop/mobile end up running browser OPFS inside WKWebView/WebView2 instead (and does WKWebView on iOS/macOS support OPFS reliably)? This is the #1 architectural seam to scrutinize and resolve with exact contract code.
2. **COOP/COEP headers vs. OAuth Popups / Embedded Assets on Web (ADR-0002 & ADR-0005):** Enabling `Cross-Origin-Embedder-Policy: require-corp` + `Cross-Origin-Opener-Policy: same-origin` for high-speed `wa-sqlite` SharedArrayBuffer OPFS is notorious for breaking OAuth popups (Google/Okta) and third-party avatar/image embeds. Audit whether OPFS without SharedArrayBuffer (e.g. `OPFS SyncAccessHandle` in a dedicated worker, which does _not_ require COOP/COEP) or redirect-only OAuth avoids this trap cleanly.
3. **Convex Log Streams Attribution for Reactive Subscriptions (ADR-0006):** When a reactive query re-executes automatically on data change, does every `function_execution` event reliably pair with our structured `console.log` tag via `request_id`, AND what happens when a query throws early before logging or when Convex caches/batches execution? Also audit whether emitting a `console.log` per query call creates unacceptable Log Stream egress cost at 100M calls/month.
4. **`@tanstack/convex-db-collection` vs. Custom Incremental Cursor Feed (`workspaceSeq > lastSeq`) (ADR-0001 & ADR-0002):** Standard `@tanstack/convex-db-collection` subscribes to a Convex query returning matching rows. If a workspace has 50,000 issues, subscribing to a full-table query will blow Convex DB I/O on every single edit! Audit how TanStack DB collections combine with a **bounded incremental delta feed (`workspaceSeq > cursor`) + persisted SQLite cache** so Convex only reads changed rows, not the whole table.
5. **Confluence Private Draft Overlay + Live Drift + Non-Atomic Large `Publish` (ADR-0003):** Specifying how a client overlays a private `Changeset` on top of TanStack DB live collections cleanly (without duplicating every query), what happens when a user clicks `Publish` on 300 ops exceeding Convex's single-transaction write limit, and how partial-chunk failures avoid leaving a workspace half-published.
6. **`workspaceSeq` Single-Document Write Contention in Convex (ADR-0001):** Incrementing one `workspaceSeq` counter doc on every mutation in a workspace creates an OCC contention bottleneck under concurrent agents + humans. Attack whether sequencing should be per-project (`projectSeq`), sharded, or derived from Convex's internal `_creationTime` + sequence batching.
7. **`@convex-dev/better-auth` inside Self-Hosted Convex Docker & Tauri v2 Custom Protocols (ADR-0005 & ADR-0008):** Verify cookie handling (`SameSite`, `Secure`, `tauri://localhost` origin) when a Tauri Desktop/Mobile app authenticates against a remote `https://<user>.convex.site` Better Auth endpoint — cookies often fail cross-origin in WKWebView, meaning Tauri may need bearer/device tokens in OS Keychain rather than cookies!
8. **Tiptap + Yjs Sync Over Convex Without Excessive Writes (ADR-0002 & ADR-0008):** Pushing every keystroke Yjs delta as a Convex mutation will burn calls/I/O fast. Specify exact debouncing, snapshot compaction, and how Yjs integrates with **Confluence Private Drafts** on a document (a published Yjs doc vs. an unpublished private Yjs draft branch!).

_These 8 items are starting points, not the boundary. Find every additional gap that would cause Sonnet + Haiku workers to stall, hallucinate contracts, or build broken foundations._

---

## Reference Material

- Invariants: `docs/architecture.md`
- Master Spec: `docs/specs/2026-12-08-open-linear-architecture-design.md`
- Layered Stack & Tools (Mermaid): `docs/specs/2026-12-08-layered-stack-and-tools.md`
- Phased Validation Plan: `docs/plans/2026-12-08-validation-and-mvp-roadmap.md`
- Decisions Log: `docs/11-decisions-and-open-questions.md`
- Design System Brief: `docs/design/rumik-design-system-and-dashboard-prompt.md`
- ADRs: `docs/adr/0001-*.md` through `docs/adr/0008-*.md`
- Baseline Context & Historical Notes: `AGENTS.md`, `docs/01-*.md`–`docs/10-*.md`, `notes/01-*.md`–`notes/03-*.md`

---

## Dispatch Prompt for Fable

```text
Audit the pre-implementation architecture described in /home/cristian/Documents/Workspace/Personal/rumik-workspace/docs/audits/rumik-architecture-audit-brief.md, reading docs/architecture.md, docs/adr/0001 through 0008, docs/specs/2026-12-08-open-linear-architecture-design.md, and docs/plans/2026-12-08-validation-and-mvp-roadmap.md in /home/cristian/Documents/Workspace/Personal/rumik-workspace.

Your job has two parts:
1. ATTACK: Find every architectural flaw, hidden integration seam, Convex/SQLite/auth/sync edge case, and ambiguity that would break in production or cause downstream Sonnet + Haiku workers to guess. Treat the "Where to attack" list as a starting set, not the boundary.
2. DETAIL FOR EXECUTION: For every finding and open seam (especially the 8 weak points), propose exact, unambiguous contracts (Convex schema tables/indexes, @rumik/core TypeScript interfaces, LocalStore/TanStack DB delta-sync protocol, Yjs + Private Draft doc branching, Tauri v2 auth token flow, and Phase 0 spike pass/fail thresholds) ready to freeze into ADRs and a Sonnet + Haiku execution plan.

Out of bounds: decisions marked Owner=user and Status=settled in the brief (MIT license, Convex Data Plane, TanStack Start SSR/SPA, StyleX + Base UI, Tauri v2 over Electron/GPUI, TanStack DB stack + Yjs only on open docs, Version-Hinted Adaptive 150ms, Confluence private drafts, decentralized @convex-dev/better-auth, Reylo + bun:sqlite in CLI, no Notion relational DBs in MVP) — flag real engineering consequences or mitigations, but do NOT propose reversing those choices. Items under "Surfaced, not caused" are pre-existing; do not report them as defects.

Report findings ranked by severity (Critical / High / Medium), citing exact file and line numbers and the concrete failure each would cause, followed by your recommended contract upgrades per ADR (0001–0008). Do not restate the brief.
```
