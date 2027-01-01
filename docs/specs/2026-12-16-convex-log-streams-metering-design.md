---
title: Convex Log Streams Metering, Agent Read Cost Audit, and Non-Seat Billing Attribution
status: draft
date: 2026-12-16
owner: Cristian Sotomayor
---

# Convex Log Streams Metering, Agent Read Cost Audit, and Non-Seat Billing Attribution

> Status: **Draft spec for owner review and Phase 0 validation.** M1 (compact `<100`-byte
> correlation tags + `agentRoutes.ts` read-path `touchKey` cost fix) is clean and self-contained.
> Two things ship in M1, and they differ in how they are gated:
>
> - **Tag emission is strictly opt-in:** `emitMeterTag` writes nothing unless
>   `METERING_LOG_STREAMS="true"`, so a deployment that leaves it unset sees zero new log lines.
> - **The `touchKey` read-path throttle and the internal `agentQuery` envelope
>   (`{ data, _agentMeta }`) are unconditional.** They are safe without a flag because
>   `lib/agentRoutes.ts` is the only caller of an agent read and strips `_agentMeta` before the HTTP
>   response, so no client ever sees it; the throttle only skips a mutation whose DB patch the
>   60-second guard in `touchKeyRow` would have skipped anyway.
>
> M2–M5 are code-only stacked PRs (no live deploy, no billing activation). The Section 6 spikes gate
> the **live** steps that follow them: enabling `METERING_LOG_STREAMS="true"` on a shared pool and
> deploying the M3 ingestion Worker (S1, S2), then turning on M4 reconciliation, M5 enforcement
> (`USAGE_DEGRADATION_ENFORCED="true"`) and publishing any price (S3).

---

## 1. Context, Owner Direction, and Separation of Facts

### 1.1 Owner's direction (approved intent)

From `docs/08-pricing-and-unit-economics.md`, `docs/09-usage-metering.md`,
`docs/11-decisions-and-open-questions.md`, and `docs/architecture.md`:

- **No seat-based pricing:** Unlimited human members and unlimited AI agents per workspace. Revenue
  comes from commercial services (managed cloud, managed BYOC, optional enterprise pack outside the
  open-source core), never per-seat gates.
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
- **Open-source core stays independent of Niway:** BYOC and self-hosted deployments must run cleanly without
  calling any Niway billing/telemetry service or incurring unrequested log noise/cost.
- **Do not publish prices before measuring:** Real pricing tiers and unit definitions wait for 2
  weeks of dogfooding and measured metering data.

### 1.2 Verified codebase facts (audited on `main`, 2026-12-16)

1. **Workspace guard coverage is complete and statically enforced:**
   - Every public Convex function is either wrapped by `guardedQuery` / `guardedMutation`
     (`packages/convex-api/convex/lib/guard.ts`), or explicitly listed in
     `PUBLIC_ALLOWLIST` (`packages/convex-api/convex/lib/publicAllowlist.ts`, 6 identity/unauth
     entries: `auth:getCurrentUser`, `auth:getAuthProviders`, `invitations:previewInvitation`,
     `invitations:acceptInvitation`, `workspaces:createWorkspace`, `workspaces:listMyWorkspaces`).
   - Enforced by `packages/convex-api/tests/guardCoverage.test.ts` and
     `packages/convex-api/tests/functionClasses.test.ts`.
   - `computeAuth` (`lib/guard.ts`) verifies workspace existence and active membership before
     returning `Access` with a verified UUIDv7 `workspaceId` (36 ASCII bytes) and `actor.kind`.
