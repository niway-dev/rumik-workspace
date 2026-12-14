# Sonnet-Ready Execution Plan: Open Tabular & Spreadsheet Artifacts (`.csv` / `.xlsx`)

- **Date:** 2026-12-12 (rebased against `main` `b97d815` on 2026-12-14)
- **Design spec:** [2026-12-12-tabular-artifacts-design.md](2026-12-12-tabular-artifacts-design.md)
- **Target audience:** Autonomous implementation agents (**Sonnet**) executing one atomic Unit / PR at a time without architectural guesswork.
- **Synthesized from:** Independent architecture & implementation blueprints by **Claude (`claude-opus-5-5`)** and **Codex (`gpt-6.2-sol`)**, aligned to the shipped `main` architecture (Layers 0–4, Layer 7 docs bank + desktop `.md` mirror, Layer 8a agents server).

---

## 0. Mandatory Pre-Flight & Repo Guardrails (Read Before Unit 1)

### Unit 0 — Branch & Baseline Verification

1. **Always branch from up-to-date `origin/main` (`b97d815`+).** `main` already ships:
   - `@rumik/domain`, `@rumik/application`, `@rumik/infra-sync`, `@rumik/markdown`, `@rumik/sync-react`, `@rumik/web-ui`
   - `packages/convex-api/convex/` with scoped sync (`scopeKey`), private `changesets.ts`, `lib/guard.ts`, `lib/policy.ts`, `lib/functionClasses.ts`, `lib/agentRoutes.ts`, `http.ts`
   - `apps/desktop-tauri/src-tauri/` with SQLite replica, desktop `.md` mirror (`mirror.rs`), and `tauri-specta` bindings
2. Inspect `packages/convex-api/convex/schema.ts`, `convex/lib/guard.ts`, `convex/lib/policy.ts`, `convex/lib/functionClasses.ts`, `convex/lib/agentRoutes.ts`, and `convex/changesets.ts` before writing Unit 4 so every new table, route, and mutation reuses the shipped primitives verbatim.

### Non-Negotiable Repo Rules (`CLAUDE.md` & `docs/architecture.md`)

- **Strict Hexagonal imports:** `domain <- application <- infra-*`; only `apps/*` wire adapters. `domain` imports zero workspace packages; `application` imports only `domain`; `infra-*` never imports `application`.
- **Convex filenames are camelCase ONLY (`[A-Za-z0-9_.]`):** Zero hyphens under `packages/convex-api/convex/`. Enforced by `packages/convex-api/tests/modulePaths.test.ts`.
- **Convex authorization & route tests MUST stay green:**
  - `tests/guardCoverage.test.ts` (every public function guarded or allowlisted)
  - `tests/functionClasses.test.ts` (every public & `model/*` export classified as `governance` or `content`; governance functions call `requireMemberActor` first)
  - `tests/agentRoutes.test.ts` (every `http.getRoutes()` route is Better Auth, an `AGENT_ROUTES` content route, or explicitly verified `GET /artifacts/blob`)
- **NEVER serve private blobs with `ctx.storage.getUrl()`:** Use single-use 60 s download tickets redeemed via `GET /artifacts/blob?t=…`.
- **NEVER add `postinstall` scripts:** WASM/native asset builds must be explicit scripts.
- **StyleX & `@rumik/web-ui`:** Zero Tailwind in the app. Use `@stylexjs/stylex` + `@base-ui/react` + `@tanstack/react-virtual`. Keep both app `postcss.config.cjs` globs covering `packages/web-ui/src/components/**/*.tsx`, `packages/web-ui/src/lib/**/*.stylex.ts`, and `packages/tokens/stylex/*.stylex.ts`. Global rules only inside `@layer reset`. Run `bun run build --filter='@rumik/*'` after editing `web-ui` before running `check-types`.
- **Tauri typed IPC:** After changing any Rust command/event, run `(cd apps/desktop-tauri && bun run bindings)` and commit `apps/desktop-tauri/src/bindings.ts`. Run `(cd apps/desktop-tauri && bun run verify:rust)` on every Rust unit.
- **One definition of green:** Root `bun run verify` must pass at the end of EVERY unit.

---

## Execution Roadmap Overview

| Phase             | Unit        | Scope                                                                                                                                                             | Depends On    |
| ----------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- |
| **Phase 0.7**     | **Unit 1**  | Validation spike (IronCalc Rust/WASM, limits, Convex streaming, real Excel/Calc save capture)                                                                     | Unit 0        |
| **Core**          | **Unit 2**  | `@rumik/domain/artifacts`: Zod schemas, limits, errors, formula/CSV policies, ports                                                                               | Unit 1        |
| **Core**          | **Unit 3**  | Guarded Rust core (`rumik-tabular-core` + `wasm`) & `packages/infra-tabular` (Worker, IronCalc, CSV streamer)                                                     | Unit 2        |
| **Backend**       | **Unit 4**  | Convex storage, uploads, streaming Node inspector, single-use download tickets, HTTP route, GC crons                                                              | Units 2, 3    |
| **Backend**       | **Unit 5**  | Convex `artifacts` manage/feed, private `artifactDrafts`, `publishDraft`, `rollback`, `artifactEditLeases`, `Changeset` atomic integration & `/agent/v1/sheets.*` | Unit 4        |
| **Web UI**        | **Unit 6**  | Virtualized Viewer UI (`SpreadsheetViewer`, `SheetTabBar`, `FormulaInspectorBar`, `CsvTableViewer`) + lazy web route                                              | Units 3, 5    |
| **Review UI**     | **Unit 7**  | Deterministic sparse Diff engine (`packages/application/src/artifacts/diff-workbooks.ts`) + `SpreadsheetDiffView` + Publish/Conflict UX                           | Units 5, 6    |
| **CLI & MCP**     | **Unit 8**  | CLI (`rumik sheet …`) + MCP server tools (`sheet_*`) with output budgets & `contentTrust` (joins Layer 8b)                                                        | Units 3, 5, 7 |
| **Desktop**       | **Unit 9**  | Tauri v2 native Rust `--tabular-worker` engine, profile cache, OS editor detection & safe opener (feature-gated)                                                  | Units 3, 6    |
| **Desktop**       | **Unit 10** | Tauri v2 directory watcher (`notify`), stability proof, SQLite recovery journal, advisory leases & `EditLeaseBanner` + rollout docs                               | Units 7, 9    |
| **Optional v1.5** | **Unit 11** | Surgical OOXML `<c>` patch writer (`infra-tabular`), in-Rumik/MCP `sheet_draft_edit_cells`, and 3-way `rebaseDraft`                                               | Units 8, 10   |

