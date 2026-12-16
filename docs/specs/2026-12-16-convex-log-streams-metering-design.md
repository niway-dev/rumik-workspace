---
title: Convex Log Streams Metering, Agent Read Cost Audit, and Non-Seat Billing Attribution
status: draft
date: 2026-12-16
owner: Cristian Sotomayor
---

# Convex Log Streams Metering, Agent Read Cost Audit, and Non-Seat Billing Attribution

> Status: **Draft spec for owner review and Phase 0 validation.** Layer 1 (compact `<100`-byte
> correlation tags + `agentRoutes.ts` read-path `touchKey` cost fix) is clean, self-contained, and
> implemented behind `METERING_LOG_STREAMS="true"` with zero behavioral change when unset. Layers
> 2–4 remain gated on the Phase 0 validation plan (Section 6) before committing to external
> infrastructure or publishing prices.

---

## 1. Context, Owner Direction, and Separation of Facts

### 1.1 Owner's direction (approved intent)

From `docs/08-pricing-and-unit-economics.md`, `docs/09-usage-metering.md`,
`docs/11-decisions-and-open-questions.md`, and `docs/architecture.md`:

- **No seat-based pricing:** Unlimited human members and unlimited AI agents per workspace. Revenue
  comes from commercial services (managed cloud, managed BYOC, optional enterprise pack outside the
  MIT core), never per-seat gates.
- **Metering without write amplification:** Usage attribution per workspace, actor type, and
  operation class comes from Convex Log Streams + a compact correlation tag reconciled against the
  actual Convex invoice — **never** from writing a counter row to Convex on every query/read.
- **Strict `<2%` egress gate:** Reopen the design if Log Stream egress exceeds **2%** of a tenant's
  attributable Convex spend, or if Convex ships native per-tenant metering attribution.
- **Separate live estimated telemetry from reconciled billable usage:** Live dashboards show
  estimated consumption; billing and overages use monthly usage reconciled against the real Convex
  invoice.
- **Graceful degradation — never lock users out of their data:** Spending limits and throttling
  degrade non-essential automation first and **always** keep reads and full workspace exports open.
- **MIT core stays independent of Niway:** BYOC and self-hosted deployments must run cleanly without
  calling any Niway billing/telemetry service or incurring unrequested log noise/cost.
- **Do not publish prices before measuring:** Real pricing tiers and unit definitions wait for 2
  weeks of dogfooding and measured metering data.

### 1.2 Verified codebase facts (audited on `main`, 2026-12-16)

1. **Workspace guard coverage is complete and statically enforced:**
   - Every public Convex function is either wrapped by `guardedQuery` / `guardedMutation`
     (`packages/convex-api/convex/lib/guard.ts:666-705`), or explicitly listed in
     `PUBLIC_ALLOWLIST` (`packages/convex-api/convex/lib/publicAllowlist.ts`, 6 identity/unauth
     entries: `auth:getCurrentUser`, `auth:getAuthProviders`, `invitations:previewInvitation`,
     `invitations:acceptInvitation`, `workspaces:createWorkspace`, `workspaces:listMyWorkspaces`).
   - Enforced by `packages/convex-api/tests/guardCoverage.test.ts` and
     `packages/convex-api/tests/functionClasses.test.ts`.
   - `computeAuth` (`guard.ts:75-137`) verifies workspace existence and active membership before
     returning `Access` with a verified UUIDv7 `workspaceId` (36 ASCII bytes) and `actor.kind`.
2. **Agent API entry points are centralized in one route table and two wrappers:**
   - All 20 `/agent/v1/*` routes live in `AGENT_ROUTES`
     (`packages/convex-api/convex/lib/agentRoutes.ts:40-254`), registered by `http.ts:13`.
   - All internal agent handlers in `packages/convex-api/convex/agentApi.ts` use `agentQuery` (9 read
     handlers) or `agentMutation` (11 write handlers) from `lib/agentGuard.ts`.
   - `computeAgentAccess` (`guard.ts:146-209`) already loads the `agentKeys` row (including
     `workspaceId` and `lastUsedAt`) inside every `agentQuery`, `agentMutation`, and
     `agentAuth.debitWrite`.
   - `tests/agentRoutes.test.ts` enforces AC6 (no `ctx.auth` / `getUserIdentity` /
     `requireVerifiedIdentity` in transport files) and AC7 (every HTTP route is Better Auth or in
     `AGENT_ROUTES`; every `__rumikGuard: "agent"` handler is listed; every model function is
     `content`).
