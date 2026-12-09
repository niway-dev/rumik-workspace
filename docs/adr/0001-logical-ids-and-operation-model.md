# ADR-0001: Stable Logical IDs, Revision Model, and Operation Log

- **Status:** proposed (2026-12-08 — 90% ready for Fable review). Amendment pending implementation: [one scope per row](0009-one-scope-per-row-drives-permissions-and-sync.md) adds `scopeKey` to operations and Member, Team, View and Sprint to the entity list; [workspace-wide issue keys](0010-issue-keys-are-workspace-wide-and-survive-team-moves.md) index human keys per workspace only.
- **Decides:** Entity identity, ordering authority, revision tracking, soft deletes, and idempotency across offline clients and Convex deployments.

## Context

The system must support offline creation (Web, Desktop, Mobile, CLI), idempotent retries, agent batch changesets, revision history, full exports, and migrating a tenant from a shared Convex pool to an isolated or BYOC deployment. Convex internal `_id` values are deployment-specific and generated on the server, so coupling relations or sync checkpoints to `_id` breaks offline creation and tenant portability.

## Decision

1. **Portable Logical IDs (`UUIDv7` / `ULID`):** Every domain entity (`Workspace`, `Project`, `Issue`, `Doc`, `Comment`, `Dependency`, `Skill`, `Playbook`, `Changeset`, `Operation`, `Attachment`) carries a client-generatable, globally unique, time-sortable `logicalId` (UUIDv7) as its primary external and relational key. Human keys (e.g., `NIW-142`) are mutable display aliases indexed per workspace/project, never foreign keys.
2. **Server-Authoritative Monotonic Sequence (`workspaceSeq`):** Each workspace maintains a monotonically increasing server-assigned `workspaceSeq` counter incremented on every committed live operation. Clients never use local wall clocks for ordering or sync cursors.
3. **Entity Revisions (`headRev`):** Every mutable entity stores an integer `headRev` (incremented on every committed live mutation) plus `updatedAt` (server timestamp). Lightweight workspace/project indexes expose `{ logicalId, headRev, updatedAt, status, ... }` so clients can detect stale cached bodies without fetching full payloads.
4. **Operation Log + Idempotency:** Every live or published mutation carries a client-generated `operationId` (UUIDv7), `actorId` (human or delegated agent), `entityId`, `baseRev`, and typed `patch`. The server deduplicates by `(workspaceId, operationId)` within a bounded idempotency window and records an append-only `Revision` / `Operation` log entry.
5. **Tombstones for Synced Deletes:** Deletes mark entities with `deletedAt` + `deletedSeq` (tombstone) so offline clients catch up cleanly on incremental sync; physical compaction runs only after a documented checkpoint retention window (e.g., 30 days; older clients trigger a clean paginated re-bootstrap).

## Alternatives Rejected

- **Using Convex `_id` directly:** Simpler initially, but breaks offline entity creation with cross-references (e.g., creating an issue + 3 subissues + dependency offline) and breaks ID preservation across tenant export/import migrations.
- **Client timestamps (LWW by wall clock):** Vulnerable to clock skew across laptops/phones/agents, causing silent data loss.
- **Pure event sourcing without materialized tables:** Makes standard Convex queries, server-side RBAC checks, and dashboard inspection slow and expensive in I/O. We materialize current state in normal Convex tables alongside a bounded operation log.

## Consequences

- Slight schema overhead (storing `logicalId` + unique index alongside Convex `_id`), paid once and repaid across sync, exports, and migrations.
- Offline clients can create entire graphs of issues, subissues, and dependencies with zero round-trips and zero ID remapping on sync.
- Workspace sequence counter is a potential write hotspot at extreme concurrency; validate throughput per workspace in Phase 0 benchmark (Convex serializes mutations touching the counter doc — shard or batch per-project sequence if a single workspace exceeds contention limits).

## Non-goals

- Infinite uncompressed event-log retention on the hot Convex database (older history compacts/archives per retention policy).

## Reopen Condition

Reopen if Phase 0 load benchmarks show workspace-level `workspaceSeq` contention under high multi-agent concurrency (in which case move sequence granularity to `projectSeq` + composite sync vector).
