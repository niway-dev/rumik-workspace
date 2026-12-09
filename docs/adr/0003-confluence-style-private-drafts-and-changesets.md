# ADR-0003: Confluence-Style Private Drafts and Agent Changesets

- **Status:** proposed (2026-12-08 — 90% ready for Fable review). Amendment pending implementation: the [scoped data model spec](../specs/2026-12-09-scoped-data-model-design.md) defers `reviewerIds`, and the [document truth ADR](0011-convex-holds-document-truth-with-a-file-mirror.md) adds file edits as a changeset source.
- **Decides:** Visibility, lifecycle, cross-device sync, and publication semantics of drafts and batch agent proposals.

## Context

Users and autonomous AI agents routinely perform multi-issue reorganizations, spec refinements, and batch task creation (e.g., an agent running on a Mac mini creates 10 subissues and edits 20 tickets). Publishing each mutation live immediately pollutes team boards, triggers noisy webhooks/subscriptions, and removes human approval gates. Conversely, keeping drafts purely local to one device prevents a human from reviewing and publishing a changeset prepared by an agent running on another machine.

## Decision

Adopt the **Confluence private-draft model** generalized to both documents and structured issue changesets:

1. **Two First-Class Editing Modes:**
   - **Live Mode (default for daily human work):** Optimistic local write → outbox → live workspace state immediately visible to everyone (Linear feel; no forced publish button for routine edits).
   - **Draft / Changeset Mode (default for agent bulk operations and opt-in for humans):** All creates, updates, reorders, and deletes append into a named `Changeset` entity (`status: "draft" | "in_review" | "published" | "discarded"`).
2. **Confluence Visibility & Privacy Boundary:**
   - A `Changeset` is persisted in the Convex Data Plane (and cached locally for offline editing) under **`visibility: "private"` scoped to `(workspaceId, ownerId)`** (plus optional explicit `reviewerIds` if the owner chooses to share a preview).
   - An agent operating via CLI/MCP under a user's delegated credential creates drafts with `ownerId = delegatingUserId` and `createdByActorId = agentActorId`.
   - **Result:** The draft exists across all of the owner's devices (Mac mini agent → web/mobile UI review) and is **100% invisible to other workspace members** until published.
   - Editing an already-published issue or doc in draft mode leaves the current published version visible to the workspace while overlaying the unpublished edits privately for the owner.
3. **Review Diff & Overlay UX:**
   - Opening a changeset renders a **Draft Overlay** on top of live data showing exact additions, modifications, archives, and any live drift (`baseRev !== currentLiveHeadRev`).
4. **Explicit `Publish` Semantics:**
   - Publishing executes a server-authoritative validation pass: re-checks workspace permissions for every operation, checks `baseRev` conflicts against live state, and applies operations cleanly.
   - **Bounded Atomicity:** Changesets up to Convex single-mutation limits (e.g., ≤ 100 ops, validated in Phase 0) commit in one atomic Convex transaction. Larger changesets use an explicit **staged batch publish protocol** (server lock/lease + idempotent chunk commits + resumable state) — never promising unlimited single-transaction atomicity.
   - Once `status = "published"`, entities become visible in live workspace queries and shareable via normal links.

## Alternatives Rejected

- **Device-local-only drafts:** Breaks the core workflow where an agent on a headless runner/Mac mini creates a changeset and the human reviews/publishes it from web or mobile.
- **Forcing Draft + Publish on every single edit:** Slows down everyday Linear-style triage and hurts adoption.
- **Git-branch-per-changeset full data copy:** Expensive in storage and Convex DB I/O; sparse operation overlays are far cheaper and easier to diff.

## Consequences

- Unifies human Confluence-style unpublished edits and AI agent changeset proposals into one clean primitive (`Changeset` + `ChangesetOperation`).
- Server queries must strictly enforce `ownerId` / `reviewerIds` isolation on every draft table and index.
- Live drift between draft creation and publish must be surfaced clearly in the diff view (with field-level rebase or user resolution).

## Non-goals

- Real-time multi-person collaborative editing inside another person's private draft in MVP (explicit `reviewerIds` read/comment comes post-MVP).

## Reopen Condition

Reopen if multi-user collaborative "change requests" (multiple humans co-authoring one changeset before publish) become a top-3 user requirement after alpha.