---

## Detailed Unit-by-Unit Specifications

### Unit 1 — Phase 0.7 Validation Spike (Gates Before Product Code)

- **Goal:** Prove IronCalc fidelity, WASM bundle/memory budgets, security preflight speed, Convex HTTP streaming/action limits, and real Excel/LibreOffice save capture before landing product code.
- **Target files (isolated spike workspace):**
  - `spikes/tabular/` (Rust spike crate with `ironcalc = "=0.9.1"`, `ironcalc_base = "=0.9.1"`, WASM build script, benchmark harness, real-file corpus under 200 KiB each saved by Excel 365, LibreOffice Calc, and Google Sheets).
  - `docs/evidence/2026-12-tabular-spike/report.md` (measured numbers, fixture SHA-256s, hardware/OS, pass/fail per gate).
- **Required gates (all must be measured with 1 warm-up + ≥ 20 runs, cold and warm reported separately):**
  1. **Build & License (S1a):**
     - Browser XLSX WASM ≤ **1.1 MiB gzip** (level 9).
     - Unrelated issue-board route JS delta ≤ **5 KiB gzip** and **0** tabular Worker/WASM requests.
     - Opening a CSV triggers **0** XLSX WASM requests.
     - Audit Cargo + npm license tree (100% MIT/Apache-2.0 compatible).
  2. **Formula Fidelity (S1b):**
     - ≥ 20 `.xlsx` fixtures covering ≥ 200 Excel-oracled cells (cross-sheet refs, named ranges, shared formulas, `SUM`/`IF`/`INDEX`/`MATCH`/`XLOOKUP`/`VLOOKUP`/`SUMIFS`, strings, errors, cached vs missing `<v>`, 1900 & 1904 date systems, circular references).
     - **100%** pass on dogfood-mandatory subset; **≥ 95%** pass on full non-volatile corpus (numeric tol `1e-9 × max(1, abs(expected))`, exact string/bool/error match).
     - Identical saved-cell projection between Rust native and WASM.
  3. **Interactive Performance:**
     - 50k-row × 4-col XLSX (10k formulas), 50k-row XLSX with 50k changes, and 256 MiB local CSV with quoted multiline fields.
     - 10 s scroll on 60 Hz machine: median **≥ 58 fps**, p95 frame ≤ 20 ms, **0** main-thread parsing tasks > 50 ms, **≤ 1,500** mounted cell DOM nodes.
     - Warm viewport/diff page p95 ≤ **100 ms**; XLSX first viewport p95 ≤ **2 s**; open+calc ≤ **5 s**; WASM linear memory ≤ **128 MiB**; CSV first viewport p95 ≤ **500 ms** with ≤ **32 MiB** scan/index overhead.
  4. **Security Preflight:**
     - ZIP bomb (300 MiB zeros), header/actual mismatch, 5,001 entries, DTD/XXE, billion laughs, deep XML, `.xlsm` renamed `.xlsx`, DDE formula, `WEBSERVICE` canary (local HTTP listener receives **0** requests). All reject within 2 s with **0** IronCalc import calls.
  5. **Convex Streaming & Testing (S2, S4):**
     - Measure actual HTTP action download streaming ceiling (confirm 12 MiB / 16 MiB), `_storage.sha256` encoding, Node action peak memory on inflated workbook inspection, and whether `convex-test` supports `_storage` + `scheduler` + HTTP actions (or if a local `convex dev` test job is needed).
  6. **Real Save Capture (S3):**
     - 20 sequential distinct saves on LibreOffice Calc (Linux/macOS/Windows) and Excel (macOS/Windows): rename-style saves, in-place writes, lock files (`~$*`, `.~lock.*#`), rapid saves, crash-and-recover. Verify 1 capture per settled save, 0 partial captures, p95 ≤ 2 s with watcher / ≤ 7 s fallback poll.
- **Plan B trigger:** If S1b/performance fails after one bounded tuning pass, record **Plan B** (`ooxml-cached` projection-only viewer showing saved `<v>` + _"Recalculation required"_ badge; native handoff handles recalculation) and proceed to Unit 2. A failed security/auth gate is a hard blocker.
- **Verification:** `bun run spike:tabular` + `cargo test` in `spikes/tabular/` + `report.md` committed.
- **Done when:** All 6 gates have recorded pass/fail evidence, exact cap numbers (12 MiB vs 16 MiB) are locked, and engine mode (`ironcalc` vs Plan B) is chosen.

---

### Unit 2 — Domain Contracts, Limits, Errors, Policies & Ports (`packages/domain`)

