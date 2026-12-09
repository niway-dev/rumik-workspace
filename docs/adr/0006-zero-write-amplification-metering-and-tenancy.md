# ADR-0006: Zero-Write-Amplification Usage Metering, Bridge Multi-Tenancy, and Tenant Migration

- **Status:** proposed (2026-12-08 — 90% ready for Fable review)
- **Decides:** How to measure per-tenant Convex resource consumption without inflating DB writes, how to scale from shared pool to isolated/BYOC deployments, and how to migrate tenants safely.

## Context

Pricing is strictly **usage-based with unlimited users and agents** (no per-seat pricing). To keep managed cloud margins sustainable (target 70–80% gross margin hypothesis) and decide when to move heavy tenants out of the shared pool, usage attribution per workspace/tenant must exist from the MVP. However, writing a counter row into Convex on every read query would create severe write amplification and inflate the exact Convex costs we are trying to control.

## Decision

1. **Zero-Write-Amplification Metering via Convex Log Streams:**
   - **Primary telemetry source (Managed / Pro deployments):** Enable **Convex Log Streams** routed to a lightweight ingestion webhook (or Axiom/ClickHouse pipeline in the Control Plane).
   - Convex `function_execution` log stream events already report exact provider-side metrics per execution: `database_io_read_bytes`, `database_io_write_bytes`, `execution_time_ms`, `action_memory_used_mb`, file storage read bytes, and network egress.
   - Inside Convex functions, emit a **single compact structured log line** containing only non-sensitive correlation metadata (`{ "_m": 1, "ws": workspaceId, "act": actorType, "op": opClass }`) — **zero PII, zero payloads, zero extra DB writes**.
   - The external Metering Aggregator joins the correlation tag with the `function_execution` resource fields by `request_id`, rolls up hourly/daily `UsageBucket` totals per workspace, and reconciles monthly against the real Convex invoice (explicitly separating _estimated live telemetry_ from _reconciled billable usage_).
   - **Fallback for Self-Hosted / Free Convex (where Log Streams aren't enabled):** Lightweight in-memory/batched mutation-side counters (periodic flush per time window, never per-query writes) for coarse workspace visibility only.
2. **Bridge Multi-Tenancy Model:**
   - **Shared Pool (`hostingMode: "shared"`):** Small/medium managed tenants share a Convex Professional (S256) deployment with strict logical isolation (`workspaceId` on every table/index and server-enforced query guards).
   - **Isolated Deployment (`hostingMode: "isolated"`):** High-consumption or compliance-sensitive managed tenants get their own dedicated logical Convex deployment (not physical bare-metal unless on Convex Enterprise).
   - **Customer-Owned BYOC (`hostingMode: "customer-owned"`) & Self-Hosted (`"self-hosted"`):** Tenant owns and pays their own Convex Cloud or Docker deployment directly; optional Niway management fee covers upgrades, monitoring, and support.
3. **Migration Triggers (Initial Hypotheses to Validate in Phase 0/2):**
   - Evaluate isolation when a shared tenant sustains ≥ $50/mo attributable cost, ≥ 15% of pool capacity, ≥ 25M calls/mo, ≥ 250 GB DB I/O, or requests isolation.
   - Prioritize isolation at ≥ $100/mo attributable cost, ≥ 25% of pool capacity, ≥ 100M calls/mo, ≥ 500 GB DB I/O, or noisy-neighbor impact.
   - Never treat raw user count alone as a trigger (50 active agents can out-consume 1,000 passive humans).
4. **Safe Tenant Migration Protocol (`routingEpoch` + Single-Writer Cutover):**
   1. Provision destination deployment & verify identical `schemaVersion`.
   2. Snapshot tenant rows (filtered strictly by `workspaceId`, preserving `logicalId`, `headRev`, `workspaceSeq`, and attachments).
   3. Import into target & verify record counts, foreign-key integrity (`logicalId` references), and file checksums.
   4. Brief write-freeze (`status: "migrating"` rejects mutations with retryable `503 MIGRATING`, while local-first clients safely buffer edits in outbox).
   5. Apply final delta since snapshot (`workspaceSeq > snapshotSeq`).
   6. Atomically flip Control Plane `WorkspaceDeployment` (`deploymentUrl`, increment `routingEpoch`).
   7. Clients reconnect to new deployment, replay buffered outbox idempotently (`operationId`), and resume incremental sync.
   8. Retain source tenant snapshot read-only for rollback window (e.g., 7 days) before secure purge.

## Alternatives Rejected

- **Writing metering records to Convex tables on every query:** Self-defeating write amplification and extra Convex DB I/O costs.
- **Silo-only (one Convex deployment per free/starter customer):** Operational sprawl and minimum cost floor make $9–$29/mo plans unviable.
- **Dual-write active-active migration:** High split-brain risk without clear benefit over a short (< 10 s) write-freeze masked by local-first outbox buffering.

## Consequences

- Accurate per-tenant cost attribution with near-zero overhead on Convex DB I/O.
- Note: Log Stream egress itself has a small Convex data egress cost; verify exact bytes/event and cost in Phase 0 benchmark (keep structured tag < 100 bytes and filter/batch in ingestion).
- Spending limits and soft-throttling degrade gracefully (e.g., pause non-essential webhooks/agents, keep reading and full export always unlocked — never lose user data).

## Non-goals

- Real-time sub-second hard billing cutoffs mid-mutation.
- Supporting automated live migration across incompatible major schema versions without a prior upgrade step.

## Reopen Condition

Reopen if Convex introduces native per-tenant metering labels in Platform APIs or if Phase 0 measurement shows Log Stream egress costs exceed 2% of attributable tenant Convex spend.
