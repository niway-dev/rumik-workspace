# Tabular & Spreadsheet Artifacts (`.csv` / `.xlsx`) — Architecture & Contract Design

- **Status:** approved direction (2026-12-12, updated 2026-12-14 against `main` `b97d815`) — ready for Phase 0.7 spike & Sonnet execution.
- **Target baseline:** `main` (`b97d815`+, which ships Layers 0–4, Layer 7 docs bank + desktop `.md` mirror, and Layer 8a agents server with `/agent/v1/*` routes, `convex/lib/functionClasses.ts`, `tests/functionClasses.test.ts`, `tests/agentRoutes.test.ts`, and `tests/guardCoverage.test.ts`).
- **Companion execution plan:** [2026-12-12-tabular-artifacts-execution-plan.md](2026-12-12-tabular-artifacts-execution-plan.md)
- **Lifecycle:** Ephemeral design spec. When shipped, surviving decisions fold into `docs/features/tabular-artifacts.md` (`## Decisions`) and cross-cutting invariants move from `## Planned invariants` to `## Invariants` in [docs/architecture.md](../architecture.md).

---

## 1. One-minute summary

Rumik does **not** build or maintain a parallel Excel clone or proprietary Notion-style formula database. Instead, Rumik adopts **five canonical open formats** — **`.md`**, **`.json`**, **`.sql`**, **`.csv`**, and **`.xlsx`** — and acts as the better **viewer, local-first sync layer, Confluence-style versioned review/draft layer, native editor bridge, and AI workspace**.

- **`.csv` and `.xlsx` are distinct, immutable native formats.** Rumik stores exact original bytes as content-addressed, versioned blobs (Tier 3 COLD) paired with lightweight HOT headers (`scopeKey`, `headRev`, `metaRev`, `sha256`, `leaseState`). Rumik **never** converts `.xlsx → .csv → .xlsx` internally.
- **Compute vs. Write separation:** **IronCalc** (Rust + WASM, MIT/Apache-2.0) powers read + formula recalculation (native supervised Rust helper in Tauri v2; WASM in Web Worker for Web/CLI) so AI-modified `.xlsx` files without cached `<v>` values still render accurately. IronCalc's `.xlsx` exporter is **not** used to write user files unless it passes byte-fidelity tests on real workbooks (charts, pivots, styles, validations).
- **Confluence-style Draft / Diff / Publish + Soft Locks:** Concurrent multi-user Excel editing breaks formulas. Edits — whether from _"Open in Excel / LibreOffice"_ (`notify` directory watcher in Tauri) or from an AI agent (`/agent/v1/sheets.*`, CLI, MCP) — land in a **private Draft** linked to a `Changeset`, render a **deterministic cell-by-cell diff**, and require an explicit server-validated **`Publish`** (`expectedBaseRev`, `expectedDraftSeq`, `reviewedDiffDigest`). Active desktop editing advertises a non-blocking **advisory lease**.
- **Security is non-negotiable:** The same bounded ZIP/XML/OOXML/CSV inspector runs on client and Convex server (server is authority). Macros (`.xlsm`, `vbaProject.bin`, XLM), ActiveX/OLE, external links, ZIP bombs, XXE/DTDs, and DDE/external-execution formulas are hard-rejected; network formulas (`WEBSERVICE`, `IMPORTXML`, etc.) are never evaluated (`#BLOCKED!`) and cannot be introduced by agents; private blobs are served only via single-use 60-second download tickets (never `ctx.storage.getUrl()`).

---

## 2. Architecture decisions