- **Goal:** Establish the pure TypeScript/Zod single source of truth shared by Web, Desktop, CLI, MCP, and Convex.
- **Target files (`packages/domain/src/artifacts/`):**
  - `ids.ts`: `logicalIdSchema` (`z.uuid({ version: "v7" })`), `artifactFormatSchema` (`"csv" | "xlsx"`), `sha256HexSchema`, `epochMsSchema`, `colLettersToIndex`, `a1RefSchema` (bounded `A1..XFD1048576`), `a1RangeSchema`, `safeFileNameSchema` (forbids path separators, control chars, Windows reserved names, enforces `.csv`/`.xlsx`), `sheetSelectorSchema`.
  - `limits.ts`: `TABULAR_LIMITS` (single source of truth calibrated from Unit 1: upload size, ZIP entry/ratio/inflation caps, XML depth/attrs, sheet/cell/formula caps, viewport/diff/MCP budgets, lease & ticket TTLs, GC grace).
  - `errors.ts`: `artifactErrorCodeSchema` (complete stable error code enum: auth, upload, file type, zip, xml, ooxml, csv, formula/engine, concurrency/lease) + `ArtifactError` type.
  - `cell.ts`: `cellErrorSchema` (includes `"#BLOCKED!"`), `cellValueSchema` (`empty | n | s | b | e`), `cellSnapshotSchema` (literal/formula discriminated representation, `savedResult`, `calculatedResult` + provenance reason `calculated | saved | missing | unsupported | volatile | policyBlocked | timedOut`, `numFmt`, `isSpill`, `csvRawText`), `cellEditSchema` (`set_value` rejecting `empty`, `set_formula`, `clear`).
  - `sheet.ts`: `sheetMetadataSchema`, `csvDialectSchema`, `flaggedFormulaSchema`, `fidelitySchema`, `workbookMetadataSchema`.
  - `artifact.ts`: `artifactSettingsSchema` (`csvKeyColumns`, `csvExportPolicy: "escape" | "raw"`), `tabularArtifactSchema` (with `scopeKey`, `headRev`, `metaRev`, `leaseState`, `lastSeq`), `tabularArtifactHeaderSchema` (Tier 1 HOT ~150 B).
  - `revision.ts`: `artifactBlobRefSchema`, `artifactRevisionSchema` (`kind: "initial" | "publish" | "force_publish" | "rollback"`, `overwrittenRevs`, `diffSummaryId`).
  - `draft.ts`: `draftEditSourceSchema`, `artifactDraftSchema` (`visibility: "private"`, `ownerId`, `changesetId`, `baseRev`, `draftSeq`, `diffDigest`), `artifactChangesetOpSchema` (`artifact.create | artifact.publishRevision | artifact.rollback | artifact.delete`).
  - `lease.ts`: `leaseClientSchema`, `artifactEditLeaseSchema`, `leaseHolderViewSchema` (omits `leaseTokenHash`).
  - `diff.ts`: `cellDiffSchema`, `sheetDiffSchema`, `spreadsheetDiffSummarySchema` (with `nonCellChanges`, `structural`, `sample ≤ 200`, `truncated`, `digest`).
  - `formula-policy.ts`: Pure tokenizer (handles `_xlfn.` / `_xludf.`, case-insensitive, ignores string literals, scans defined names). Classifies:
    - **Hard reject:** DDE (`=app|'topic'!item`), `CALL`, `REGISTER`, `REGISTER.ID`, `EXEC`, XLM functions, external workbook refs `[n]Sheet!A1`, `_xlnm.Auto_Open*`/`Auto_Close*`.
    - **Never evaluate (`#BLOCKED!`):** `WEBSERVICE`, `FILTERXML`, `RTD`, `IMPORTXML`, `IMPORTDATA`, `IMPORTHTML`, `IMPORTFEED`, `IMPORTRANGE`, `IMAGE`, `STOCKHISTORY`.
    - **Restricted:** `HYPERLINK` (only `http:`/`https:`/`mailto:` literal targets for agents; blocked schemes `javascript:`, `data:`, `vbscript:`, `file:`, UNC `\\`, `ms-*`).
    - **Volatile:** `NOW`, `TODAY`, `RAND`, `RANDBETWEEN`, `RANDARRAY`, `OFFSET`, `INDIRECT`, `INFO`, `CELL`.
  - `csv-policy.ts`: Risky-cell detector (leading `= + - @ \t \r` or full-width `＝ ＋ － ＠`, excluding pure numbers matching `^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$`) + RFC 4180 `'`-prefix escaper.
  - `inspection.ts`: `InspectionReport`, `DeclaredFile`.
  - `ports/spreadsheet-engine.port.ts`: `ISpreadsheetEngine` (`open`, `readWindow`, `scanCells`, `search`, `close` — zero-based half-open rectangles, max 4,096 cells / 512 KiB per viewport, keyset cursors) + `ITabularTableReader` (CSV).
  - `ports/spreadsheet-inspector.port.ts`: `ISpreadsheetInspectorPort`.
  - `ports/spreadsheet-storage.port.ts`: `ISpreadsheetStoragePort` (`beginUpload`, `putBytes`, `completeUpload`, `awaitValidation`, `getDownloadTicket`, `fetchBytes`).
  - `index.ts` + subpath export `"./artifacts"` in `packages/domain/package.json`.
- **Tests to write (`packages/domain/src/artifacts/__tests__/`):**
  - **T43** (CSV escaping matrix: `=1+1`, `+SUM(A1)`, `-2+3`, `-5` untouched, `+1.5e3` untouched, `@cmd`, `\t=x`, `\r=x`, `＝1+1`, `raw` mode, quoting).
  - **T45–T47** (formula tokenizer: string literal `"WEBSERVICE"` not flagged; `=_xlfn.WEBSERVICE(A1)` flagged; defined name flagged; agent introducing `WEBSERVICE` rejected; `HYPERLINK("javascript:...")` rejected vs `https://` allowed).
  - Schema boundary tests (A1 bounds, `safeFileNameSchema` path traversal & Windows reserved names, `set_value` rejecting `empty`).
- **Verification:** `bunx vitest run packages/domain/src/artifacts` and root `bun run verify`.
- **Done when:** Zero workspace dependencies in `packages/domain`, all schemas/policies/ports exported and tested, `bun run verify` green.

---

### Unit 3 — Shared Rust Tabular Core, WASM Bridge & `packages/infra-tabular`

