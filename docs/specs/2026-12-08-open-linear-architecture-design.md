- **Status:** proposed (2026-12-08 — 90% architecture baseline ready for Fable review). Tracker: TBD (repo: `niway-dev/rumik-workspace`).
- **ADRs:**
  - [ADR-0001: Stable Logical IDs & Operation Model](../adr/0001-logical-ids-and-operation-model.md)
  - [ADR-0002: Tiered Local-First Sync Over Convex](../adr/0002-tiered-local-first-sync-over-convex.md)
  - [ADR-0003: Confluence-Style Private Drafts & Changesets](../adr/0003-confluence-style-private-drafts-and-changesets.md)
  - [ADR-0004: Shared Core SDK, CLI + MCP & Playbooks](../adr/0004-shared-core-sdk-cli-mcp-and-playbooks.md)
  - [ADR-0005: Decentralized Auth (`@convex-dev/better-auth`) & BYOC](../adr/0005-decentralized-auth-better-auth-and-byoc.md)
  - [ADR-0006: Zero-Write Metering & Bridge Multi-Tenancy](../adr/0006-zero-write-amplification-metering-and-tenancy.md)
  - [ADR-0007: Open-Source Licensing & Commercial Boundary](../adr/0007-open-source-license-and-commercial-boundary.md)

## Summary (one minute)

Build an open-source, local-first, reactive, versioned, and agent-native work manager backed by Convex, with zero per-seat pricing and zero mandatory dependency on Niway. Clients achieve Linear-class speed and bounded Convex costs through a 3-tier sync model (HOT active board metadata with `headRev` pointers, WARM local SQLite/OPFS cache + persistent outbox, COLD on-demand docs that unsubscribe on close). Humans and AI agents author private Confluence-style drafts/changesets synced across the owner's devices and invisible to the team until explicit server-validated `Publish`. Authentication runs inside each Convex deployment via `@convex-dev/better-auth` (Google, GitHub, Okta/OIDC/SAML, scoped agent API keys, CLI Device Flow) with zero central vendor DB.

## What changes

| Thing                      | Today                                                               | After                                                                       |
| -------------------------- | ------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| Project & ticket tracking  | External Linear (per-seat, global GitHub coupling, no agent drafts) | Open-source local-first tracker on BYOC / self-hosted / managed Convex      |
| Agent bulk edits           | Agents mutate live tickets directly or live only in ad-hoc scripts  | Private Confluence-style `Changeset` with diff overlay + explicit `Publish` |
| Long-form doc sync         | Either always-subscribed (high fanout cost) or slow remote-only     | 3-tier sync: HOT board metadata + WARM local cache + COLD on-demand docs    |
| Authentication             | Risk of centralizing user accounts in a vendor DB                   | Deployment-local `@convex-dev/better-auth` + pluggable Google/Okta/OIDC     |
| Agent interfaces           | Ad-hoc MCP/API wrappers per tool                                    | One `@open-linear/core` SDK powering UI, CLI (`--json`), and MCP            |
| Multi-tenant cost tracking | Unmeasured or naive DB writes per query                             | Zero-write metering via Convex Log Streams (`function_execution` metrics)   |

## Decisions

| #   | Decision                                                                    | Why                                                                        | ADR        |
| --- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------- |
| 1   | Portable UUIDv7 `logicalId` + `workspaceSeq` + `headRev`                    | Offline creation, idempotent outbox, lossless exports & tenant migration   | 0001 (new) |
| 2   | 3-tier sync (HOT board / WARM local store / COLD on-demand docs)            | Prevents 1,000-user fanout blowup while keeping active boards real-time    | 0002 (new) |
| 3   | Confluence-style server-backed private `Changeset` overlays                 | Agent on Mac mini drafts changes; human reviews/publishes from web/mobile  | 0003 (new) |
| 4   | Shared `@open-linear/core` SDK + CLI first + MCP + Claim Leases             | Zero logic drift across UI/CLI/MCP; prevents multi-agent race conditions   | 0004 (new) |
| 5   | Deployment-local `@convex-dev/better-auth` + OIDC/SAML/API keys/Device Flow | Zero central Niway DB; enterprises keep Okta/Google; isolated profiles     | 0005 (new) |
| 6   | Convex Log Streams metering + Bridge Model + `routingEpoch` cutover         | Zero write amplification; safe migration from shared pool to isolated/BYOC | 0006 (new) |
| 7   | Apache-2.0 Core + Commercial Control Plane (default recommendation)         | Zero enterprise adoption friction; monetizes Managed Cloud/BYOC/ops        | 0007 (new) |

## Layers

| #   | What it builds                                                                                                                                    | Criteria      | Risk      | Depends on |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------- | --------- | ---------- |
| 1   | **Phase 0 Validation Spikes** (Convex auth/self-hosted, sync benchmark, Log Streams metering, BYOC API check)                                     | AC1, AC2, AC3 | 🔴 High   | —          |
| 2   | **Contract & Core SDK (`packages/core`)** (logical IDs, Zod schemas, commands, `LocalStore` & `SyncEngine` interfaces)                            | AC4           | 🟡 Medium | 1          |
| 3   | **Convex Data Plane + Auth (`convex/`)** (schema, RBAC, `workspaceSeq`, `@convex-dev/better-auth`, API keys, Device Flow)                         | AC4, AC5      | 🟡 Medium | 2          |
| 4   | **Vertical Slice UI + Tiered Sync (Web)** (projects, issues, Kanban/List HOT feed, WARM local store, COLD Version-Hinted SWR docs)                | AC6, AC7      | 🔴 High   | 2, 3       |
| 5   | **Confluence Drafts + CLI + MCP** (private changesets, diff overlay, atomic/batched publish, `ol` CLI, MCP server, Claim Leases, Linear importer) | AC8, AC9      | 🟡 Medium | 2, 3, 4    |
| 6   | **Metering Observatory + BYOC Onboarding** (Log Stream aggregator, reconciliation, 1-click Convex OAuth BYOC, full export/restore)                | AC10          | 🟡 Medium | 3, 5       |