| #   | Decision                                                                                                                                                             | Why                                                                                                                                                                                                                                                                         | Reopen when                                                                                                                                                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **5 canonical open formats (`.md`, `.json`, `.sql`, `.csv`, `.xlsx`); artifact format is immutable.** CSV export from `.xlsx` is one-way and derived.                | Round-tripping `.xlsx ↔ .csv` destroys formulas, tabs, formatting, and references. Both formats serve distinct workflows natively.                                                                                                                                          | Never.                                                                                                                                                                           |
| 2   | **IronCalc computes/previews; never overwrite user workbooks via IronCalc export.**                                                                                  | IronCalc's exporter is not proven to preserve charts, pivots, conditional formatting, validations, or unknown OOXML parts. Native handoff + AI file edits keep 100% byte fidelity; optional in-Rumik cell edits use a surgical XML patch writer (`infra-tabular`, Unit 11). | IronCalc's exporter passes byte-fidelity gate **T68** on the full real-file corpus.                                                                                              |
| 3   | **One shared Rust core (`rumik-tabular-core`) compiled natively (Tauri helper subprocess) and to WASM (Web Worker & Bun CLI), behind `ISpreadsheetEngine`.**         | Identical security preflight, saved-cell projection, and formula evaluation across Desktop, Web, and CLI with MIT/Apache-2.0 licensing. Helper subprocess/Worker isolates crashes, memory caps, and timeouts.                                                               | Phase 0.7 spike shows IronCalc misses accuracy/latency/bundle gates → **Plan B** (`ooxml-cached` projection-only viewer showing saved `<v>` + _"Recalculation required"_ badge). |
| 4   | **No multi-user real-time cell co-editing. Use Confluence private Drafts + Cell Diff + Optimistic `Publish` + Advisory Leases.**                                     | Concurrent cell editing on complex workbooks silently breaks formulas. Reusing `Changeset` + `headRev` CAS + soft-lock leases gives traceability and clean rollback.                                                                                                        | Never for complex `.xlsx` workbooks.                                                                                                                                             |
| 5   | **Separate `headRev` (content) from `metaRev` (name/settings).**                                                                                                     | Renaming a file or toggling CSV settings must not mark open content drafts as stale/behind.                                                                                                                                                                                 | Never.                                                                                                                                                                           |
| 6   | **Private blob downloads use single-use 60 s tickets redeemed by `GET /artifacts/blob`, never `ctx.storage.getUrl()`.**                                              | Convex `storage.getUrl()` URLs have no documented expiry and remain valid after membership revocation or draft discard.                                                                                                                                                     | Convex ships short-lived, revocable signed URLs.                                                                                                                                 |
| 7   | **Server never merges binaries; `Publish` requires `reviewedDiffDigest` matching the draft's current diff.**                                                         | Keeps Convex mutations simple, atomic (1 op in a mixed `Changeset`), and auditable; prevents blind publish after a late re-save. Optional client-side `rebaseDraft` creates a new draft revision for re-review.                                                             | Never for `reviewedDiffDigest`.                                                                                                                                                  |
| 8   | **Desktop native handoff watches the session directory (`notify`), verifies snapshot stability, and journals to local SQLite.**                                      | Excel/LibreOffice perform atomic delete-and-rename saves that break single-file watches and emit lock files (`~$*`, `.~lock.*#`). Journaling guarantees zero lost saves across crashes/restarts.                                                                            | Never.                                                                                                                                                                           |
| 9   | **Identical security inspector policy (`TABULAR_LIMITS`) on client and server; server verdict is authoritative.**                                                    | Fast client feedback without trusting the client. Zero macros, zero XXE/DTD, bounded inflation, sandboxed zero-network evaluator, untrusted content markers for agents/MCP.                                                                                                 | Never.                                                                                                                                                                           |
| 10  | **Network formulas (`WEBSERVICE`, `IMPORTXML`, etc.) never evaluate (`#BLOCKED!`); human uploads flag & accept, agent-introduced ones hard-reject.**                 | Real human spreadsheets contain `HYPERLINK`/`WEBSERVICE`; blocking execution (not legitimate files) preserves UX while preventing prompt-injected agents from exfiltrating data.                                                                                            | Owner flips policy constant to hard-reject on human upload too.                                                                                                                  |
| 11  | **Generic `artifacts` / `artifactRevisions` / `artifactDrafts` / `artifactBlobs` tables scoped by `scopeKey`, plus `FUNCTION_CLASSES` & `AGENT_ROUTES` compliance.** | Integrates directly with `main`'s scoped sync (`ws`, `team:<id>`, `user:<memberId>`), `functionClasses.ts` governance boundary (`agents never govern`), and `/agent/v1/*` routes.                                                                                           | Never.                                                                                                                                                                           |

### Open product defaults (configurable constants before alpha)

- **Upload cap:** **12 MiB** initial sync limit (spike S2 measures Convex HTTP streaming/action memory before considering 16 MiB); local-only CSV streaming up to 256 MiB.
- **Human upload of network formulas:** Flagged & never evaluated by default (1 constant switches to hard-reject if desired).
- **Agent publishing & force-publish:** Aligns with `docs:publishDoc` in `convex/lib/functionClasses.ts`: publishing a draft is a **member-only** (`governance`) action by default, and `force` publish is strictly interactive human-only (never exposed to agents).
- **Windows Mark-of-the-Web (`Zone.Identifier`):** Recommended `ZoneId=3` for handoff files uploaded by another user so Excel opens them in Protected View.