- **Goal:** Build the unified security inspector, saved-cell OOXML projection, IronCalc calculation adapter, streaming CSV reader, and sandboxed Worker client — identical policy across Desktop, Web, CLI, and Convex server.
- **Target files:**
  1. **Rust workspace crates under `apps/desktop-tauri/src-tauri/`** (register in `apps/desktop-tauri/src-tauri/Cargo.toml` workspace AND in `verify-rust.sh`!):
     - `crates/rumik-tabular-core/src/{lib,limits,error,cell}.rs`
     - `crates/rumik-tabular-core/src/xlsx/{zip_guard,xml_guard,package_policy,projection,ironcalc}.rs`:
       - `zip_guard.rs`: Central directory check before inflation (entry count, ZIP64 reject, path traversal/NUL/duplicate case-insensitive reject, encrypted reject, method 0/8 only, local vs central header name match), bounded streaming decompression counting **actual** inflated bytes + ratio above floor + CRC verify.
       - `xml_guard.rs`: Streaming XML parser rejecting any `<!DOCTYPE` (XXE & billion laughs), depth cap, attribute count cap, UTF-8/UTF-16 only.
       - `package_policy.rs`: Denylist (`vbaProject*.bin`, `macrosheets/**`, `dialogsheets/**`, `activeX/**`, `embeddings/**`, `externalLinks/**`, `connections.xml`, `queryTables/**`, `model/**`, `customUI/**`, non-printerSettings `*.bin`, non-hyperlink external rels, SVG/EMF/WMF media, macro content types), magic check on `xl/media/*` (PNG/JPEG/GIF), auto-macro defined names, external pivot caches, opaque parts allow-through (DOCTYPE-checked if XML).
       - `projection.rs`: Sparse saved-cell reader (expands shared formulas with reference-aware translation, preserves saved `<v>` and raw formula, reads `workbook.xml` sheet metadata & date system). Works even when calculation is `"off"` (and serves as Plan B engine).
       - `ironcalc.rs`: Optional feature-gated adapter calling `ironcalc::import::load_from_xlsx_bytes` + `Model::from_workbook` ONLY after preflight passes; enforces pure formula allowlist (returns `#BLOCKED!` on network formulas), deterministic UTC/now, no iterative calc loops.
     - `crates/rumik-tabular-core/src/csv/{parser,index}.rs`: 64 KiB chunked streaming RFC 4180 parser (UTF-8 fatal + optional BOM, NUL reject, delimiter/dialect detection, 256-row logical byte-offset sidecar index, field/row/col caps, literal-only cells).
     - `crates/rumik-tabular-wasm/src/lib.rs`: Two `wasm-bindgen` build targets via Cargo features:
       - `full` (inspector + projection + IronCalc + CSV) for Web Worker & Bun CLI.
       - `validator-only` (inspector + projection + CSV, no IronCalc) for Convex Node action.
  2. **`packages/infra-tabular/`** (imports ONLY `@rumik/domain`):
     - `src/protocol.ts`: Versioned request/response envelopes (`requestId`, `generation`, `AbortSignal` cancel).
     - `src/tabular.worker.ts`: Before loading WASM, deletes/overrides `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `importScripts`, `navigator.sendBeacon`. Enforces 128 MiB WASM linear memory cap and 5 s foreground deadline.
     - `src/worker-client.ts`: Manages worker lifecycle, ignores stale generation replies, terminates & recreates worker on timeout (falling back to `calculate: "off"` projection-only mode), bounded viewport cache.
     - `src/wasm-loader.ts`: Lazy pinned asset loader (explicit build script `bun run build:tabular-wasm`, ZERO `postinstall`).
     - `src/inspector-node.ts`: Node-compatible wrapper over `validator-only` WASM implementing `ISpreadsheetInspectorPort`.
     - `src/csv-adapter.ts`: Implements `ITabularTableReader` backed by the streaming CSV index.
- **Tests to write:**
  - **T1–T35** (all OOXML security & ZIP/XML/media/DDE/opaque-part/timeout tests in both Rust `cargo test` AND Vitest Node + browser-like env).
  - **T36–T42, T44** (CSV BOM, Latin-1 reject, NUL reject, zip-as-csv mismatch, limits, malformed quotes with line number, dialects, mixed line endings).
  - **T48–T52** (Worker sandbox: local HTTP server receives 0 requests on `WEBSERVICE` → `#BLOCKED!`; pathological recalc → `ENGINE_TIMEOUT` + worker recovery; deterministic `TODAY()`; CSV `=1+1` stays literal string).
- **Verification:** `cargo test --workspace --manifest-path apps/desktop-tauri/src-tauri/Cargo.toml`, `bunx vitest run packages/infra-tabular`, `(cd apps/desktop-tauri && bun run verify:rust)`, and root `bun run verify`.
- **Done when:** All malicious fixtures abort at preflight before IronCalc; native and WASM saved-cell projections match byte-for-byte; unrelated web routes load zero WASM/Worker assets.

---

### Unit 4 — Convex Blob Storage, Upload Pipeline, Streaming Validator & Single-Use Tickets

- **Goal:** Land the server-authoritative binary ingestion, validation, quarantine, authenticated download, and garbage-collection backbone in `packages/convex-api/convex/`.
- **Target files (camelCase ONLY under `packages/convex-api/convex/`):**
  - `schema.ts`: Add tables with indexes:
    - `artifacts`, `artifactRevisions`, `artifactDrafts`, `artifactDiffSummaries`, `artifactEditLeases`, `artifactBlobs` (dedup index `by_workspace_sha`, strictly per-workspace), `artifactUploads`, `blobDownloadTickets`.
  - `lib/artifactValidators.ts`: Convex `v.*` validators matching `@rumik/domain/artifacts`.
  - `lib/blobStore.ts`: `BlobBackend` interface + `convexBlobBackend` (future R2 drop-in).
  - `lib/functionClasses.ts`: Register every new public & `model/*` function as `"governance"` or `"content"`.
  - `artifactUploads.ts`: Guarded mutations/queries `begin` (auth/cap, blocked ext `.xlsm`, format immutability, size cap, pending quota ≤ 10, rate limit 30/min, returns `generateUploadUrl()`), `complete` (verifies owner, `pending`, not expired, `_storage.size === declaredSizeBytes` else deletes storage, schedules `artifactValidateNode.validate`), `get` (owner-only).
  - `artifactValidateNode.ts`: `"use node"` `internalAction validate`: fetches quarantined blob from `_storage`, runs shared `validator-only` inspector, verifies computed SHA-256 === `declaredSha256`, for `draft_revision` compares against base blob to check `baseFormulaFns` (blocking agent-introduced network formulas) & compute server `SpreadsheetDiffSummary` (≤ 256 KiB), calls `artifactValidation.finalize`.
  - `artifactValidation.ts`: `internalMutation finalize`: marks upload `accepted` (storing report + diffSummaryId) or `rejected` (deletes `_storage` blob immediately).
  - `artifactDownloads.ts`: Guarded `createTicket` (verifies scope/draft ownership, generates 32 random bytes, stores `sha256(token)` with 60 s TTL, returns `${CONVEX_SITE_URL}/artifacts/blob?t=…`) + `internalMutation redeemTicket` (verifies unexpired & unused, **re-checks current membership/scope/draft ownership at redeem time**, marks `usedAt`, returns `storageId` + headers metadata).
  - `http.ts`: Add `GET /artifacts/blob`: calls `redeemTicket` (missing/used/expired → `410`; revoked → `403`), streams `ctx.storage.get(storageId)` with `Content-Type`, `Content-Disposition: attachment; filename*=UTF-8''…`, `X-Content-Type-Options: nosniff`, `Cache-Control: private, no-store`, `Content-Security-Policy: sandbox`, `Referrer-Policy: no-referrer`. Update `tests/agentRoutes.test.ts` to cover `GET /artifacts/blob`.
  - `artifactMaintenance.ts` + `crons.ts`: `sweepLeases` (1 min), `purgeUploads` (15 min), `purgeTickets` (15 min), `gcBlobs` (daily: `refCount === 0` and `lastUnreferencedAt < now - 24h`, transactionally re-checking `refCount` before delete).