3. **Confirmed cost bug in `agentRoutes.ts` L295–300 (`touchKey` read-path amplification):**
   - Before Layer 1 fix, every `/agent/v1/*` read executed:
     1. `httpAction` (`agentRoutes.ts:281`) — 1 function call.
     2. `ctx.runQuery(def.handler, args)` (`agentRoutes.ts:295`) — 1 query call (already reads
        `agentKeys` in `computeAgentAccess`).
     3. `await ctx.runMutation(internal.agentAuth.touchKey, { keyHash })` (`agentRoutes.ts:297`) —
        **1 unconditional mutation call + 1 extra `agentKeys` index read + 1 extra Log Stream
        `function_execution` event + 1 extra sequential round-trip latency on EVERY read**, even
        though `touchKeyRow` (`agentAuth.ts:10-22`) skips the `db.patch` for 59.9 seconds out of
        every minute!
   - A secondary minor inefficiency also existed in `agentAuth.debitWrite` (`agentAuth.ts:38-44`):
     `computeAgentAccess` loaded `agentKeys`, and then `touchKeyRow` re-queried `agentKeys` on
     every write even when `lastUsedAt` was still fresh.
4. **Background system jobs that carry a `workspaceId`:**
   - `leases:expire` (`packages/convex-api/convex/leases.ts:12-52`) loads `issueLeases` (has
     `row.workspaceId`).
   - `docsCollab:materializeOt` (`packages/convex-api/convex/docsCollab.ts:463-520`) runs every 5
     seconds during active OT sessions and loads `docs` (has `doc.workspaceId`).
   - `docsCollab:pruneOtEpoch` (`docsCollab.ts:673-681`), `invitations:isInvitationDeliverable`, and
     `emailActions:*` do not currently pass `workspaceId` in args (low-volume; attributed via shared
     pool reconciliation unless volume warrants passing `workspaceId`).
5. **Existing opt-in deployment flag pattern:**
   - `packages/convex-api/convex/lib/trialQuotas.ts` uses `TRIAL_SANDBOX_MODE === "true"` so managed
     deployment policies stay strictly off on BYOC and self-hosted deployments.

### 1.3 Hypotheses to validate before committing to Layers 3–4

- **H1 — Exact Convex Log Streams wire schema:** Verify exact JSON field names emitted by a live
  Convex Pro deployment on `function_execution` (`usage.database_read_bytes` vs
  `database_io_read_bytes`, `usage.database_write_bytes`, `usage.file_storage_read_bytes`,
  `usage.file_storage_write_bytes`, `usage.vector_index_*`, `execution_time_ms`,
  `usage.action_memory_used_mb` / `memory_used_mb`, `function.cached`, `function.request_id`,
  network egress fields) and `console` (`log_level`, `message`, `function.request_id`).
- **H2 — Log Stream egress billing & compression:** Verify whether Convex bills Log Stream webhook
  delivery as Data Egress (`$0.12/GB` on Pro), and whether Convex sends `Content-Encoding: gzip`
  batches or uncompressed JSON (this single variable decides whether shared-pool Log Streams are
  `~0.5%` or `~2.2%–2.8%` of spend; see Section 4.2).
- **H3 — Cached query `console` behavior:** Verify whether a cached Convex query execution
  (`function.cached: true`) replays `console` events to Log Streams, and how Convex bills cached
  queries (function call count + DB read bytes = 0).
- **H4 — Cross-batch split rate for `request_id`:** Measure what percentage of `console` and
  `function_execution` pairs arrive in the same webhook POST batch vs split across adjacent batches.
- **H5 — Current Convex pricing & quota aggregation:** Re-verify current Convex Professional
  pricing, included quotas per team vs per deployment, and action compute billing rates on
  `convex.dev/pricing` before publishing any customer pricing.

---

## 2. Pillar 1 — Zero Write-Amplification Correlation Tags (`<100` Bytes)

### 2.1 Tag schema and strict byte budget

Every instrumented Convex function execution emits **at most one** compact structured JSON line to
`console.log`:

```json
{"_m":1,"ws":"01900000-0000-7000-8000-000000000001","act":"member","op":"read"}
```

| Field | Type                                                                  | Purpose                                                                                                                                                                                        |    Max bytes |
| ----- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -----------: |
| `_m`  | literal `1`                                                           | Fast schema/version discriminator so the ingestion Worker ignores unrelated `console.log` lines (`[auth]`, `[email]`, `console.error`) without heuristics                                      | 6 (`"_m":1`) |
| `ws`  | UUIDv7 string                                                         | Verified logical `workspaceId` (never caller-supplied unverified input)                                                                                                                        |           36 |
| `act` | `"member" \| "agent" \| "system"`                                     | Matches `@rumik/domain/scope` `Actor["kind"]`; separates human vs AI agent vs background system consumption                                                                                    |            6 |
| `op`  | `"read" \| "write" \| "http" \| "rate_limit" \| "key_touch" \| "job"` | Coarse operation class; fine-grained function path (`sync:syncPull`, `agentApi:issuesList`, `docsCollab:submitSteps`) already rides on the paired `function_execution` event (`function.path`) |           10 |