---

## 3. Hexagonal boundaries & package map

Strict rule (`CLAUDE.md`): `domain <- application <- infra-*`; only apps wire adapters together.

```text
packages/domain/src/artifacts/
  ids.ts               # UUIDv7, ArtifactFormat ("csv"|"xlsx"), sha256, A1 ref/range, safeFileName
  limits.ts            # TABULAR_LIMITS (single source of truth for client, server, tests)
  errors.ts            # ArtifactErrorCode union + ArtifactError
  cell.ts              # CellValue, CellSnapshot, CellEdit (for Unit 11), CellError ("#BLOCKED!")
  sheet.ts             # SheetMetadata, CsvDialect, FlaggedFormula, Fidelity, WorkbookMetadata
  artifact.ts          # TabularArtifact, TabularArtifactHeader (HOT), ArtifactSettings
  revision.ts          # ArtifactRevision, ArtifactBlobRef
  draft.ts             # ArtifactDraft, ArtifactChangesetOp union
  lease.ts             # ArtifactEditLease, LeaseHolderView
  diff.ts              # CellDiff, SheetDiff, SpreadsheetDiffSummary
  formula-policy.ts    # Pure tokenizer + hard-reject / never-eval / restricted / volatile classifier
  csv-policy.ts        # Risky-cell detector + RFC 4180 formula-prefix escaper
  inspection.ts        # InspectionReport, DeclaredFile
  ports/
    spreadsheet-engine.port.ts     # ISpreadsheetEngine + ITabularTableReader
    spreadsheet-inspector.port.ts  # ISpreadsheetInspectorPort
    spreadsheet-storage.port.ts    # ISpreadsheetStoragePort (Convex today, R2-ready)
  index.ts

packages/application/src/artifacts/
  diff-workbooks.ts          # Deterministic sparse O(B+T) workbook & CSV diff + keyset pagination
  upload-artifact.ts         # Inspect -> begin -> put -> complete -> await -> create
  open-artifact.ts           # COLD tier fetch + SHA-256 cache check + Version-Hinted Adaptive open
  save-draft-revision.ts     # Upload validated blob -> drafts.saveRevision (idempotent)
  publish-draft.ts           # Pre-check drift + leases + publishDraft with reviewedDiffDigest
  rollback-artifact.ts       # Publish historical blob as rev + 1
  leases.ts                  # Acquire / heartbeat / release / break advisory leases
  export-csv.ts              # Derived one-way CSV export with formula-injection escaping
  rebase-draft.ts            # (Unit 11) Deterministic 3-way cell-only rebase + conflict list

packages/infra-tabular/      # Web + Bun WASM worker client, CSV streamer, ooxml inspector/fallback
  src/
    protocol.ts              # Versioned Worker DTOs, requestId, generation, cancellation
    worker-client.ts         # Bounded viewport cache + timeout termination & recovery
    tabular.worker.ts        # Sandboxed worker (strips fetch/XHR/WebSocket/importScripts before WASM)
    wasm-loader.ts           # Lazy pinned WASM loader (zero load on non-tabular routes)
    ooxml-inspector.ts       # Shared TS/WASM inspector used by client + Convex Node action
    ooxml-patch-writer.ts    # (Unit 11) Surgical XML <c> node patcher (preserves untouched ZIP entries)
    csv-adapter.ts           # 64 KiB streaming CSV reader + 256-row byte-offset sidecar index

packages/convex-api/convex/  # camelCase filenames ONLY (enforced by modulePaths.test.ts)
  schema.ts                  # + artifacts, artifactRevisions, artifactDrafts, artifactDiffSummaries,
                             #   artifactEditLeases, artifactBlobs, artifactUploads, blobDownloadTickets
  http.ts                    # + GET /artifacts/blob?t=<ticket> (explicitly covered in agentRoutes.test.ts)
  crons.ts                   # + sweepLeases, purgeUploads, purgeTickets, gcBlobs
  artifacts.ts               # Public guarded queries/mutations (manage + feed + history)
  artifactUploads.ts         # begin, complete, get
  artifactValidateNode.ts    # "use node" internalAction (streaming inspection + diff summary)
  artifactValidation.ts      # internalMutation finalize
  artifactDrafts.ts          # open, saveRevision, get, listMine, discard, driftStatus
  artifactPublish.ts         # publishDraft, rollback, saveAsConflictCopy
  artifactLeases.ts          # acquire, heartbeat, release, breakLease, listForArtifact
  artifactDownloads.ts       # createTicket + internal redeemTicket
  artifactMaintenance.ts     # internal cron handlers
  model/artifacts.ts         # Pure domain/DB helpers + publishArtifactOpInTx (shared with changesets.ts)
  lib/artifactValidators.ts  # Convex v.* validators mirroring packages/domain
  lib/blobStore.ts           # BlobBackend interface + convexBlobBackend (R2-ready)
  lib/functionClasses.ts     # Classify every new public & model/* export (governance vs content)
  lib/agentRoutes.ts         # Register /agent/v1/sheets.* routes (draft-by-default content ops only)

packages/web-ui/src/components/tabular/  # Lazy subpath export; StyleX + @base-ui/react + @tanstack/react-virtual
  SpreadsheetViewer.tsx
  SheetTabBar.tsx
  FormulaInspectorBar.tsx
  EditLeaseBanner.tsx
  SpreadsheetDiffView.tsx
  CsvTableViewer.tsx

apps/desktop-tauri/src-tauri/
  crates/rumik-tabular-core/ # Rust workspace crate: zip_guard, xml_guard, package_policy, projection, ironcalc, csv
  crates/rumik-tabular-wasm/ # wasm-bindgen bridge (full engine + validator-only build)
  src/spreadsheet/           # commands.rs, dto.rs, engine_process.rs (--tabular-worker),
                             # cache.rs, edit_session.rs, watcher.rs, opener.rs, recovery.rs
```