2. **Agent API entry points are centralized in one route table and two wrappers:**
   - All 20 `/agent/v1/*` routes live in `AGENT_ROUTES`
     (`packages/convex-api/convex/lib/agentRoutes.ts`), registered by `agentRoute` in `packages/convex-api/convex/http.ts`.
   - All internal agent handlers in `packages/convex-api/convex/agentApi.ts` use `agentQuery` (9 read
     handlers) or `agentMutation` (11 write handlers) from `lib/agentGuard.ts`.
   - `computeAgentAccess` (`lib/guard.ts`) already loads the `agentKeys` row (including
     `workspaceId` and `lastUsedAt`) inside every `agentQuery`, `agentMutation`, and
     `agentAuth.debitWrite`.
   - `tests/agentRoutes.test.ts` enforces the agents feature's AC6 and AC7 from `docs/features/agents.md` (not this spec's `AC6`/`AC7`): AC6 (no `ctx.auth` / `getUserIdentity` /
     `requireVerifiedIdentity` in transport files) and AC7 (every HTTP route is Better Auth or in
     `AGENT_ROUTES`; every `__rumikGuard: "agent"` handler is listed; every model function is
     `content`).
3. **Confirmed cost bug in the read branch of `agentRoute` (`lib/agentRoutes.ts`) (`touchKey` read-path amplification):**
   - Before the M1 fix, every `/agent/v1/*` read executed:
     1. `httpAction` (registered by `agentRoute` in `lib/agentRoutes.ts`) — 1 function call.
     2. `ctx.runQuery(def.handler, args)` (in `agentRoute`) — 1 query call (already reads
        `agentKeys` in `computeAgentAccess`).
     3. `await ctx.runMutation(internal.agentAuth.touchKey, { keyHash })` (in `agentRoute`) —
        **1 unconditional mutation call + 1 extra `agentKeys` index read + 1 extra Log Stream
        `function_execution` event + 1 extra sequential round-trip latency on EVERY read**, even
        though `touchKeyRow` (`agentAuth.ts`) skips the `db.patch` for 59.9 seconds out of
        every minute!
   - A secondary minor inefficiency also existed in `agentAuth.debitWrite` (`agentAuth.ts`):
     `computeAgentAccess` loaded `agentKeys`, and then `touchKeyRow` re-queried `agentKeys` on
     every write even when `lastUsedAt` was still fresh.
4. **Background system jobs that carry a `workspaceId`:**
   - `leases:expire` (`packages/convex-api/convex/leases.ts`) loads `issueLeases` (has
     `row.workspaceId`).
   - `docsCollab:materializeOt` (`packages/convex-api/convex/docsCollab.ts`) runs every 5
     seconds during active OT sessions and loads `docs` (has `doc.workspaceId`).
   - `docsCollab:pruneOtEpoch` (`docsCollab.ts`), `invitations:isInvitationDeliverable`, and
     `emailActions:*` do not currently pass `workspaceId` in args (low-volume; attributed via shared
     pool reconciliation unless volume warrants passing `workspaceId`).
5. **Existing opt-in deployment flag pattern:**
   - `packages/convex-api/convex/lib/trialQuotas.ts` uses `TRIAL_SANDBOX_MODE === "true"` so managed
     deployment policies stay strictly off on BYOC and self-hosted deployments.

### 1.3 Hypotheses to validate before activating M3–M5 live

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

In the read branch of `agentRoute` in `packages/convex-api/convex/lib/agentRoutes.ts` (before M1):

```ts
const data = await ctx.runQuery(def.handler, args);
try {
  await ctx.runMutation(internal.agentAuth.touchKey, { keyHash });
} catch { ... }
return okResponse(data);
```

Although `touchKeyRow` (`agentAuth.ts`) skipped `ctx.db.patch` when
`now - key.lastUsedAt < 60_000`, the `httpAction` still invoked the `touchKey` **mutation** on every
single read:

| Metric per 600 reads/min (10 req/s polling loop)         |                    Before fix |               After M1 fix |   Reduction |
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

### 3.2 Clean M1 fix (implemented)

1. `computeAgentAccess` (`lib/guard.ts`) **already loads the `agentKeys` row**. Expose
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

> **Gating note:** items 1–6 above are unconditional; only tag emission is behind
> `METERING_LOG_STREAMS`. The envelope never leaves the Convex deployment: `agentRoute` is the sole
> caller of `agentQuery` and returns `result.data` only. `agentQuery` is typed to return
> `AgentReadEnvelope<T>` and `AgentRouteDef` types read handlers against it, so the compiler rejects
> a read route wired to a handler that does not build the envelope.