- **Tests to write (`packages/convex-api/tests/artifactsStorage.test.ts`):**
  - **T87** (size mismatch → storage deleted; hash mismatch → rejected & deleted; double-consume rejected; cross-artifact upload reuse rejected; `.xlsm` rejected at `begin`; `.csv` on `.xlsx` → `ARTIFACT_FORMAT_IMMUTABLE`).
  - **T88** (download ticket: second GET → 410; after 61 s → 410; membership revoked between `createTicket` and `GET` → 403; required security headers asserted).
  - **T94** (GC never deletes referenced blob; orphan deleted only after 24 h).
  - **T95** (`modulePaths.test.ts`, `guardCoverage.test.ts`, `functionClasses.test.ts`, and `agentRoutes.test.ts` all green).
- **Verification:** `bunx vitest run packages/convex-api/tests/artifactsStorage.test.ts packages/convex-api/tests/guardCoverage.test.ts packages/convex-api/tests/functionClasses.test.ts packages/convex-api/tests/agentRoutes.test.ts packages/convex-api/tests/modulePaths.test.ts` + local self-hosted HTTP test + root `bun run verify`.
- **Done when:** Quarantined uploads never leak, single-use tickets enforce live permissions, and every Convex guard/class/route/path invariant test passes.

---

### Unit 5 — Convex Artifact Lifecycle, Private Drafts, Publish, Rollback, Leases, `Changeset` & `/agent/v1/sheets.*`

- **Goal:** Wire the complete server-authoritative CRUD, scoped HOT feed pointers, private drafts, atomic publish/rollback, advisory leases, and `/agent/v1/sheets.*` agent HTTP routes.
- **Target files (`packages/convex-api/convex/`):**
  - `model/artifacts.ts`: Pure helpers for `artifactBlobs` refCount increment/decrement, `publishArtifactOpInTx(ctx, principal, op, options)` (called by both `artifactPublish.publishDraft` AND `changesets.ts` so mixed issue + artifact changesets commit atomically within the 100-op mutation bound!).
  - `artifacts.ts`: Guarded `create` (live human → `rev 1`; draft/agent → `status: "unpublished"`, `headRev: 0`, opens draft + appends `artifact.create` to Changeset), `get`, `list`, `feed` (scoped HOT headers only — never bytes, never unpublished drafts of other users), `rename` (bumps `metaRev` only!), `softDelete`, `restore`, `listRevisions`, `getRevision`, `getDiffSummary` (private summaries return `NOT_FOUND` to non-owners).
  - `artifactDrafts.ts`: Guarded `open` (idempotent: returns existing open draft for `(workspaceId, ownerId, artifactId)` or creates one copy-on-write from head, max 200 open/owner), `saveRevision` (CAS on `expectedDraftSeq`, consumes `accepted` upload, updates `blobId` + `refCount` + `diffSummaryId` + `diffDigest`), `get`, `listMine`, `discard` (decrements `refCount`), `driftStatus` (returns `{ baseRev, headRev, behindBy, intervening }`).
    - **Privacy rule:** Every non-owner access to a draft, unpublished artifact, or private diff summary returns **`NOT_FOUND`** (never `AUTH_FORBIDDEN`).
  - `artifactPublish.ts`:
    - `publishDraft` (`governance`, calls `requireMemberActor` first — matching `docs:publishDoc`): Exact 8-step order from Spec §4.2 (`requirePrincipal` + `requireMemberActor` + `withReceipt`, owner + open check, scope + `artifact:publish` cap, `expectedBaseRev` + `expectedDraftSeq`, `reviewedDiffDigest === draft.diffDigest`, `baseRev === headRev` or human-only `force` with `acknowledgedHeadRev`, active foreign leases check unless `acknowledgeLeases`, atomic revision insert + header patch + scoped feed pointer + draft `published` + diff summary `published`).
    - `rollback` (`governance`): Reuses historical `toRev`'s `blobId` as `rev = headRev + 1` (CAS on `expectedHeadRev`).
    - `saveAsConflictCopy`: Promotes draft blob into a new artifact (`conflictOfArtifactId`), marks source draft `superseded`.
  - `artifactLeases.ts`: `acquire` (never blocks; renews own active lease; flips `leaseState: "held"` + bumps `seq` ONLY on 0→1 transition; returns `leaseToken` + `otherHolders`), `heartbeat` (verifies `sha256(leaseToken)`, caps at `acquiredAt + 12h`, **zero `seq` bump**), `release` (flips `leaseState: "none"` ONLY on 1→0 transition), `breakLease` (`governance`: admin always; member only when `heartbeatAt < now - 2 × heartbeatInterval`), `listForArtifact`.
  - `changesets.ts`: Integrate `artifact.*` operation variants via `publishArtifactOpInTx`.
  - `lib/agentRoutes.ts` & `lib/functionClasses.ts`: Add content-class `/agent/v1/sheets.*` routes (`list`, `get`, `createDraft`, `saveDraftRevision`, `discardDraft`, `downloadTicket`, `leaseAcquire`, `leaseRelease`) and classify every export.
- **Tests to write (`packages/convex-api/tests/artifactsLifecycle.test.ts`):**
  - **T81–T86, T89–T93, T96** (cross-user draft isolation `NOT_FOUND`, delegated agent ownership + agent refused on governance `publishDraft`/`breakLease`, `ARTIFACT_REV_CONFLICT`, `FORCE_ACK_STALE` + `overwrittenRevs` + rollback preserving history, `REVIEW_STALE` on old digest, idempotent `operationId` replay + `IDEMPOTENCY_KEY_REUSED`, lease acquire/token/expiry/break/`PUBLISH_LEASE_ACK_REQUIRED`, heartbeat not bumping `seq`, rename bumping `metaRev` only, `DRAFT_SEQ_CONFLICT`, atomic mixed issue+artifact changeset rollback on injected failure).
- **Verification:** `bunx vitest run packages/convex-api/tests/artifactsLifecycle.test.ts packages/convex-api/tests/changesets.test.ts packages/convex-api/tests/guardCoverage.test.ts packages/convex-api/tests/functionClasses.test.ts packages/convex-api/tests/agentRoutes.test.ts` + root `bun run verify`.
- **Done when:** Every state transition, conflict error, lease edge case, agent route boundary, and atomic mixed-changeset test passes deterministically.