---

## 4. Core contracts & limits (summary)

### 4.1 Single-source limits (`TABULAR_LIMITS`)

| Category                  | Limit                                                                                                                                      | Notes                                                                                                |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Upload / sync file size   | **12 MiB** (spike-validated; up to 16 MiB if S2 passes)                                                                                    | Local-only CSV streaming up to 256 MiB                                                               |
| XLSX ZIP guard            | ≤ 2,048–5,000 entries, ≤ 16–100 MiB/entry, ≤ 64–256 MiB total inflated, ratio ≤ 200:1 above 1 MiB floor                                    | Exact thresholds calibrated in Phase 0.7 spike S2; enforced on counted inflated bytes, never headers |
| XLSX XML & workbook       | XML depth ≤ 64–128, attrs ≤ 256, sheets ≤ 64–256, formula ≤ 8,192 chars, cell text ≤ 32,767 chars, media ≤ 10 MiB                          | DTD/DOCTYPE = immediate `XML_DTD_FORBIDDEN`                                                          |
| Engine / viewer budget    | Viewport ≤ 4,096 cells / 512 KiB; scan ≤ 1,024 cells; interactive recalc timeout **5 s**; WASM memory cap **128 MiB** (browser)            | Above cell cap → automatic `ooxml-cached` read-only mode                                             |
| Diff summary              | Sample ≤ 200 cells, summary ≤ 256 KiB (well below Convex 1 MiB doc limit), page ≤ 200 cells / 512 KiB                                      | Deterministic `digest = sha256(canonicalJson)`                                                       |
| Leases                    | Default TTL **15 min** (desktop active heartbeat **30 s–5 min**), max lifetime **12 h**, breakable by admin or after `2×` missed heartbeat | Advisory only; never blocks saves                                                                    |
| Download tickets          | 32 random bytes, stored as `sha256(token)`, **60 s TTL**, **single-use**                                                                   | Re-validates membership & draft ownership on redeem                                                  |
| Agent / MCP output budget | Default 50 rows (max 200), ≤ **2,000 cells**, ≤ **24,000 chars**, cell string ≤ 256 chars + `contentTrust: "untrusted_workspace_data"`     | Prevents LLM context blowup & prompt injection                                                       |

### 4.2 Authoritative `publishDraft` order