**Why return raw `lastUsedAt` (not a boolean `needsTouch`) from `agentQuery`?**

- Pure DB state makes the query result **100% cache-safe**: even if Convex serves `agentQuery` from
  query cache while `agentKeys` is unchanged, `httpAction` compares `lastUsedAt` against live
  `Date.now()`, so `touchKey` still fires right after the 60-second window expires.
- Zero mutable in-memory state in isolates → deterministic across cold starts, multi-isolate routing,
  and fake-timer unit tests.

### 3.3 Future defense against abusive agent read floods (post-M5 backlog)

M1 eliminates `touchKey` amplification while preserving `docs/features/agents.md`'s rule ("only
writes are rate limited" so reads never write a bucket row). If a buggy agent polls `issues.list` at
100 req/s, it still consumes `httpAction` + `agentQuery` calls. Future post-M5 mitigations (outside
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
     batches (~0.25 KB/call → 0.5%–0.7% overhead). Proceed to M3 as designed.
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
| **Recommendation**                   | **Build for M3 MVP** (commercial control plane, outside open-source core)                                               | Optional **Phase 0 quick-look** only if needed                                                | **Defer until >500M events/mo**                                |

### 4.4 Ingestion Worker Architecture & Monthly Invoice Reconciliation

> **License boundary (`docs/architecture.md`):** The ingestion Worker, D1 schema, R2 archive, and
> billing reconciliation live in the commercial control plane (outside the open-source `packages/*` core).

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

   - Deduplicate retried webhook batches via `ingested_batches (deployment, batch_hash, received_at)` keyed on `(deployment, batch_hash)`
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

## 6. Validation Plan (Phase 0 Spikes — Gate the Live Steps After M2–M5)

M2–M5 are code-only stacked PRs: they merge and pass `bun run verify` without a live deployment, so
the spikes do **not** block them. Do **not** do any of the following live steps until the listed
spikes pass:

- Enable `METERING_LOG_STREAMS="true"` on a shared managed pool, and deploy the M3 ingestion Worker
  (**S1** egress gate, **S2** cached-query rule).
- Activate M4 reconciliation against a real Convex invoice, enable M5 enforcement
  (`USAGE_DEGRADATION_ENFORCED="true"`) and publish any customer price (**S3** dogfooding
  reconciliation, on top of S1–S2).

The spikes:

| Spike                                                           | What to test                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Pass / Reopen Gate                                                                                                                                                                                                                                       |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **S1 — Live Convex Pro Log Stream Capture & `<2%` Egress Gate** | Enable `METERING_LOG_STREAMS=true` on a staging Convex Pro deployment with a custom webhook pointing at a capture collector (can reuse the built-in webhook collector in `packages/sync-react/scripts/bench-docs-ot-gates.ts --log-stream-port 8787` or a temporary Cloudflare Worker). Replay a synthetic 100k-call mixed workload (human `syncPull`, `issues.update`, `docsCollab`, agent polling `issues.list` + writes). Capture exact JSON schemas, measure uncompressed vs gzipped payload bytes, and read Convex dashboard egress delta. | **Pass:** (a) Exact `usage.*` + `console` + `request_id` fields documented; (b) `console` ↔ `function_execution` join rate `>= 98%`; (c) billed Log Stream egress `< 2%` of total Convex spend for Normal/Intensivo/Agent workloads. **Reopen if > 2%.** |
| **S2 — Cached Query & Reactive Subscription Audit**             | Subscribe 10 concurrent clients to `syncHeads`, `listTeamIssues`, and `docsPresence.list` during spike S1. Inspect `function.cached` and whether `console` tags emit on cached re-reads.                                                                                                                                                                                                                                                                                                                                                        | **Pass:** Zero double-counting of cached calls; clear rule documented for `function.cached: true` in the Worker aggregator.                                                                                                                              |
| **S3 — 2-Week Niway Dogfooding & Invoice Reconciliation**       | Run Niway's own team + coding agents on a metered deployment for 14 days; reconcile `usage_buckets_daily` against Convex's billing summary.                                                                                                                                                                                                                                                                                                                                                                                                     | **Pass:** Reconciliation drift `< 10%` (`0.90 <= factor <= 1.10`) across calls, DB I/O, and egress; empirical COGS/workspace feeds real non-seat tier numbers.                                                                                           |

---

## 7. Layers

Each row is one stacked PR built sequentially in its own `cs-cook` thread (one thread per layer;
dependent PRs stack via `gh stack`, never merged automatically; no external services deployed
without explicit owner authorization).

| #      | Goal                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Criteria  | Risk      | Depends on |
| ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------- | --------- | ---------- |
| **M1** | **Core correlation tags & agent read `touchKey` fix** _(shipped in PR #120)_: `convex/lib/metering.ts` (`<100` B opt-in tags via `METERING_LOG_STREAMS="true"`), wired into `guard.ts`, `agentGuard.ts`, `agentRoutes.ts`, `agentAuth.ts`, `leases.ts`, `docsCollab.ts`; throttle `touchKey` in `agentRoutes.ts` via `_agentMeta.lastUsedAt` and `shouldTouchAgentKey`.                                                                                                                                                                                                                                                                                                                                   | AC1–AC4   | 🟢 Low    | `main`     |
| **M2** | **Phase 0 metering benchmark & `<2%` egress gate CLI (`scripts/bench-metering-egress.ts`)**: reusable custom Log Stream webhook collector + JSONL analyzer verifying HMAC-SHA256, `console` ↔ `function_execution` `request_id` join rate (including cross-batch splits), `function.cached` accounting, uncompressed vs gzipped byte overhead, and pass/marginal/reopen `<2%` egress verdict across all 4 `docs/08` workload profiles; full unit tests wired into `bun run test:scripts`.                                                                                                                                                                                                                 | AC5–AC8   | 🟢 Low    | M1         |
| **M3** | **Commercial ingestion Worker + D1 `UsageBucket` + R2 raw archive (`ee/metering-worker`)**: standalone Cloudflare Worker outside the open-source core with Varlock `.env.schema` + `src/env.generated.ts`, constant-time HMAC-SHA256 verification, async gzipped R2 batch archival, normalized `function_execution` + `console` parser, `ingested_batches` idempotency, in-batch + `pending_correlations` (120 s TTL) `request_id` join, 5-min Cron flush to `__unattributed__`, batched D1 `usage_buckets_hourly` / `usage_buckets_daily` upserts, D1 SQL migrations, static license-boundary check (no `packages/*` or `apps/*` imports `ee/*`), and full Vitest suite with mock D1/R2. No live deploy. | AC9–AC15  | 🟡 Medium | M2         |
| **M4** | **Resting DB storage census & monthly Convex invoice reconciliation (`packages/convex-api` + `ee/metering-worker`)**: opt-in read-only `meteringCensus:workspaceStorageSnapshot` internal query in Convex (zero write amplification, gated by `METERING_LOG_STREAMS="true"`) + monthly reconciliation engine in `ee/metering-worker` writing immutable `invoice_reconciliations` and `usage_reconciled_monthly` rows (`status: "final"`), `>10%` drift alerting, and authenticated read APIs (`GET /v1/workspaces/:wsId/usage` + `GET /v1/operator/summary` with `>$50/$100` isolation flags).                                                                                                            | AC16–AC20 | 🟡 Medium | M3         |
| **M5** | **Graceful degradation quotas & Usage UI (`packages/convex-api` + `apps/fullstack-fn-and-convex`)**: opt-in `convex/lib/usagePolicy.ts` (active ONLY when `USAGE_DEGRADATION_ENFORCED="true"`, zero writes on reads) implementing the 75% / 90% / 100% Tier 1 (agent write throttle 60→10/min, `429 Retry-After`, `reason: "quota"`) / Tier 2 (pause agent writes, `QUOTA_EXCEEDED`) ladder while guaranteeing human reads, full exports, and governance recovery stay always open; plus Settings → **Usage & Quotas** web screen clearly separating **Live Estimated Telemetry** from **Reconciled Monthly Usage** (hidden on BYOC/self-hosted when unconfigured).                                       | AC21–AC26 | 🟠 High   | M4         |

Active execution order: **M1** (PR #120) → **M2** → **M3** → **M4** → **M5**.

---

## 8. Acceptance Criteria (`AC1`–`AC26`)

### Layer M1 — Core Foundation (PR #120)

- **AC1:** `formatMeterTag` produces `{"_m":1,"ws":...,"act":...,"op":...}` strictly `< 100` UTF-8 bytes (`<= 99`) for every valid `(act, op)` combination with a 36-char UUIDv7 `ws`, and rejects blank or oversized/multi-byte values that would reach `>= 100` bytes.
- **AC2:** Emission is strictly opt-in (`METERING_LOG_STREAMS === "true"`), produces zero tags when unset or on unauthenticated calls, leaks zero PII / `scopeKey` / secrets, and adds zero extra DB writes on reads.
- **AC3:** `agentRoutes.ts` strips `_agentMeta` before HTTP responses and invokes `internal.agentAuth.touchKey` at most once per `AGENT_KEY_TOUCH_INTERVAL_MS` (60 s) per key across rapid polling bursts; `debitWrite` skips redundant `agentKeys` lookups when fresh.
- **AC4:** `tests/metering.test.ts`, `tests/guardCoverage.test.ts`, `tests/functionClasses.test.ts`, `tests/agentRoutes.test.ts`, and `bun run verify` are green.

### Layer M2 — Phase 0 Benchmark & `<2%` Egress Gate CLI

- **AC5:** `scripts/bench-metering-egress.ts` verifies `x-webhook-signature` (`sha256=<hex>` HMAC-SHA256 in constant time) on incoming Log Stream webhook batches and records both raw uncompressed bytes and gzip-compressed bytes per batch.
- **AC6:** Analyzer correlates `console` meter tags (`_m === 1`) with `function_execution` events by `(deployment, request_id)` across both same-batch and cross-batch JSONL inputs, reporting join rate, unmatched `__unattributed__` ratio, and `function.cached` call separation.
- **AC7:** Gate evaluator computes marginal Log Stream egress cost against all 4 `docs/08` profiles (Ligero, Normal, Intensivo, Agentes intensivos) for both uncompressed and gzipped delivery, outputting a deterministic `PASS` (`<2%`) / `MARGINAL` / `REOPEN` JSON + Markdown report.
- **AC8:** Unit tests in `scripts/bench-metering-egress.test.ts` cover signature verification, field alias normalization (`database_read_bytes` / `database_io_read_bytes`), cross-batch correlation, cached queries, and gate verdicts; wired into `bun run test:scripts` and `bun run verify`.

### Layer M3 — Commercial Ingestion Worker + D1 + R2 (`ee/metering-worker`)

- **AC9:** `ee/metering-worker` lives cleanly outside the open-source `packages/*` and `apps/*`, includes its own Varlock `.env.schema` + committed `src/env.generated.ts`, has zero `vars` in `wrangler.jsonc` and no `.dev.vars`, and passes Varlock env codegen/check.
- **AC10:** A static boundary test enforces that no file under `packages/*` or `apps/*` imports from `ee/*` (preserving the open-source core invariant in `docs/architecture.md`).
- **AC11:** `POST /ingest/convex-logs` rejects invalid/missing `x-webhook-signature` with `401` using constant-time HMAC-SHA256 verification and deduplicates retried batches via `ingested_batches(deployment, batch_hash)`.
- **AC12:** Raw webhook batches are archived gzip-compressed to R2 under `logs/<deployment>/YYYY/MM/DD/HH/<batchHash>.ndjson.gz` via `ctx.waitUntil` without blocking the `200 OK` webhook acknowledgement.
- **AC13:** Same-batch `console` + `function_execution` pairs aggregate in memory and upsert into D1 `usage_buckets_hourly` (and `usage_buckets_daily`) in one batched SQL transaction per webhook POST; cross-batch stragglers buffer in `pending_correlations` (120 s TTL) and join when their partner arrives.
- **AC14:** Scheduled 5-minute Cron flushes expired unmatched `function_execution` rows from `pending_correlations` into `workspace_id = "__unattributed__"` and purges expired orphan `console` tags so the buffer stays bounded.
- **AC15:** D1 SQL migrations (`ee/metering-worker/migrations/`) and Vitest suite verify all ingestion paths, cross-batch joins, replay idempotency, malformed payload resilience, and zero PII persisted in D1; `bun run verify` passes.

### Layer M4 — Resting Storage Census & Monthly Invoice Reconciliation

- **AC16:** `packages/convex-api/convex/meteringCensus.ts` exports an internal read-only `workspaceStorageSnapshot` query (never public, zero DB writes, gated by `METERING_LOG_STREAMS === "true"`) returning per-workspace row counts and approximate resting byte totals across `issues`, `docs`, `bodies`, `docRevisionBodies`, `comments`, and `operations` (with cursor/bounded pagination to stay well under Convex read limits).
- **AC17:** `tests/guardCoverage.test.ts`, `tests/functionClasses.test.ts`, and `tests/modulePaths.test.ts` remain green with `meteringCensus.ts`.
- **AC18:** `ee/metering-worker` implements `reconcileMonthlyInvoice` combining Convex invoice line items (`billed_calls`, `billed_db_io_bytes`, `billed_db_storage_bytes`, `billed_file_storage_bytes`, `billed_egress_bytes`, `billed_action_gb_seconds`), `usage_buckets_daily`, and resting storage census snapshots to produce immutable `usage_reconciled_monthly` rows (`status: "final"`, linked to `invoice_id`).
- **AC19:** Reconciliation computes transparent per-resource allocation factors (`billed / attributed`), emits a structured `DRIFT_ALERT` whenever `|factor - 1.0| > 0.10`, and is idempotent per `(deployment, billing_month, invoice_id)`.
- **AC20:** Authenticated read endpoints `GET /v1/workspaces/:wsId/usage` (returning separated `estimated` vs `reconciled` series) and `GET /v1/operator/summary` (returning per-workspace attributed COGS, gross margin estimate, and `investigate` `>$50` / `prioritize` `>$100` isolation flags) pass unit & contract tests.

### Layer M5 — Graceful Degradation Quotas & Usage UI

- **AC21:** `packages/convex-api/convex/lib/usagePolicy.ts` is strictly opt-in (`USAGE_DEGRADATION_ENFORCED === "true"`); when unset (BYOC / self-hosted / local dev), every check returns immediately with zero DB reads or writes.
- **AC22:** A `serverOnly` `workspaceQuotas` table (updated only by an internal admin/sync mutation, never on reads) tracks each workspace's degradation tier (`normal | soft_cap | hard_cap`) and budget alert thresholds (`75%`, `90%`, `100%`).
- **AC23:** At `soft_cap`, agent write rate limit tightens from 60 to 10 writes/min returning `429 RATE_LIMITED` with `Retry-After` and `data: { reason: "quota" }`; at `hard_cap`, agent writes (`drafts:write`, `publish`, `lease`) return a typed `QUOTA_EXCEEDED` error with actionable copy.
- **AC24:** **Always-open invariant (tested explicitly):** even at `hard_cap`, every human read (`syncHeads`, `syncPull`, `bootstrapScope`, `fetchRoot`, `issues.*`, `docs.*`, `bodies.getBody`, `comments.list`), full export path, and governance mutation (`revokeAgentKey`, `updateWorkspace`, quota/plan management) succeeds without degradation.
- **AC25:** Web Settings → **Usage & Quotas** screen (`apps/fullstack-fn-and-convex`) renders **Live Estimated Usage** separately from **Reconciled Monthly Invoices**, human vs agent breakdown, 75%/90%/100% status banners, and BYOC export link; hides cleanly when metering API is unconfigured.
- **AC26:** Full `bun run verify` passes (including `guardCoverage`, `functionClasses`, `agentRoutes`, web build/type-check, and StyleX checks).