---

### Unit 6 — Virtualized Tabular Viewer UI & Lazy Web Route (`packages/web-ui` + `apps/fullstack-fn-and-convex`)

- **Goal:** Ship a calm, keyboard-first, 60fps virtualized viewer for `.xlsx` and `.csv` using StyleX + `@base-ui/react` + `@tanstack/react-virtual`, loaded strictly on demand so issue boards pay zero bundle/WASM cost.
- **Target files:**
  - `packages/application/src/artifacts/open-artifact.ts`, `upload-artifact.ts`, `export-csv.ts`: COLD cache lookup by SHA-256 (OPFS on Web), Version-Hinted Adaptive fetch (0 ms if fresh; ≤ 150 ms wait if stale & online; 0 ms offline fallback), derived CSV export with default formula escaping.
  - `packages/web-ui/src/components/tabular/` (exported via lazy subpath `@rumik/web-ui/tabular`):
    - `SpreadsheetViewer.tsx`: Header bar (revision badge, sync state, _"Open in…"_ slot, download/export menu, search toolbar), `SheetTabBar`, `FormulaInspectorBar`, two-axis virtualized grid (`@tanstack/react-virtual`, ≤ 1,500 mounted cell DOM nodes, fixed row height, sticky row/col headers, full keyboard navigation `Arrows/Tab/Enter/PageUp/PageDown/Ctrl+Home`, read-only ARIA grid semantics, literal text nodes only — never `dangerouslySetInnerHTML`), explicit loading/empty/error/offline/flagged-formula states.
    - `SheetTabBar.tsx`: Keyboard-operable Base UI tabs in workbook order, per-sheet scroll restoration, explicit hidden-sheet indicator.
    - `FormulaInspectorBar.tsx`: Selected cell address (`B12`), copyable formula/literal source, explicit provenance pill (`Calculated` / `Saved in Excel` / `Cache missing` / `Blocked` / `Unsupported`), hyperlink confirmation modal (allows only `http:`/`https:`/`mailto:`).
    - `CsvTableViewer.tsx`: Reuses the same virtual grid without sheet tabs or formula bar; toggleable header row; row numbers; local text filter; displays exact raw strings (`001`, `=A1`).
    - `styles.stylex.ts`: Pure StyleX tokens (Obsidian/Linear aesthetic, zero Tailwind).
  - `apps/fullstack-fn-and-convex/`:
    - Client `ConvexSpreadsheetStorage` adapter implementing `ISpreadsheetStoragePort`.
    - Lazy-loaded artifact route (`React.lazy` / TanStack Router code-split) injecting the Web Worker `ISpreadsheetEngine` and `ConvexSpreadsheetStorage`.
- **Tests to write:**
  - `packages/web-ui/src/components/tabular/__tests__/viewer.test.tsx`: Keyboard nav across virtualized pages, ARIA grid roles, formula provenance badges, blocked hyperlink schemes, literal rendering of `<script>` and `=HYPERLINK(...)`, empty/error/offline/cached-while-hydrating states.
  - Bundle check verifying unrelated routes import 0 bytes of `infra-tabular` / WASM.
- **Verification:** `bun run build --filter='@rumik/*'`, `bunx vitest run packages/web-ui/src/components/tabular`, and root `bun run verify`.
- **Done when:** 50k-row CSV and XLSX render smoothly at ≥ 58 fps with ≤ 1,500 DOM nodes, zero WASM loads on issue boards, and StyleX builds cleanly across both apps.

---

### Unit 7 — Deterministic Cell-by-Cell Diff Engine & Review/Publish UI

- **Goal:** Give humans and reviewers an exact, auditable, paginated cell-by-cell diff between `baseRev` and `draftRev` (plus conflict/drift recovery) before `Publish`.
- **Target files:**
  - `packages/application/src/artifacts/diff-workbooks.ts`:
    - Opens immutable `baseRev` and `draftRev` with `calculate: "off"` inside the worker (never blocks UI thread).
    - Byte-digest equality shortcut; pairs sheets by trusted `sheetId` / unique case-insensitive name / unique identical content-fingerprint rename detection.
    - Two-pointer sparse `O(B + T)` scan per sheet pair: expands shared formulas conservatively, normalizes `-0 → 0`, treats style-only blanks as unpopulated, distinguishes `formula` edit vs `cachedValueChanged` / `cacheAdded` / `cacheRemoved` (behind _"Saved result changes"_ toggle), tags `volatileOnly: true` (hidden by default), detects `rowShiftSuspected` / `colShiftSuspected` (≥ 3 consecutive shifted row/col hashes within `1 ≤ |k| ≤ 1000`), detects `nonCellChanges` (changed ZIP entries outside worksheet XML / sharedStrings / calcChain / docProps), and sets `structural` per Spec §4.4.
    - Keyset pagination: ≤ **200 changes or 512 KiB** per page, cursor bound to `(baseDigest, draftDigest, projectionVersion, sheetPair, filter, lastCoordinate)`. Computes deterministic `digest = sha256(canonicalJson)`.
    - CSV diff: positional by row/col (explicitly labeled) OR keyed by `settings.csvKeyColumns`.
  - `packages/application/src/artifacts/publish-draft.ts`, `rollback-artifact.ts`, `save-draft-revision.ts`.
  - `packages/web-ui/src/components/tabular/SpreadsheetDiffView.tsx`:
    - Summary cards per sheet (`+added / ~modified / -removed / fx formulas`), `nonCellChanges` warning banner, filter pills (sheet, category, range, toggle _Saved result changes_ / _Volatile_), virtualized diff rows (`Sheet1!C12 · before → after` with formula & value), long-value inspector drawer, live-head drift banner (Conflict classes A–K: _"Save as conflict copy"_, _"Discard"_, or human interactive _"Force publish"_ with explicit acknowledgement), and **`Publish`** button wired strictly to the reviewed `(expectedBaseRev, expectedDraftSeq, reviewedDiffDigest)`.
- **Tests to write:**
  - **T71–T76** (`packages/application/src/artifacts/__tests__/diff-workbooks.test.ts`): shared formula expansion (no false diffs), volatile-only suppression, row insert → `rowShiftSuspected` + `structural`, sheet rename, deterministic digest stability across key orders, keyed CSV diff, 50k-change cursor completeness (every change visited exactly once).
  - `packages/web-ui/src/components/tabular/__tests__/diff-view.test.tsx`: drift banner, `reviewedDiffDigest` binding, `nonCellChanges` banner, keyboard nav.