1. `requirePrincipal` + `requireMemberActor` (matches `docs:publishDoc` governance invariant in `convex/lib/functionClasses.ts`) + `withReceipt(workspaceId, operationId, payloadHash)`.
2. Load draft; if `draft.ownerId !== principal.userId` → `NOT_FOUND` (zero existence leak). If `status !== "open"` → `DRAFT_NOT_OPEN`.
3. Load artifact; if `deleted` → `ARTIFACT_DELETED`; verify `scopeKey` write capability (`artifact:publish`).
4. Check `expectedBaseRev === draft.baseRev` and `expectedDraftSeq === draft.draftSeq` → else `DRAFT_SEQ_CONFLICT`.
5. Check `reviewedDiffDigest === draft.diffDigest` → else `REVIEW_STALE`.
6. Check `draft.baseRev === artifact.headRev`:
   - If behind without `force` → `ARTIFACT_REV_CONFLICT` with `{ baseRev, headRev, intervening }`.
   - If `force`: must be human interactive AND `force.acknowledgedHeadRev === artifact.headRev` (else `FORCE_ACK_STALE`).
7. If other actors hold active unexpired leases and `!acknowledgeLeases` → `PUBLISH_LEASE_ACK_REQUIRED` with `holders`.
8. Insert immutable `artifactRevisions` row (`rev = headRev + 1`, reusing `blobId`), patch `artifacts` header (`headRev`, `sha256`, `sizeBytes`, `sheetCount`, `status = "published"`, scoped `seq`), mark draft `published`, flip diff summary visibility to `published`, mark changeset op applied, log operation + receipt.

### 4.3 Security guardrails (non-negotiable)

- **Hard-rejected extensions & content types:** `.xlsm`, `.xltm`, `.xlam`, `.xls`, `.xlsb`, `.ods`, `.xltx`, `.numbers`; any CFB magic (`D0 CF 11 E0 A1 B1 1A E1`); macro-enabled OOXML content types.
- **Hard-rejected ZIP entries:** `xl/vbaProject*.bin`, `xl/macrosheets/**`, `xl/dialogsheets/**`, `xl/activeX/**`, `xl/embeddings/**`, `xl/externalLinks/**`, `xl/connections.xml`, `xl/queryTables/**`, `xl/model/**`, `customUI/**`, any `*.bin` other than `xl/printerSettings/printerSettings\d+.bin` (≤ 64 KiB, opaque), non-hyperlink `TargetMode="External"` relationships, SVG/EMF/WMF in `xl/media/*` (only magic-verified PNG/JPEG/GIF allowed).
- **Hard-rejected formulas (tokenized, `_xlfn.`/`_xludf.`-aware, including defined names):** DDE (`=cmd|'...'!A0`), `CALL`, `REGISTER`, `REGISTER.ID`, `EXEC`, XLM macro functions, `_xlnm.Auto_Open*`/`Auto_Close*` defined names, external workbook references (`[n]Sheet!A1`).
- **Never-evaluated network formulas:** `WEBSERVICE`, `FILTERXML`, `RTD`, `IMPORTXML`, `IMPORTDATA`, `IMPORTHTML`, `IMPORTFEED`, `IMPORTRANGE`, `IMAGE`, `STOCKHISTORY` → evaluate to `#BLOCKED!` in zero-network worker; flagged on human upload; hard-rejected (`FORMULA_BLOCKED_FUNCTION`) if introduced by an agent.
- **Hyperlinks:** Only `http:`, `https:`, `mailto:` allowed; click always confirms full URL; `javascript:`, `data:`, `file:`, UNC `\\`, `ms-*` blocked.
- **CSV formula injection:** Stored CSV bytes remain untouched; derived exports escape leading `= + - @ \t \r` (and full-width variants) with `'` unless `--raw` is explicitly chosen.

---

## 5. Desktop native handoff (`apps/desktop-tauri`)

```text
<AppData>/tabular/v1/profiles/<profile-hash>/
  cache/<artifactId>/<revisionId>/<sha256>.<ext>   # immutable read cache
  edits/<sessionId>/work/Workbook.<ext>            # staged copy opened in Excel/LibreOffice
  edits/<sessionId>/captures/<captureId>.<ext>     # validated immutable snapshot awaiting upload
  edits/<sessionId>/scratch/                       # transient copy during stability verification
```

