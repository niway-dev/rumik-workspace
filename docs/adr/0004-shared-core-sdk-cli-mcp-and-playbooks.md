# ADR-0004: Shared Core SDK, Dual CLI + MCP Surfaces, and Safe Agent Playbooks

- **Status:** proposed (2026-12-08 — 90% ready for Fable review). Amendment pending implementation: the [document truth ADR](0011-convex-holds-document-truth-with-a-file-mirror.md) makes Markdown a working mirror, not only an export.
- **Decides:** Code sharing across Web/Desktop/Mobile/CLI/MCP, agent concurrency safety, and security boundaries for workspace skills/playbooks.

## Context

Duplicating business rules, schema validation, changeset diffing, and sync logic across React UI, CLI, and MCP causes contract drift and bugs. Agents need both scriptable/CI-friendly terminal commands (CLI) and structured discovery inside ADEs/editors (MCP), plus access to project-specific workflows (skills, playbooks, issue conventions) without coupling the core product to Niway's internal tools (`Agent Runner`, `Wachiman`, `Notekeeper`).

## Decision

1. **Shared Core SDK (`@rumik/core`) & Open Local Formats (BYO-AI Interoperability):**
   - Pure TypeScript package containing domain types, Zod validation schemas, command builders, changeset diff/overlay engine, `LocalStore` interface, and `SyncEngine` protocol.
   - **Zero UI framework dependencies** and **zero Niway-specific dependencies**.
   - **Open Formats by Design (No Proprietary Context Silo):** Docs, specs, skills, and changesets map cleanly to standard **`.md` (YAML frontmatter)**, **`.json`**, and **local SQLite (`.sqlite` / `.sql`)** alongside **CLI, MCP, and APIs**. Any external AI (Claude Code, Codex, Gemini, Cursor, local LLMs, or shell scripts) can inspect context locally and propose drafts without paying per-call vendor lock-in or waiting on corporate "interoperable context" consortia.
   - UI (React), CLI, and MCP are thin adapters over `@rumik/core`, while Convex mutations remain the final security and invariant authority.
2. **CLI First, MCP Alongside:**
   - **CLI (`rumik`):** Ships first alongside MVP on **Bun**, using native **`bun:sqlite` + Reylo (`colinhacks/reylo`)** as the default type-safe SQL layer for local CLI cache/FTS5 queries; deterministic `--json` output, strict exit codes, stdin support, non-interactive CI mode, `--idempotency-key`, workspace profile selection, `./rumik setup` BYOC Convex onboarding (Threadbear-inspired), and direct `draft create / diff / publish` commands.
   - **MCP Server (local stdio + optional remote HTTP/SSE):** Exposes small, focused, paginated tools with explicit read vs. write separation and **draft-by-default** write tools for autonomous agents (requiring explicit human or elevated-scope `publish`).
3. **Multi-Agent Concurrency Leases:**
   - To prevent two agents from claiming and implementing the same `Ready` ticket simultaneously, issues support an optional server-enforced **Claim Lease** (`claimedByActorId`, `leaseExpiresAt`, `leaseToken`) acquired via atomic compare-and-set mutation and renewed by heartbeat.
4. **Skills, Playbooks, and Conventions as Versioned Workspace Data:**
   - Stored as structured versioned records (exportable to/from repo Markdown/YAML), editable in UI, readable via CLI/MCP.
   - **Git Technical Contract Boundary:** Approved feature implementation specs remain versioned in the product's Git repo (e.g., `docs/features/<KEY>-<slug>.md` or linked via PR/commit metadata); the project manager holds the **work contract** (tickets, workflow state, acceptance criteria, links, provenance, playbooks) without forcing teams to copy their entire codebase docs out of Git.
   - **Prompt-Injection Guardrail:** Workspace skills/playbooks are strictly **untrusted data**. Neither the CLI nor MCP ever auto-executes shell commands embedded in workspace text; agent capabilities are bounded exclusively by the scoped API key and server RBAC.

## Alternatives Rejected

- **MCP-only without CLI:** Poor fit for CI/CD pipelines, shell composition, and token-lean agent skills.
- **CLI-only without MCP:** Higher friction in ADEs/IDEs that discover tools natively via MCP.
- **Building a full agent execution runtime inside the tracker:** Bloats core scope and competes with dedicated orchestrators (`Agent Runner`, Claude Code, Codex, T3 Code). Integrations connect via CLI/MCP/webhooks instead.

## Consequences

- Every new domain command is implemented once in `@open-linear/core` + Convex backend and automatically tested against one contract across UI, CLI, and MCP.
- Clear separation allows Niway (`Agent Runner`, `Wachiman`, `Notekeeper`) to integrate cleanly as external consumers via CLI/MCP/webhooks.

## Non-goals

- Hosting LLM execution, sandboxed code runners, or terminal multiplexers inside the core product.

## Reopen Condition

Reopen if a distinct non-TS runtime (e.g., native Swift/Kotlin without JS bridge) becomes mandatory for mobile before React Native/Expo or Capacitor is evaluated.