**Exact UTF-8 byte calculation:**

- JSON framing `{"_m":1,"ws":"","act":"","op":""}` = **33 bytes**
- `ws` (UUIDv7) = **36 bytes**
- Subtotal = **69 bytes**
- Worst-case `act` (`"system"`, 6 B) + `op` (`"rate_limit"`, 10 B) = **16 bytes**
- **Actual emitted length:** **78–85 bytes** across all valid combinations — **15–22 bytes of
  headroom** below the `<100`-byte contract (`MAX_METER_TAG_BYTES = 99`).
- Runtime guard: `formatMeterTag` checks `TextEncoder().encode(line).byteLength <= 99` and returns
  `null` (skips emission) if a malformed/oversized `ws` would ever breach the cap.

### 2.2 Privacy and zero-PII invariants

By construction, `formatMeterTag` constructs a closed object with only `{ _m, ws, act, op }`. The
following **never** appear in meter logs:

- No PII: no `email`, `displayName`, `userId`, `tokenIdentifier`, `ip`, `userAgent`.
- No actor identifiers: no `memberId`, `agentId`, `keyId`, `keyPrefix`, `keyHash`, `leaseToken`.
- No `scopeKey`: matches `docs/09-usage-metering.md` ("el `scopeKey` no se registra: la atribución
  es por workspace, actor y clase de operación") so team/private structure never leaks to log sinks.
- No payloads, titles, issue keys, doc bodies, or function arguments.

### 2.3 Emission points (zero extra DB reads or writes)

All emission points reuse the `workspaceId` already resolved in memory by the existing auth/DB load:

| Entry point                               | File                                            | Tag (`act`, `op`)     | Extra DB ops |
| ----------------------------------------- | ----------------------------------------------- | --------------------- | -----------: |
| `guardedQuery`                            | `packages/convex-api/convex/lib/guard.ts`       | `member`, `read`      |            0 |
| `guardedMutation`                         | `packages/convex-api/convex/lib/guard.ts`       | `member`, `write`     |            0 |
| `agentQuery`                              | `packages/convex-api/convex/lib/agentGuard.ts`  | `agent`, `read`       |            0 |
| `agentMutation`                           | `packages/convex-api/convex/lib/agentGuard.ts`  | `agent`, `write`      |            0 |
| `agentRoute` (`httpAction`, read & write) | `packages/convex-api/convex/lib/agentRoutes.ts` | `agent`, `http`       |            0 |
| `agentAuth.debitWrite`                    | `packages/convex-api/convex/agentAuth.ts`       | `agent`, `rate_limit` |            0 |
| `agentAuth.touchKey`                      | `packages/convex-api/convex/agentAuth.ts`       | `agent`, `key_touch`  |            0 |
| `leases.expire`                           | `packages/convex-api/convex/leases.ts`          | `system`, `job`       |            0 |
| `docsCollab.materializeOt`                | `packages/convex-api/convex/docsCollab.ts`      | `system`, `job`       |            0 |

**Why emit in the function wrappers (`guardedQuery`, `agentQuery`, etc.) rather than inside
`buildGuardedCtx` / `wrapCtx`?**

- `buildGuardedCtx` can be called multiple times inside a single helper/batch mutation (e.g.,
  `model/linearImport:guardedFor`) or directly in unit tests. Emitting in the registered function
  wrappers guarantees **at most one meter tag per Convex `request_id`**.
- Emission happens **after** `computeAuth` / `computeAgentAccess` succeeds, so unauthenticated
  probing or invalid workspace IDs never emit tags or attribute attacker traffic to a victim
  workspace.

### 2.4 Deployment toggle (`METERING_LOG_STREAMS`)

Mirroring `TRIAL_SANDBOX_MODE === "true"` in `lib/trialQuotas.ts`:

- `isMeteringLogEnabled()` returns `true` **only** when `process.env.METERING_LOG_STREAMS === "true"`.
- **When unset (default for self-hosted, BYOC without Log Streams, single-tenant isolated
  deployments, and local dev):**
  - Zero `console.log` lines emitted → preserves Convex's 1,000-line dashboard log buffer, avoids
    doubling ingest costs for BYOC customers streaming error logs to Datadog/Axiom, and keeps
    `bun run test` output clean.
- **When `"true"` (managed multi-tenant shared pools, or Phase 0 dogfooding):**
  - Emits one `<100`-byte JSON tag per attributed execution.
- **Single-tenant isolated deployment optimization:** A deployment with `hostingMode: "isolated"`
  serves exactly one workspace. It can leave `METERING_LOG_STREAMS` unset and attribute 100% of its
  `function_execution` events (or Convex deployment billing directly) to that workspace with **zero**
  `console` event egress!

---

## 3. Pillar 2 — Agent Read Cost Audit (`agentRoutes.ts` `touchKey`)

### 3.1 Root cause and cost impact

In `packages/convex-api/convex/lib/agentRoutes.ts:295-301` (prior to Layer 1):

```ts
const data = await ctx.runQuery(def.handler, args);
try {
  await ctx.runMutation(internal.agentAuth.touchKey, { keyHash });
} catch { ... }
return okResponse(data);
```

Although `touchKeyRow` (`agentAuth.ts:19`) skipped `ctx.db.patch` when
`now - key.lastUsedAt < 60_000`, the `httpAction` still invoked the `touchKey` **mutation** on every
single read:

| Metric per 600 reads/min (10 req/s polling loop)         |                    Before fix |          After Layer 1 fix |   Reduction |
| -------------------------------------------------------- | ----------------------------: | -------------------------: | ----------: |
| `httpAction` calls / min                                 |                           600 |                        600 |          0% |
| `agentQuery` calls / min                                 |                           600 |                        600 |          0% |
| `touchKey` mutation calls / min                          |                       **600** |                      **1** | **-99.83%** |
| Total Convex function calls / min                        |                         1,800 |                      1,201 |  **-33.3%** |
| Redundant `agentKeys` DB reads / min                     |                           600 |                          1 | **-99.83%** |
| Redundant Log Stream `function_execution` events / min   |                           600 |                          1 | **-99.83%** |
| Monthly wasted calls for 1 runaway polling loop (24×30d) | **~25.9M calls (~$51.80/mo)** | **~43k calls (~$0.09/mo)** | **-99.83%** |

Plus every agent read previously suffered an extra sequential Convex mutation round-trip before
returning `200 OK`.

### 3.2 Clean Layer 1 fix (implemented)

1. `computeAgentAccess` (`guard.ts:152-209`) **already loads the `agentKeys` row**. Expose
   `lastUsedAt?: number` on `Access["agentKey"]` (zero extra DB reads).
2. Extract a pure shared predicate in `lib/guard.ts`:
   ```ts
   export const AGENT_KEY_TOUCH_INTERVAL_MS = 60_000;
   export function shouldTouchAgentKey(lastUsedAt: number | undefined, now: number): boolean {
     return lastUsedAt === undefined || now - lastUsedAt >= AGENT_KEY_TOUCH_INTERVAL_MS;
   }
   ```
3. `agentQuery` (`lib/agentGuard.ts`) wraps its internal return value in an internal-only envelope:
   `{ data, _agentMeta: { ws: access.workspaceId, lastUsedAt } }`.
4. `agentRoutes.ts` unwraps `result.data` before `okResponse(result.data)` (so `_agentMeta` never
   reaches HTTP clients), emits the `httpAction` meter tag using `result._agentMeta.ws`, and calls
   `internal.agentAuth.touchKey` **only** when
   `shouldTouchAgentKey(result._agentMeta.lastUsedAt, Date.now())` is `true`.
5. `touchKeyRow` (`agentAuth.ts`) keeps the same `shouldTouchAgentKey` check inside the mutation so
   a concurrent burst at the 60-second boundary still writes at most one DB patch.
6. `debitWrite` (`agentAuth.ts`) also checks `shouldTouchAgentKey(access.agentKey!.lastUsedAt, now)`
   before calling `touchKeyRow`, avoiding a redundant `agentKeys` index lookup on writes within the
   60-second window.

**Why return raw `lastUsedAt` (not a boolean `needsTouch`) from `agentQuery`?**

- Pure DB state makes the query result **100% cache-safe**: even if Convex serves `agentQuery` from
  query cache while `agentKeys` is unchanged, `httpAction` compares `lastUsedAt` against live
  `Date.now()`, so `touchKey` still fires right after the 60-second window expires.
- Zero mutable in-memory state in isolates → deterministic across cold starts, multi-isolate routing,
  and fake-timer unit tests.

### 3.3 Future defense against abusive agent read floods (Layer 4 backlog)

Layer 1 eliminates `touchKey` amplification while preserving `docs/features/agents.md`'s rule ("only
writes are rate limited" so reads never write a bucket row). If a buggy agent polls `issues.list` at
100 req/s, it still consumes `httpAction` + `agentQuery` calls. Future Layer 4 mitigations (outside
Convex DB, zero write amplification):

- **Edge read throttling at Cloudflare proxy/gateway** (for `api.rumik.dev` managed cloud): per-key
  sliding window in Cloudflare Rate Limiting / Durable Object before hitting Convex.
- **Optional `AGENT_KEY_TOUCH_INTERVAL_MS` tuning:** Increasing from 60 s to 5–15 min if "last used"
  UI precision of ~5 min is acceptable (requires updating `docs/features/agents.md` and
  `tests/agentHttp.test.ts` upon owner approval).

---

## 4. Pillar 3 — Convex Log Streams Payload, `<2%` Egress Gate & MVP Ingestion Stack

### 4.1 `function_execution` and `console` payload fields

Convex Log Streams (`docs.convex.dev/production/integrations/log-streams`, Pro+ plan) POST batched
JSON arrays to a custom webhook signed with `x-webhook-signature: sha256=<lowercase_hex>`
(HMAC-SHA256 over the raw request body).

**Fields expected in `function_execution` (exact wire keys to lock in Spike S1):**

- Correlation & identity: `topic: "function_execution"`, `timestamp`, `convex.deployment_name`,
  `convex.deployment_type`, `function.type` (`query | mutation | action | http_action`),
  `function.path` (e.g. `sync:syncPull`), `function.request_id`, `function.cached` (queries).
- Outcome & compute: `status` (`success | failure`), `execution_time_ms`,
  `usage.action_memory_used_mb` (actions).
- Resource usage (`usage.*`):
  - Database I/O: `database_read_bytes` / `database_io_read_bytes`, `database_write_bytes` /
    `database_io_write_bytes`, `database_read_documents`, `database_write_documents`.
  - File storage I/O: `file_storage_read_bytes`, `file_storage_write_bytes`.
  - Vector / search & network egress: `vector_index_read_bytes`, `vector_index_write_bytes`, and
    function network/egress bytes (exact key verified in Spike S1).

**Important gap — Flow vs. Stock metrics:**
Log Streams measure **flow** metrics (calls, DB I/O, compute, file reads/writes, egress). They do
**not** report **resting DB storage** (`database_storage_bytes`) or resting file storage per
workspace. Monthly billing attribution therefore combines:

1. **Log Streams** for all flow metrics (`calls`, `db_io`, `compute`, `egress`).
2. **Daily scheduled storage census** (1 lightweight read-only job per deployment, or incremental
   metadata tally reconciled weekly) for resting DB + file storage per `workspaceId`.

### 4.2 Quantitative `<2%` Egress Gate Analysis

**Per-call Log Stream payload size (both events combined):**

- `function_execution` event JSON: **~550 B** typical (~700 B conservative).
- `console` event JSON wrapping our 78–85 B tag (including JSON quote escaping + Convex envelope):
  **~420 B** typical (~480 B conservative).
- **Total uncompressed per instrumented call:** **~970 B (~1.0 KB) typical**, **~1.2 KB conservative**.
- **If Convex compresses webhook batches with gzip (~4× compression on repeated JSON keys/UUIDs):**
  **~250 B/call (0.25 KB/call)**.

Evaluating against the four synthetic 1,000-active-user scenarios in
`docs/08-pricing-and-unit-economics.md` (historical Convex Pro overage rates: `$2.00/M calls`,
`$0.20/GB DB I/O`, `$0.12/GB egress` — **unvalidated until Spike S1**):

| Scenario (`docs/08`)                            | Calls/mo | Partial Convex spend | Uncompressed LS egress (1.0 KB/call) |                  Marginal LS cost @ $0.12/GB | % of spend (Uncompressed) | % of spend (Gzip ~0.25 KB/call) |
| ----------------------------------------------- | -------: | -------------------: | -----------------------------------: | -------------------------------------------: | ------------------------: | ------------------------------: |
| **Ligero** (100/day)                            |     2.2M |                  $25 |                               2.2 GB | $0.00 _(fits in 50 GB base; $0.26 marginal)_ |   0.0% _(1.06% marginal)_ |         0.0% _(0.26% marginal)_ |
| **Normal** (500/day)                            |      11M |                  $61 |                                11 GB |                                    **$1.32** |     **2.16% (BREACH ⚠️)** |             **0.54% (PASS ✅)** |
| **Intensivo** (2k/day)                          |      44M |                 $186 |                                44 GB |                                    **$5.28** |     **2.84% (BREACH ⚠️)** |             **0.71% (PASS ✅)** |
| **Agentes intensivos** (5k/day)                 |     110M |                 $711 |                               110 GB |                                   **$13.20** |       **1.86% (PASS ✅)** |             **0.46% (PASS ✅)** |
| **Pure tiny-read worst case** ($2/M calls only) |       1M |                $2.00 |                           1.0–1.2 GB |                             **$0.12–$0.144** | **6.0%–7.2% (BREACH ❌)** |         **1.5%–1.8% (PASS ✅)** |

**Critical engineering finding:**

1. Keeping the tag under 100 bytes is necessary, **not** by itself sufficient if Convex bills Log
   Stream delivery at **uncompressed** egress rates (`$0.12/GB`), because Convex's own JSON wrapper
   around `function_execution` + `console` is ~900 bytes (~90% of the total).
2. Therefore, **Spike S1 MUST directly measure billed Convex egress delta** during a controlled
   100k-call burst with Log Streams enabled vs disabled:
   - **Case 1 (Pass < 2%):** Convex either excludes Log Streams from Data Egress or compresses
     batches (~0.25 KB/call → 0.5%–0.7% overhead). Proceed to Layer 3 as designed.
   - **Case 2 (Marginal 2%–3% on shared pools):** Keep Log Streams on shared pools, drop optional
     `httpAction` tag if needed (~15% reduction on agent traffic), and graduate heavy workspaces
     (`>$50/mo` per `docs/07`) to **isolated deployments** where `METERING_LOG_STREAMS=false`
     (zero `console` events; deployment-level invoice = exact workspace spend).
   - **Case 3 (Hard breach > 2% across the board):** Reopen the architecture per `docs/09` —
     evaluate Convex's Platform/Billing APIs, per-tenant isolated deployments for high-volume
     tiers, or waiting for Convex native tenant attribution.

### 4.3 MVP Ingestion & `UsageBucket` Stack Comparison

| Criterion                            | **Cloudflare Worker + D1 + R2 (Recommended MVP)**                                                                       | **Axiom (Native Sink)**                                                                       | **ClickHouse Cloud**                                           |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| **Stack alignment**                  | Native fit (Rumik already runs Cloudflare Workers + Varlock + CF Email)                                                 | Adds new vendor + billing account                                                             | Adds new vendor + cluster ops                                  |
| **Cost @ 1–10M events/mo**           | **$0–$5/mo** (Workers Paid $5/mo; D1 includes 50M writes/mo; R2 $0.015/GB-mo, $0 egress)                                | $0 Free (30d retention), **$25+/mo** Pro for longer retention                                 | **$50–$200+/mo** minimum                                       |
| **Cost @ 100M events/mo**            | **~$8–$15/mo** (batched HTTP POSTs + pre-aggregated hourly D1 upserts + ~20 GB gzipped R2 archive)                      | ~$25–$60+/mo                                                                                  | ~$100–$300/mo                                                  |
| **Exact `request_id` join + dedupe** | Full control: in-batch join + 120s D1 `pending_correlations` buffer + idempotent `(deployment, request_id)` dedupe      | Easy APL queries for ad-hoc exploration; requires separate rollup/export pipeline for billing | Strong SQL/materialized views; overkill before >500M events/mo |
| **Invoice auditability**             | Raw gzipped NDJSON batches archived in R2 (90d lifecycle) → deterministic replay if pricing/reconciliation rules evolve | Limited by plan retention window                                                              | Full replay from object storage                                |
| **Recommendation**                   | **Build for Layer 3 MVP** (commercial control plane, outside MIT core)                                                  | Optional **Phase 0 quick-look** only if needed                                                | **Defer until >500M events/mo**                                |

### 4.4 Ingestion Worker Architecture & Monthly Invoice Reconciliation

> **License boundary (`docs/architecture.md`):** The ingestion Worker, D1 schema, R2 archive, and
> billing reconciliation live in the commercial control plane (outside the MIT `packages/*` core).

**Webhook ingestion pipeline (`POST /ingest/convex-logs`):**

1. **Authenticate:** Verify `x-webhook-signature` (`sha256=<hex>`) against the per-deployment HMAC
   secret using constant-time comparison (`crypto.subtle.verify`). Reject invalid signatures with
   `401`.
2. **Archive raw batch (async):** Gzip and persist raw batch to R2
   (`logs/<deployment>/YYYY/MM/DD/HH/<batchHash>.ndjson.gz`) via `ctx.waitUntil` (90-day lifecycle).
3. **Correlate by `(deployment, function.request_id)`:**
   - Parse `console` events whose `message` starts with `{"_m":1,` into `{ ws, act, op }`. Ignore all
     other `console` messages (zero PII persisted in D1!).
   - Join with `function_execution` events in the same batch (~98%+ match rate expected).
   - For cross-batch stragglers, upsert into `pending_correlations (deployment, request_id,
kind, payload_json, expires_at)` (120 s TTL). When the partner event arrives, join and delete.
   - A 5-minute Cloudflare Cron flushes expired unmatched `function_execution` rows into
     `ws = "__unattributed__"`.
4. **Aggregate into `usage_buckets_hourly` (one batched D1 transaction per POST):**

   ```sql
   -- Primary key: (deployment, bucket_hour, workspace_id, actor_type, op_class)
   -- Columns: calls, cached_calls, error_calls, db_read_bytes, db_write_bytes,
   --          db_read_docs, db_write_docs, file_read_bytes, file_write_bytes,
   --          egress_bytes, exec_time_ms, action_gb_seconds, updated_at
   ```

   - Deduplicate retried webhook batches via `ingested_batches (batch_hash PRIMARY KEY, received_at)`
     so Convex retries never double-count usage.

**Monthly Convex Invoice Reconciliation:**

- **Live telemetry (`usage_buckets_hourly` / `usage_buckets_daily`):** Displayed to customers as
  **"Estimated usage (live telemetry)"**. Never billed directly.
- **Month-end close (`invoice_reconciliations` + `usage_reconciled_monthly`):**
  1. Import the finalized Convex monthly invoice totals per deployment (`billed_calls`,
     `billed_db_io_bytes`, `billed_db_storage_bytes`, `billed_file_storage_bytes`,
     `billed_egress_bytes`, `billed_action_compute`).
  2. Compute the transparent allocation ratio per resource:
     `factor_r = billed_r / sum_ws(attributed_r)` (absorbing `__unattributed__` overhead such as
     Better Auth login calls and unauthenticated rejections proportionally, or flat-allocating auth
     overhead).
  3. **Drift alarm:** Alert operators automatically if `|factor_r - 1.0| > 0.10` (indicates missing
     correlation tags, dropped batches, or unexpected unattributed spend).
  4. Write immutable `usage_reconciled_monthly` records (`status = "final"`, `invoice_id`,
     `reconciled_at`) used for billing, COGS/margin reporting, and isolation recommendations.

---

## 5. Pillar 4 — Graceful Degradation & Non-Seat Pricing Input

### 5.1 Feeding reconciled metrics into non-seat pricing (hypotheses — not published prices)

Raw Convex primitives (`database_read_bytes`, `action_gb_seconds`) are great for COGS accounting
but terrible customer-facing pricing units. Reconciled `usage_reconciled_monthly` data (broken down
by `act: "member" | "agent" | "system"` and `op`) feeds three comprehensible non-seat levers:

1. **Workspace Capacity Tier (base monthly price, unlimited humans & agents):**
   - Sized around pooled COGS profiles measured in dogfooding (e.g., included monthly **Workspace
     Operations** + **DB/File Storage**), ensuring 70–80% gross margin target (`docs/08`).
2. **Elastic Agent & Automation Quota (`act = "agent"`):**
   - Directly meters AI agent workload (`agent_ops` + agent DB I/O). A 5-person team running 50
     heavy coding agents pays fairly for agent load without taxing a 30-person human team with
     seat fees.
3. **Managed Isolation / BYOC Graduation (`docs/07`):**
   - Operator dashboard flags shared-pool workspaces exceeding sustained COGS thresholds (initial
     hypothesis: `>$50/mo` investigate, `>$100/mo` prioritize) for transparent migration to an
     isolated deployment or BYOC (`customer-owned` + flat management fee).

### 5.2 Graceful Degradation Ladder (Data-Preserving, Always-Open Reads & Exports)

Hard mid-mutation cutoffs and data lockouts are permanently rejected (`docs/09`). When a managed
workspace configures a spending limit (or hits a hard tier cap without overage enabled):

| Threshold                       | System Action                                                                                                                                               | Always Open (Never Degraded)                                                                                                                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **75% of budget**               | In-app banner + owner email alert. Full speed.                                                                                                              | Everything                                                                                                                                                                                                                                    |
| **90% of budget**               | Warning alert + projected month-end spend + 1-click cap adjustment. Full speed.                                                                             | Everything                                                                                                                                                                                                                                    |
| **100% (Tier 1 soft cap)**      | Pause non-essential outbound webhooks & scheduled automations; tighten agent write bucket (e.g., 60 → 10 writes/min, `429 Retry-After`, `reason: "quota"`). | All human reads & writes, agent reads, full exports                                                                                                                                                                                           |
| **100%+ hard cap (no overage)** | Pause agent writes (`drafts:write`, `publish`, `lease`) with actionable error; pause bulk imports / large uploads.                                          | **All human reads (`syncPull`, `bootstrapScope`, `docs.get`, `issues.*`), full workspace export (`.md` + JSON / BYOC snapshot), local-first SQLite replica, and governance mutations (raise cap, switch to BYOC, revoke runaway agent keys)** |

---

## 6. Validation Plan (Phase 0 Spikes — Run Before Committing to Layers 3–4)

Do **not** deploy production billing or publish prices until Spikes S1–S3 pass:

| Spike                                                           | What to test                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Pass / Reopen Gate                                                                                                                                                                                                                                       |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S1 — Live Convex Pro Log Stream Capture & `<2%` Egress Gate** | Enable `METERING_LOG_STREAMS=true` on a staging Convex Pro deployment with a custom webhook pointing at a capture collector (can reuse the built-in webhook collector in `packages/sync-react/scripts/bench-docs-ot-gates.ts --log-stream-port 8787` or a temporary Cloudflare Worker). Replay a synthetic 100k-call mixed workload (human `syncPull`, `issues.update`, `docsCollab`, agent polling `issues.list` + writes). Capture exact JSON schemas, measure uncompressed vs gzipped payload bytes, and read Convex dashboard egress delta. | **Pass:** (a) Exact `usage.*` + `console` + `request_id` fields documented; (b) `console` ↔ `function_execution` join rate `>= 98%`; (c) billed Log Stream egress `< 2%` of total Convex spend for Normal/Intensivo/Agent workloads. **Reopen if > 2%.** |
| **S2 — Cached Query & Reactive Subscription Audit**             | Subscribe 10 concurrent clients to `syncHeads`, `listTeamIssues`, and `docsPresence.list` during spike S1. Inspect `function.cached` and whether `console` tags emit on cached re-reads.                                                                                                                                                                                                                                                                                                                                                        | **Pass:** Zero double-counting of cached calls; clear rule documented for `function.cached: true` in the Worker aggregator.                                                                                                                              |
| **S3 — 2-Week Niway Dogfooding & Invoice Reconciliation**       | Run Niway's own team + coding agents on a metered deployment for 14 days; reconcile `usage_buckets_daily` against Convex's billing summary.                                                                                                                                                                                                                                                                                                                                                                                                     | **Pass:** Reconciliation drift `< 10%` (`0.90 <= factor <= 1.10`) across calls, DB I/O, and egress; empirical COGS/workspace feeds real non-seat tier numbers.                                                                                           |

---

## 7. Small Backlog with Acceptance Criteria

### Layer 1 — Core Foundation (Implemented in this PR)

- **L1.1 Compact `<100`-byte correlation tag helper (`packages/convex-api/convex/lib/metering.ts`):**
  - _AC:_ Pure `formatMeterTag` emits `{"_m":1,"ws":...,"act":...,"op":...}` strictly `< 100` UTF-8
    bytes (`<= 99`); rejects empty/oversized `ws`; zero PII, zero `scopeKey`, zero DB ops; opt-in
    via `METERING_LOG_STREAMS="true"`.
- **L1.2 Wire emission into `guard.ts`, `agentGuard.ts`, `agentRoutes.ts`, `agentAuth.ts`, `leases.ts`, `docsCollab.ts`:**
  - _AC:_ Every workspace-guarded query/mutation, agent HTTP/query/mutation/rate-limit/key-touch,
    and workspace-scoped system job emits exactly one `<100`-byte tag when
    `METERING_LOG_STREAMS="true"` and zero tags when unset; unauthenticated calls emit zero tags;
    `tests/guardCoverage.test.ts`, `tests/functionClasses.test.ts`, and `tests/agentRoutes.test.ts`
    all stay green.
- **L1.3 Fix `agentRoutes.ts` read-path `touchKey` mutation amplification:**
  - _AC:_ `agentQuery` returns internal `_agentMeta` (`ws`, `lastUsedAt` from the already-loaded
    `agentKeys` row); `agentRoutes.ts` strips `_agentMeta` before HTTP output and invokes
    `internal.agentAuth.touchKey` **only** when `lastUsedAt` is unset or `>= 60_000` ms old;
    verified by unit tests proving repeated reads within 60 s invoke `touchKey` at most once (zero
    redundant mutation calls) while refreshing after 60 s.

### Layer 2 — Phase 0 Validation Spikes (Next)

- **L2.1 Execute Spikes S1 & S2** on a Convex Pro staging deployment; record measured wire schema,
  gzip ratio, cached-query behavior, and `<2%` egress gate result in this spec (and record approved
  architectural decisions in `docs/architecture.md`).
- **L2.2 Execute Spike S3** (2-week Niway dogfooding) to measure real workspace COGS and drift.

### Layer 3 — Commercial Control-Plane Ingestion & Reconciliation (Post-Spike Approval)

- **L3.1 Cloudflare Worker webhook receiver** with HMAC-SHA256 verification, R2 raw gzip archive,
  in-batch + `pending_correlations` `request_id` join, batch idempotency, and batched D1
  `usage_buckets_hourly` upserts.
- **L3.2 Daily resting storage census + monthly Convex invoice reconciliation job** producing
  immutable `usage_reconciled_monthly` rows with `>10%` drift alerting.

### Layer 4 — Customer & Operator Dashboards + Graceful Degradation

- **L4.1 Customer usage screen** (live estimated telemetry vs reconciled monthly invoice, 75%/90%
  alerts, configurable spending limit) and **Operator COGS/margin dashboard** (margin per tenant,
  isolation recommendations).
- **L4.2 Graceful degradation policy enforcement** (Tier 1/Tier 2 soft caps on webhooks & agent
  writes with always-open reads, full exports, and governance recovery).