## Open questions (10% final polish for Fable + Owner)

1. **Cold doc opening UX when stale (`localRev 3 < headRev 5`) and online:** Default to _Version-Hinted SWR_ (render cached 3 items at 0 ms + discreet `Syncing…` badge → update to 5 items at ~70 ms) OR _Short-timeout Network-First_ (wait up to 150 ms to avoid any list jump, fall back to cached 3 items if offline/slow)?
2. **Sync engine implementation choice (decided by Phase 0 benchmark V2):** Thin custom oplog/outbox + Yjs-only-for-docs vs. `@trestleinc/replicate` (Apache-2.0) vs. TanStack DB (`@tanstack/convex-db-collection`)?
3. **License final call (ADR-0007):** Pure Apache-2.0 Core + Commercial Control Plane vs. hybrid AGPL-3.0 (app/server) + Apache-2.0 (SDK/CLI/MCP)? And does Enterprise SAML/SCIM stay open or in `ee/`?
4. **Desktop & Mobile packaging target for Phase 2/3:** Tauri + Webview (or Electron) for Desktop? Expo/React Native vs. PWA first for Mobile?
5. **Product brand name & repository home:** Final non-Linear-trademarked name before public repository creation.

## Out of scope (MVP / Phases 0–2)

- Team chat (Slack alternative) — separate opportunity.
- Built-in code execution / IDE / generalized LLM agent host (`Agent Runner`, `Wachiman`, `Notekeeper` remain optional external integrations).
- Multi-user live editing inside someone else's private unpublished draft.
- Managed Cloud billing UI, Stripe integration, and automated Bridge migrations (deferred to Phase 4 after Niway dogfooding).
- Cloudflare R2 storage adapter (Convex File Storage is default; R2 comes post-MVP behind storage interface).

## Failures this must protect against

- **Fanout cost explosion:** 1,000 users opening a workspace must never subscribe to unviewed long-form docs or comment bodies.
- **Silent data loss offline:** Closing the tab/app mid-edit or editing `doc:1` offline while server moves `rev 3 → 5` must never drop either side's additions.
- **Private draft leakage:** Unpublished Confluence-style drafts or agent changesets must never appear in another team member's queries, search results, or unauthenticated share links.
- **Duplicate / out-of-order outbox replay:** Retrying the same `operationId` after network drops must be strictly idempotent on the server.
- **Multi-agent race conditions:** Two agents polling `Ready` simultaneously must never claim and implement the same issue without atomic lease rejection.
- **Client-side permission bypass:** Modifying SDK/CLI payloads locally must never bypass Convex server RBAC, scope checks, or draft ownership rules.
- **Prompt injection via workspace data:** Malicious instructions inside an issue description, skill, or playbook must never execute commands or elevate an agent API key beyond `drafts:write`.
- **Metering self-DDoS:** Usage tracking must never emit an extra Convex DB write per read query.
- **Split-brain during tenant migration:** No tenant may accept live writes on both source and destination deployments simultaneously during cutover.

## Acceptance criteria

- [ ] **AC1** Phase 0 spike confirms `@convex-dev/better-auth` works on both Convex Cloud and self-hosted Docker Convex with Google OAuth, OIDC/Okta SSO, scoped API keys, and CLI Device Flow.
- [ ] **AC2** Phase 0 benchmark measures calls, DB I/O, egress, memory, and p50/p95/p99 latency on 100k synthetic issues + 500 cold docs across HOT/WARM/COLD tiers and settles custom oplog vs. `@trestleinc/replicate` / TanStack DB.
- [ ] **AC3** Phase 0 metering spike verifies Convex Log Stream `function_execution` attribution per `workspaceId` with 0 extra DB writes and < 2% egress overhead.
- [ ] **AC4** `@open-linear/core` exports shared domain schemas, `logicalId` (UUIDv7) generators, command builders, and contract tests consumed identically by Web UI, CLI, and MCP.
- [ ] **AC5** Every Convex query/mutation enforces server-side auth, workspace RBAC, agent API key scopes, and `workspaceId` isolation; unauthorized/cross-tenant calls fail with deterministic errors.
- [ ] **AC6** Creating/editing issues offline persists to local store + outbox across full app/browser restart and converges deterministically across two concurrent clients on reconnect with zero lost writes.
- [ ] **AC7** Opening a cached COLD document (`localRev=3`, server `headRev=5`) hydrates to 5 items without keeping background subscriptions open on closed docs, and unsubscribes automatically on close; offline edit on `rev=3` merges to 6 items on reconnect.
- [ ] **AC8** A private `Changeset` created via CLI/MCP by a delegated agent is visible only to the owning user across devices, renders a diff overlay against live state, and becomes visible/shareable workspace-wide only after server-validated `Publish`.
- [ ] **AC9** Two concurrent agents attempting to claim the same `Ready` issue via CLI/MCP result in exactly one active Claim Lease and one deterministic conflict error.
- [ ] **AC10** Full workspace export and restore into a fresh Convex deployment preserves 100% of `logicalId`s, relations, revisions, skills/playbooks, and attachments without requiring any Niway Control Plane service.