- **Verification:** `bun run build --filter='@rumik/*'`, `bunx vitest run packages/application/src/artifacts packages/web-ui/src/components/tabular`, and root `bun run verify`.
- **Done when:** 50k changes paginate cleanly with ≤ 3 resident pages in UI, `Publish` refuses stale reviews (`REVIEW_STALE`), and non-cell changes are surfaced clearly.

---

### Unit 8 — CLI (`rumik sheet …`) & MCP Server (`sheet_*` Tools) (Joins Layer 8b)

- **Goal:** Deliver first-class, token-lean, draft-by-default AI and terminal interoperability over the exact same `@rumik/domain` + `@rumik/application` + Bun WASM worker contracts.
- **Target files (in the Layer 8b CLI & MCP composition roots):**
  - CLI commands (`rumik sheet …`) supporting global `--workspace`, `--profile`, `--json`, `--non-interactive`, `--quiet`, `--idempotency-key`:
    - `ls`, `info`, `read` (`--sheet`, `--range`, `--rows`, `--columns`, `--values cached|formulas|both`, `--format csv|json|table`, escaped CSV by default unless `--raw`), `pull` (`--out`, `--lock`, sidecar `.rumik/sheets/<id>.json`, refuses local overwrite without `--force-overwrite-local`), `push` (inspects locally → uploads → creates new or saves **private draft**; `--publish` chains with computed digest for member credentials), `draft ls|show|discard`, `diff` (prints `digest`), `publish` (`--digest` required in non-interactive mode, `--ack-leases`, `--force` interactive humans only), `rollback`, `conflict-copy`, `log`, `lease acquire|renew|release|break` (token in OS keychain / 0600 file, never printed in `--json`), `export --format csv` (derived one-way).
    - Stable `--json` envelope (`{ ok: true, data, warnings }` / `{ ok: false, error: { code, message, details } }`) and exit codes `0..8`.
  - MCP server (local stdio first; reuses Bun WASM worker & local SHA-256 blob cache):
    - Read (`readOnlyHint: true`): `sheet_list`, `sheet_describe` (sheets + fidelity + flaggedFormulas + inferred column types/samples from first 100 cols × 100 rows), `sheet_read_range`, `sheet_search`, `sheet_diff`, `sheet_history`, `sheet_draft_status`.
    - Write (`destructiveHint: false`, draft-only): `sheet_draft_from_file` (path restricted to configured roots), `sheet_draft_discard`, `sheet_lease_acquire`, `sheet_lease_release`.
    - Strict MCP budget: ≤ **2,000 cells**, ≤ **24,000 serialized chars**, cell text truncated at 256 chars (`…[+N chars]`), opaque SHA-bound cursor (`CURSOR_STALE` on change), and `"contentTrust": "untrusted_workspace_data"` on every read response. Zero force-publish tool.
- **Tests to write:**
  - **T97–T102**: exit code mapping for every error family, `--json` envelopes, `read --format csv` formula escaping, 50k-row MCP budget truncation & `CURSOR_STALE`, agent publish refusal, `contentTrust` present on all reads, local-only `inspect`/`diff` works offline with zero network.
- **Verification:** CLI/MCP test suite + packaged CLI smoke test + root `bun run verify`.
- **Done when:** An AI agent can run `sheet_describe → sheet_read_range` (or `rumik sheet pull` → edit real `.xlsx` with Python/`openpyxl` → `rumik sheet push`) → `sheet_diff` → human reviews in Web/Desktop UI and clicks `Publish`.

---

### Unit 9 — Tauri v2 Native Rust Engine, Profile Cache & Safe OS Editor Opener

- **Goal:** Upgrade the Desktop app (`apps/desktop-tauri`) to run `rumik-tabular-core` natively in a supervised Rust subprocess with profile-isolated caching and safe OS editor launching (feature-gated behind `tabular_handoff` until Unit 10 finishes watcher & recovery).
- **Target files (`apps/desktop-tauri/src-tauri/`):**
  - `src/main.rs`: Private `--tabular-worker` entrypoint executed BEFORE Tauri initialization (framed stdin/stdout, bounded frame sizes, zero credentials/network/FS access, killed cleanly on timeout).
  - `src/spreadsheet/engine_process.rs`: Subprocess supervisor (timeout kill, respawn, instance generation).
  - `src/spreadsheet/cache.rs`: Profile-scoped `<AppData>/tabular/v1/profiles/<profile-hash>/cache/<artifactId>/<revisionId>/<sha256>.<ext>` with chunked transfer (`≤ 128 KiB` chunks) and SHA-256 verification.
  - `src/spreadsheet/opener.rs`: Detects installed explicit editors via OS registrations (macOS Launch Services bundle IDs for Excel/LibreOffice, Windows registry exe path + literal arg, Linux `.desktop` ID via desktop launch API) + Tauri Rust opener for Default App. Never invokes a shell; never accepts arbitrary paths/URLs from WebView; validates `handoffSafe` before launch; writes Windows `Zone.Identifier` (`ZoneId=3`) when uploaded by another user; excluded on Mobile targets (`#[cfg(desktop)]`).
  - `src/spreadsheet/{commands,dto,mod}.rs`: Typed `tauri-specta` commands (`artifact_cache_begin/append/commit`, `spreadsheet_open/read_window/scan_cells/search/close`, `spreadsheet_editors`).
  - Wire `SpreadsheetViewer` + `CsvTableViewer` in `apps/desktop-tauri` over the generated `src/bindings.ts` adapter.
- **Tests to write:**
  - Rust unit/integration tests: subprocess crash/timeout kill & recovery, profile isolation on account switch, `handoffSafe` rejecting malicious/CSV-injection files before opener, path traversal rejection in cache/staging path builders.
- **Verification:** `(cd apps/desktop-tauri && bun run bindings)` (commit `src/bindings.ts`), `(cd apps/desktop-tauri && bun run verify:rust)`, `bun run test:desktop-tauri`, and root `bun run verify`.
- **Done when:** Desktop renders `.xlsx`/`.csv` via native Rust engine, detects installed Excel/LibreOffice safely, blocks unsafe handoffs, and mobile builds compile without desktop opener capabilities.

---

### Unit 10 — Tauri v2 Save Watcher, SQLite Crash Recovery, Advisory Leases & Rollout