1. **Stage & Launch:** Prefer existing open draft (retaining original live `baseRev`). Copy bytes atomically to `work/Workbook.<ext>`, verify `handoffSafe`, register non-recursive `notify::recommended_watcher` on `work/`, acquire advisory lease (if online), then open via native OS registration (Launch Services bundle ID on macOS, registered Excel/Calc binary with literal path arg on Windows, `.desktop` ID on Linux, or Tauri Rust opener for Default App — never a shell command, never exposed to WebView).
2. **Capture & Stability Proof:** Ignore lock/temp files (`~$*.xlsx`, `.~lock.*.xlsx#`, `*.tmp`). On any directory event (plus 5 s fallback poll), run a **400 ms quiet timer** (max 2 s deferral), verify no-symlink regular file, observe `(fileId, size, mtime)` unchanged 250 ms apart, copy from open handle into `scratch/` with byte cap, validate ZIP/CSV, compute SHA-256 (dedup against last capture), atomically rename into `captures/<captureId>.<ext>`, commit SQLite journal row with stable `operationId`, then upload serially to `drafts.saveRevision`.
3. **Crash / Quit / Profile Switch:** Pending captures survive crashes and reconcile from the SQLite journal on restart with the same `operationId`s. Account switch or sign-out halts watchers, invalidates handles, and preserves profile isolation.

---

## 6. Agent HTTP routes (`/agent/v1/sheets.*`), CLI (`rumik sheet`) & MCP surface

- **Agent HTTP routes (`convex/lib/agentRoutes.ts`, `rmk_` bearer key):** `POST /agent/v1/sheets.list`, `sheets.get`, `sheets.createDraft`, `sheets.saveDraftRevision`, `sheets.discardDraft`, `sheets.downloadTicket`, `sheets.leaseAcquire`, `sheets.leaseRelease`. All content-class only (`tests/functionClasses.test.ts` + `tests/agentRoutes.test.ts`); publishing stays member-only (`governance`).
- **CLI (Layer 8b composition root, shares `@rumik/domain` + `@rumik/application` + Bun WASM worker):**
  `ls`, `info`, `read` (`--sheet`, `--range`, `--format csv|json|table`, escaped by default), `pull` (`--lock`, sidecar `.rumik/sheets/<id>.json`), `push` (creates new or saves **private draft**; `--publish` chains with digest for member credentials), `draft ls|show|discard`, `diff` (prints `digest`), `publish` (`--digest`, `--ack-leases`), `rollback`, `conflict-copy`, `log`, `lease acquire|renew|release|break`, `export --format csv` (derived one-way), plus `edit` & `rebase` in Unit 11. Deterministic `--json` envelope and exit codes `0..8`.
- **MCP (local stdio, read/write split, draft-by-default):**
  - Read (`readOnlyHint: true`): `sheet_list`, `sheet_describe`, `sheet_read_range`, `sheet_search`, `sheet_diff`, `sheet_history`, `sheet_draft_status`.
  - Write (`destructiveHint: false`, drafts only): `sheet_draft_from_file`, `sheet_draft_discard`, `sheet_lease_acquire`, `sheet_lease_release` (+ `sheet_draft_edit_cells`, `sheet_rebase_draft` in Unit 11).
  - Never exposes force-publish to agents; every read response includes `"contentTrust": "untrusted_workspace_data"`.

---

## 7. Acceptance criteria (mapped to execution units)

- **AC-T1 (Phase 0.7 Spike):** IronCalc WASM gzip ≤ 1.1 MiB, zero tabular bytes on unrelated routes, ≥ 95% non-volatile corpus accuracy (100% mandatory dogfood subset), 50k-row scroll ≥ 58 fps / ≤ 1,500 mounted cells, real Excel/LibreOffice save capture verified (or explicit Plan B documented).
- **AC-T2 (Security & Server Authority):** All malicious fixtures (T1–T44, T45–T52) reject deterministically on both client and server with zero IronCalc calls, zero network egress, zero draft/blob leakage (T81–T88), and `guardCoverage.test.ts` + `functionClasses.test.ts` + `agentRoutes.test.ts` all green.
- **AC-T3 (Private Drafts, Diff & Atomic Publish):** Private drafts stay invisible to other workspace members; cell-by-cell diff paginates 50k changes deterministically with stable `digest`; `Publish` enforces `baseRev`, `draftSeq`, `reviewedDiffDigest`, and atomic mixed `Changeset` commit (T71–T76, T83–T96).
- **AC-T4 (Desktop Native Handoff & Recovery):** Real saves in Excel/LibreOffice produce exactly one private draft revision per settled save, ignore lock files, advertise advisory leases, and recover cleanly across kill/restart (Unit 10 matrix).
- **AC-T5 (Agent Routes, CLI & MCP Parity):** `/agent/v1/sheets.*`, CLI, and MCP consume the exact same contracts, enforce output budgets and `contentTrust`, keep format immutability, and default agent writes to private drafts (T97–T102).