- **Goal:** Complete the _"Open in Excel / LibreOffice → Save → Auto Private Draft → Cell Diff → Publish"_ loop with crash-proof journaling, advisory leases, and full cross-platform rollout.
- **Target files:**
  - `apps/desktop-tauri/src-tauri/src/spreadsheet/`:
    - `edit_session.rs`: Stages `edits/<sessionId>/work/Workbook.<ext>` via atomic temp-write + rename; manages session lifecycle (`active`, `capturing`, `uploading`, `finished`, `recovery_needed`); emits typed `SpreadsheetEditChanged { sessionId, state, captureId? }` event.
    - `watcher.rs`: Non-recursive `notify::recommended_watcher` on `edits/<sessionId>/work/` + 5 s active fallback poll. Ignores `~$*.xlsx`, `.~lock.*.xlsx#`, `*.tmp`. Runs **400 ms quiet timer** (2 s max deferral) → no-follow open → `(fileId, size, mtime)` unchanged 250 ms apart → copy from handle to `scratch/` with byte cap → verify handle/path identity + ZIP/CSV preflight → SHA-256 dedup (handles `A → B → A` cleanly) → atomic rename to `captures/<captureId>.<ext>` → commit SQLite journal row + stable `operationId` → serial outbox upload to `drafts.saveRevision`. Retry sharing violations with 250 ms–2 s backoff up to 30 s.
    - `recovery.rs`: Append-only SQLite replica migration (following `packages/domain/src/sync/replica-v*.sql`) for `tabular_edit_sessions` & `tabular_captures`. On startup: reconciles journal + orphaned captures, restores watchers for unfinished sessions, retries uploads with identical `operationId`s. On Finish: final probe + lease release. Clean completed sessions pruned after 7 days; dirty/conflicted/invalid sessions preserved for explicit user recovery or discard. Account switch/sign-out halts watchers cleanly.
    - Register remaining `tauri-specta` commands (`spreadsheet_start_edit`, `spreadsheet_list_edits`, `spreadsheet_read_capture`, `spreadsheet_ack_capture`, `spreadsheet_finish_edit`).
  - `packages/web-ui/src/components/tabular/EditLeaseBanner.tsx`: Displays own active edit session, other holders' advisory leases (_"Cristian está editando en Excel — hace 4 min"_), offline edit banner, pending save / retry capture / Finish editing controls, and coalesced screen-reader live regions.
  - Enable `tabular_handoff` feature flag once save-and-kill matrix passes.
  - **Documentation rollout:** Fold surviving decisions from `docs/specs/2026-12-12-tabular-artifacts-design.md` into `docs/features/tabular-artifacts.md` (with `paths:` frontmatter), promote the invariant in `docs/architecture.md` from Planned to Enforced, update `docs/11-decisions-and-open-questions.md`, and delete the ephemeral spec & execution plan.
- **Tests to write:**
  - `spreadsheet::tests::watcher` & `spreadsheet::tests::recovery`: atomic delete-and-rename saves, in-place writes, sharing-violation retries, ignored lock files, duplicate events, `A → B → A`, crash/kill after staging, after capture rename, before journal ack, and after server commit.
  - Real-editor acceptance matrix (Excel macOS/Windows, LibreOffice Calc macOS/Windows/Linux, Default App) + self-hosted Docker export/restore preserving all `logicalId`s, revisions, and blobs.
- **Verification:** `(cd apps/desktop-tauri && bun run bindings)`, `(cd apps/desktop-tauri && bun run verify:rust)`, `bun run verify`, and full Phase 0.7/3 benchmark & recovery suite.
- **Done when:** Every settled valid save in Excel/LibreOffice reaches a private draft exactly once (even across crashes/restarts), advisory leases & `EditLeaseBanner` work end-to-end, and all tests & live feature docs are green.

---

### Unit 11 (Optional v1.5 Follow-On) — Surgical OOXML Patch Writer, In-Rumik/MCP Cell Edits & 3-Way Rebase

> **Do not start until Units 1–10 are green and dogfooded.** Units 1–10 already deliver the full product vision (real `.xlsx`/`.csv` files edited by humans in Excel/LibreOffice and by AI agents as native files, with Rumik viewing, recalculating, diffing, syncing, and publishing). Unit 11 adds narrow cell-only edits inside Rumik/MCP without touching charts, pivots, or styles.

- **Goal:** Enable `set_value`, `set_formula`, and `clear` edits directly in Rumik/CLI/MCP AND deterministic 3-way cell-only auto-rebase (`rebaseDraft`) while keeping untouched `.xlsx` ZIP entries byte-identical.
- **Target files:**
  - `packages/infra-tabular/src/ooxml-patch-writer.ts`: Rewrites ONLY edited `<c>` nodes in `xl/worksheets/sheetN.xml`, writes string values starting with `=` as `t="inlineStr"` (never `<f>`), sets `calcPr fullCalcOnLoad="1"` in `xl/workbook.xml`, removes stale `xl/calcChain.xml` + its rel/content-type entries, and copies every other ZIP entry (charts, pivots, drawings, conditional formatting, data validation, opaque parts) **byte-for-byte**. For CSV, edits only the changed row while preserving exact dialect & line endings (refused if `fidelity.editable === false`).
  - `packages/application/src/artifacts/rebase-draft.ts`: Deterministic client-side 3-way rebase (`base`, `mine`, `theirs` → disjoint auto-merge class B/C, per-cell conflict list class D, structural fallback class E).
  - CLI `rumik sheet edit` & `rumik sheet rebase` + MCP `sheet_draft_edit_cells` & `sheet_rebase_draft`.
- **Tests to write:**
  - **T68** (byte-fidelity test on real Excel workbook with chart + pivot + conditional formatting + data validation: every untouched ZIP entry has identical bytes).
  - **T69** (`RUMIK_LIBREOFFICE=1`: `soffice --headless --convert-to csv` verifies LibreOffice reads the new value cleanly).
  - **T70** (1-cell CSV edit changes exactly 1 line's bytes).
  - **T77–T80** (3-way rebase: disjoint edits merge, identical edits no-conflict, overlapping edits return exact conflict list + resolve cleanly, structural change returns class E without corrupting blob).
- **Verification:** `bunx vitest run packages/infra-tabular packages/application/src/artifacts` + root `bun run verify`.
- **Done when:** T68–T70 and T77–T80 pass, proving zero workbook corruption on real Excel/LibreOffice files.
