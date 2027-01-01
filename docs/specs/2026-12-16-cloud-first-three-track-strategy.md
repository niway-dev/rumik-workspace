---
title: Cloud-First Three-Track Strategy
status: draft
date: 2026-12-16
owner: Cristian Sotomayor
related: 2026-12-14-byoc-multi-server-and-setup-design.md
---

# Cloud-First Three-Track Strategy

> Status: **Draft for owner review.** This spec changes the sequencing of the
> [2026-12-14 BYOC design](2026-12-14-byoc-multi-server-and-setup-design.md): Rumik Cloud comes
> first, the BYOC CLI moves to Phase 2, and the Desktop OAuth setup wizard (its backlog item B4)
> is deferred. Nothing here is built unless a section says so.

## Summary

Rumik ships one codebase in three distribution lanes. Rumik Cloud is the primary entry point, a
managed multi-tenant deployment on `rumik.dev`. BYOC (bring your own Convex) through a CLI is the
second lane and is deferred to Phase 2. Fork and own, under the AGPL-3.0, is the third lane and
is available from day one. BYOC and the fork are the guarantees that a user can leave Rumik Cloud
with their data and their code. They are not a reason to delay the cloud.

Four labels separate what this document says. **Owner direction** is what the owner decided.
**Verified repo facts** were checked in the repository on 2026-12-16 and name the file. **Unverified
hypotheses** are plausible but untested, and each has a validation step. **Pending decisions** need
an owner call or an external answer before they can be closed.

## Decisions

| #   | Decision                                                                                                                                  | Why                                                                                                                                                                              | Reopen when                                                                                                                 | Lands in                                                                  |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| 1   | Rumik Cloud is the primary entry point; the BYOC CLI is Phase 2                                                                           | The backend is already multi-tenant, so one managed deployment gives zero-friction onboarding and immediate dogfooding. A CLI needs a versioning contract that is not built yet. | A BYOC customer must pay Convex directly before Phase 2, or Convex's platform answers make a zero-terminal BYOC path cheap. | `docs/architecture.md` (Invariants) once Phase 1 ships                    |
| 2   | One codebase, three lanes (Cloud, BYOC, Fork), with an open-source core                                                                   | One code path avoids a second product to maintain. The AGPL core keeps forks legal and keeps commercial services separate.                                                       | A commercial-only feature cannot live outside the core without breaking the dependency rule.                                | `docs/architecture.md` (Invariants)                                       |
| 3   | No compatibility promise for forks that modify the core                                                                                   | A fork owner owns their merge conflicts. Respecting the core boundaries keeps upstream pulls predictable.                                                                        | The owner decides to sell fork support, which would be a commercial service.                                                | `docs/fork-and-self-host.md`                                              |
| 4   | Hard quotas exist only on the Rumik Cloud trial (`TRIAL_SANDBOX_MODE=true`); BYOC and self-hosted have no artificial caps                 | Caps protect Rumik's margin on its own infrastructure without taxing customers who pay their own Convex bill.                                                                    | Metering shows trial abuse that quotas cannot stop, or a paid Cloud tier needs its own caps.                                | `docs/architecture.md` (Invariants)                                       |
| 5   | No per-seat pricing, in any lane                                                                                                          | Owner direction. A seat price penalizes collaboration, and unlimited humans and agents are part of the product.                                                                  | Only by a new owner decision recorded in `docs/11-decisions-and-open-questions.md`.                                         | `docs/architecture.md` (Invariants)                                       |
| 6   | No published commercial prices until measured through Convex Log Streams                                                                  | The figures in `docs/08-pricing-and-unit-economics.md` are synthetic, not benchmarks.                                                                                            | A reconciled benchmark on a real tenant exists and the owner approves a billing unit.                                       | `docs/09-usage-metering.md`, then a metering feature doc                  |
| 7   | Degrade, do not cut: throttle non-essential webhooks and agents at a limit; reads and full exports are never blocked, and no data is lost | Losing data or locking a team out of its own export is worse than overage. This matches the rule in `docs/08`.                                                                   | A legal or billing requirement demands a hard stop.                                                                         | `docs/architecture.md` (Invariants)                                       |
| 8   | Agents edit locally in batches and push once, instead of one Convex call per agent turn                                                   | Each turn is a write, and writes are rate limited to 60 a minute per key. A local checkout cuts calls and keeps agent access tied to the key's scopes.                           | The CLI checkout cannot honour key scopes, or batch pushes hit the rate limit in practice.                                  | `docs/features/docs-bank.md` (checkout) and `docs/features/agents.md`     |
| 9   | The Desktop 3-step OAuth wizard (backlog B4) waits for Convex's answers to three platform questions                                       | Three questions gate it: public PKCE, HTTP bundle push without the CLI, and the 100-team OAuth limit. Building before the answers risks rework.                                  | `platforms@convex.dev` confirms all three, or the owner accepts a CLI-only setup.                                           | The 2026-12-14 BYOC spec now; `docs/features/desktop-tauri.md` when built |
| 10  | Scope discipline: Rumik Cloud infrastructure first, then the BYOC CLI and the Desktop wizard                                              | Dogfooding on Cloud produces the real usage data that the pricing and the BYOC contract need.                                                                                    | Cloud is stable and a BYOC customer is waiting.                                                                             | `docs/10-roadmap.md`                                                      |

## Open questions

- **Package name for the CLI.** The 2026-12-15 proposal (on its worktree branch, not on `main`)
  names the command `@rumik/server` and the package `@rumik/server-cli`. It deploys a backend called
  `@rumik/backend`, but the repository's Convex package is `@rumik/convex-api`. Pick one name before
  Phase 2. (Verified: no `packages/server` or `packages/cli` exists.)
- **Five questions for Convex.** Listed in Section 6. Three gate the Desktop wizard.
- **Billing unit.** Whether the public unit is per workspace, per active editor, or per capacity
  band. Pending the Log Streams benchmark (Section 4).

## Out of scope

- Any commercial price, plan name or tier limit that is not labelled as a hypothesis.
- A chat product. Chat stays outside `rumik-workspace` ([decisions and open questions](../11-decisions-and-open-questions.md)).
- Managed BYOC operations, SLAs and enterprise contracts (Phase 3, named but not designed here).
- Federation or search across BYOC deployments.

---

## 1. Strategic Shift and Three-Track Distribution Model

### 1.1 Owner direction

- **Pivot.** The 2026-12-14 design made BYOC the primary model and treated Rumik Cloud as a capped
  sandbox. The owner now makes Rumik Cloud the primary entry point. BYOC and the fork stay as
  guarantees against lock-in, so a team that outgrows the cloud, or distrusts it, can leave with
  its data and code.
- **Zero lock-in is a product promise, not a sales point.** Every lane must keep the core
  independent of Niway: no mandatory Niway service, no central user database, and the Convex
  deployment as the only store (see the invariants in [architecture](../architecture.md)).

### 1.2 Verified repo facts

- The backend is already multi-tenant. Rows carry `workspaceId` and a `scopeKey`, and every root
  row has one scope (`ws`, `team:<id>` or `user:<memberId>`). The `by_ws_scope` index serves the
  scoped feed (`packages/convex-api/convex/schema.ts`; invariant in [architecture](../architecture.md)).
- Members have three roles: `owner`, `admin` and `member` (`packages/convex-api/convex/lib/validators.ts`).
- The managed production deploy is defined as a release workflow: a merged release pull request
  runs `verify`, deploys Convex, then deploys the Worker to `https://rumik.dev` (see
  [production-deploy](../features/production-deploy.md)).
- The "Try Rumik" trial caps exist in code, behind `TRIAL_SANDBOX_MODE`, in
  `packages/convex-api/convex/lib/trialQuotas.ts`. The defaults are 1 owned workspace, 3 active
  members per workspace, 500 issues, 50 docs, and no agent key creation. Counts include archived
  rows. The trial hostname `trial.rumik.dev` comes from the 2026-12-14 spec and is not configured in
  the repository.

### 1.3 Track 1: Rumik Cloud (primary entry point)

A managed, multi-tenant Convex deployment with Niway defaults, served on `rumik.dev`.

- **Why first.** One deploy path, controlled migrations, and immediate dogfooding. Usage telemetry
  from this deployment is the only real input for the pricing work in Section 4.
- **Verified:** the deploy path and the multi-tenant data model exist (Section 1.2).
- **Hypothesis (unverified):** a single managed deployment carries the expected load for the first
  active workspaces at a cost the owner can absorb. It is untested. The Log Streams benchmark in
  Section 5 (R2) is the check.

### 1.4 Track 2: BYOC via CLI (`@rumik/server`), deferred to Phase 2

Each team or customer owns its Convex account and bill. Upgrades arrive as an immutable, versioned
artifact through a CLI (`init`, `upgrade`, `status`, `env set`). Nobody maintains a Git fork.

**Owner direction.** The commands and their purposes follow the 2026-12-15 proposal:
`init` (guided login, minimal variables, deploy, return the URL), `upgrade` (read the installed
version, check compatibility, deploy, run idempotent migrations), `status` (versions, pending
migrations, missing variables, without values), and `env set` (rotate secrets without a redeploy).
Secrets stay on the admin's machine and in their Convex instance.

**Verified repo facts.**

- Not built: there is no `system:getMeta` query in `packages/convex-api` or `apps/`, and no
  `@rumik/server` package.
- A naming trap: `PROTOCOL_VERSION = 1` in `packages/infra-sync/src/web-sqlite/protocol.ts` is the
  protocol between a browser's local SQLite worker and its tabs. It is a different contract from
  the server-to-client `protocolVersion` below. Do not reuse the name without a qualifier.

**Versioning contract (the design, not built).** Each deployment exposes a public, lightweight
`system:getMeta` query that returns:

```ts
export type BackendMeta = {
  backendVersion: string;   // SemVer of the deployed backend
  protocolVersion: number;  // incremental integer, bumped only on a breaking change
  minClientVersion: string; // oldest client build the backend still serves
  capabilities: string[];   // feature flags the backend supports
};
```

Client behaviour on connect:

1. **Compatible protocol, backend up to date:** normal operation.
2. **Compatible protocol, backend outdated:** normal operation with the missing capabilities turned
   off. A quiet banner appears for the admin only, pointing to `upgrade`.
3. **Incompatible protocol:** a blocking message that names the required backend version and how
   to upgrade. No partial operation.

`system:getMeta` is a public function, so it must be listed in
`packages/convex-api/convex/lib/publicAllowlist.ts` with a reason, or guarded (the invariant in
[architecture](../architecture.md) and `tests/guardCoverage.test.ts`).

**Expand and contract rules (the design, not built).**

- New table fields arrive as `v.optional(...)`. Required fields come only after a migration.
- Every data migration is idempotent, resumable and paginated. No migration may assume it runs once.
- Old functions and fields survive at least one minor version. Removal happens only with a
  `protocolVersion` bump.

**Desktop wizard, deferred (backlog B4).** The 2026-12-14 design's three-step OAuth wizard in
Desktop, which pushes the backend and sets variables through the Convex Management API, is
**deferred** until `platforms@convex.dev` confirms three things:

1. Public PKCE, so a Desktop client needs no `client_secret`.
2. An HTTP API that pushes a precompiled bundle without the Convex CLI.
3. The Free plan's project limits and the verification needed to pass the 100-team OAuth limit.

Until those answers arrive, Track 2 uses the CLI. Section 6 has the outreach.

### 1.5 Track 3: Fork and own (AGPL-3.0), available day one

Dev teams and AI-native teams can clone or fork Rumik, deploy to their own Convex and Cloudflare
account, customize the UI and workflows (including with coding agents), and pull upstream changes.

**Verified repo facts.** The repository is AGPL-3.0 (`LICENSE`), and the CLI, the MCP
server, the SDK and the packages they use are MIT. The core has no mandatory Niway call (invariant in [architecture](../architecture.md)).
The fork guide is [fork-and-self-host](../fork-and-self-host.md).

**Owner's compatibility stance, recorded as direction:**

> Rumik does not promise fork compatibility, and does not support custom merge conflicts. If a fork
> respects the core boundaries, pulling upstream and passing `bun run verify` keeps its cloud
> stable. Modifying the core is explicitly the fork owner's risk.

---

## 2. Product Constraints and Operational Guardrails

These protect Rumik Cloud's margin, its user experience and the architecture. Each one names its
status.

| #   | Constraint                                                                                                                          | Status                                                                                                                                                                     |
| --- | ----------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1  | Hard server-side quotas on free and trial Rumik Cloud (`TRIAL_SANDBOX_MODE=true`). Zero artificial caps on BYOC and self-hosted.    | **Built** for the trial caps in `trialQuotas.ts`. The visible quota meter and export guide are **not built** (R1).                                                         |
| C2  | No per-seat pricing, in any lane.                                                                                                   | **Owner direction**, and a stated invariant. Nothing in code enforces it.                                                                                                  |
| C3  | No published commercial price until measured through Convex Log Streams.                                                            | **Owner direction**, per `docs/08` and `docs/09`. Log Streams metering is **not built** (R2).                                                                              |
| C4  | On a budget or quota limit: throttle non-essential webhooks and agents, never lose data, never block reads or a full export.        | **Design** in `docs/09` (the "Descartado" section). Not built.                                                                                                             |
| C5  | Scope discipline: Cloud infrastructure first, then the BYOC CLI and the Desktop wizard.                                             | **Owner direction**; Section 5 sequences it.                                                                                                                               |
| C6  | Zero Niway secrets in BYOC mode. Customer secrets (`BETTER_AUTH_SECRET`, email keys, OAuth secrets, deploy keys) never reach Niway. | **Design** from the 2026-12-14 spec (its Section 6, threat model). Partly verified: Better Auth runs inside each Convex deployment (`packages/convex-api/convex/auth.ts`). |
| C7  | Zero mandatory Niway services in the open-source core.                                                                              | **Built** as an invariant; a reviewer enforces the boundary.                                                                                                               |

Two notes on C4 and C1:

- A trial cap is a hard stop by design. C4 is the policy for everything else: the paid and BYOC
  limits degrade instead of cutting. The two rules do not conflict, because the trial is the only
  lane with caps.
- The agent write limit is a rate limit, not a budget. It is 60 writes a minute per agent key, with
  reads unlimited (`packages/convex-api/convex/lib/rateLimits.ts`). It protects the server from
  runaway loops. It is not a billing cap.

---

## 3. Local-First Agent Editing: Batch Locally, Push Once

### 3.1 Owner direction

A coding agent should not call Convex on every turn. The owner's flow:

1. The user asks a coding agent to change a document, `document.md`.
2. The agent checks whether that file already exists locally, in an agent-scoped checkout (for
   example `rumik docs checkout`, Layer 8b).
3. If it is absent, the agent downloads it from the cloud to the local folder first.
4. The agent makes many edits, runs local tools and iterates, possibly with several agents in a
   loop, without calling Convex on each step.
5. When the work is done, the agent pushes the consolidated change in one batch.

The aim is to beat turn-by-turn API or MCP protocols, which make each agent step a network write.
The flow must keep the invariant that agents act only with their key's scopes.

### 3.2 Verified repo facts: built

- **Docs bank, Layers 7.0 to 7.6** (see [docs-bank](../features/docs-bank.md)): documents, live
  editing with three-way merge, offline drafts, the `@rumik/markdown` round trip, and the desktop
  `.md` mirror.
- **Agent routes, Layer 8a** (see [agents](../features/agents.md)): `POST /agent/v1/docs.list`,
  `docs.get`, `docs.create`, `docs.update`, `docs.publish`, and the `issues.*` family.
- **Revision checks.** A body save carries `baseRev` (docs-bank). `docs.update` takes a
  `baseContent` and merges three ways when the body is being edited live. A clash answers
  `MERGE_CONFLICT`, and a revision the server no longer keeps answers `BASE_UNAVAILABLE`.
- **Rate limit.** 60 writes a minute per key, bucket capacity 60, reads unlimited.
- **Security boundary.** An agent never reads or writes the member's `.md` mirror. Its access
  comes from its key only (agents.md, Decisions).

### 3.3 Verified repo facts: not built

- **Layer 8b**: the CLI (`rumik`) and the MCP server, including `rumik docs checkout`. Planned in the
  [scoped data model design](2026-12-09-scoped-data-model-design.md).
- **Doc-operation changesets.** `publishChangeset` answers `VALIDATION` for a changeset that holds a
  document operation (docs-bank). An agent proposes a document through a private draft and
  `docs.publish` instead.
- **Batch push across many docs.** No atomic multi-document publish exists. `docs/11` warns against
  promising unlimited atomicity on mass publishes.

### 3.4 What the design must respect

- **Access comes from the key.** A checkout takes its readable set from the key's scopes and team
  list, as `docs.list` already does. It must not copy the member's full view, and it must not
  bypass the rules `docs.get` applies.
- **Writes are rate limited per key.** A batch of N docs is N write calls. At 60 a minute, a push
  of more than about 60 docs in one minute answers `429`, with `Retry-After`. The push has to back
  off and resume, not fail half-written.
- **Conflicts are reported, not overwritten.** A file edited from a base revision the server has
  moved past becomes a conflict, not a silent overwrite. The docs bank already applies this rule to
  the mirror.

### 3.5 Hypothesis (unverified)

Batch local work reduces Convex calls per document edit by a large factor compared with one call
per agent turn. This is plausible, not measured. Validate it with the benchmark in R5 before
claiming a saving.

---

## 4. Non-Seat Pricing Exploration (Hypotheses Only)

**Status of this whole section: unverified hypotheses.** None of these models has a measured
cost, and no number here is a commercial price. Pricing waits for Log Streams metering (C3). The
existing unapproved proposals in [docs/08](../08-pricing-and-unit-economics.md) are the baseline.

Every model keeps the owner's rule: no per-seat charge.

1. **Flat-rate workspace tiers by capacity band.** A fixed monthly price for a capacity band (for
   example, storage and operations ceilings). Humans and readers are unlimited. The benefit is a
   predictable budget for the customer. The risk is that heavy agent use can break the band.
2. **Active editors plus unlimited readers.** Only people who edit count, and readers are free.
   This is close to a seat, so it needs a precise definition of "active" before it is priced. It
   may fail the no-seat rule; treat it as a hypothesis under that test.
3. **Platform base plus fair-use overage.** A low base for the platform, plus metered overage that
   follows Convex's own billing. The benefit is cost alignment. The risk is bills that are hard to
   predict.
4. **Hybrid: predictable workspace tier plus elastic capacity quotas.** Normal human collaboration
   sits in the tier. Elastic resources (heavy file storage, high-volume agent and API operations,
   or customer-supplied AI keys) are quotas billed separately. This separates two cost classes that
   behave differently.
5. **Enterprise and managed BYOC.** A custom operations fee plus an SLA, with the database on the
   customer's own Convex. The customer carries the Convex bill. Rumik's revenue is the service fee,
   not the infrastructure.

### 4.1 Illustrative tier examples (unverified hypotheses)

These reuse the unapproved proposals in `docs/08`. They show the shape of a tier. They are not
prices.

| Illustrative tier | Shape                                                               | Status                              |
| ----------------- | ------------------------------------------------------------------- | ----------------------------------- |
| Community         | $0 on the customer's own infrastructure (fork or BYOC)              | Proposal in `docs/08`, not approved |
| Managed shared    | Base of $9, $29 or $99 a month plus consumption                     | Proposal in `docs/08`, not approved |
| Managed BYOC      | Example fee of $149 a month, plus the customer's direct Convex bill | Proposal in `docs/08`, not approved |

The `docs/08` estimates (for example, a $61 synthetic infrastructure figure for 1,000 active users)
are **synthetic scenarios**. They exclude auth, compute, search, email, support and payments.
Treat them as input to the benchmark, never as a cost fact.

### 4.2 What blocks any price

1. A measured Log Streams cost per active tenant, reconciled against the Convex invoice
   ([usage metering](../09-usage-metering.md)).
2. The egress gate in `docs/09`: Log Streams egress must stay under 2% of the tenant's attributable
   Convex spend, or the design reopens.
3. Real Convex plan limits, confirmed on the pricing page, which `docs/08` says to revalidate.

---

## 5. Execution Roadmap, Validation Plan and Backlog

### 5.1 Phases

**Phase 1: Solid Rumik Cloud, fork and self-host DX, multi-server Desktop, and the local-first agent
CLI.** The first three keep Cloud and the fork usable side by side. The CLI is Layer 8b, the
checkout and batch push from Section 3.

**Phase 2: Real Log Streams metering, non-seat billing, the `@rumik/server` BYOC CLI and
`system:getMeta`.** Starts only when Phase 1's usage data exists.

**Phase 3: Zero-terminal Desktop updater, and managed BYOC.** The updater depends on Convex's
platform answers (Section 6). Managed BYOC depends on Phase 2's upgrade contract.

### 5.2 Validation plan

| Check             | Method                                                                                             | Pass criterion                                                                                            |
| ----------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Trial caps hold   | Run the trial-quota tests (`packages/convex-api/tests/trialQuotas.test.ts`)                        | Each cap rejects the next create with a typed error, and BYOC mode (flag unset) has no cap                |
| Log Streams cost  | Benchmark on a synthetic tenant, then a real one, with the `function_execution` events (`docs/09`) | Cost per 1,000 active users measured; egress under 2% of attributable spend; reconciled to a real invoice |
| Batch versus turn | Compare Convex calls per document edit, turn-by-turn against batch (R5)                            | A measured reduction is reported; the hypothesis in 3.5 is confirmed or dropped                           |
| Fork pull         | Fork the repository, pull upstream, run `bun run verify`                                           | A clean pull with no core change stays green                                                              |

### 5.3 Small backlog with acceptance criteria

Each item ships as its own PR.

- **R1: Trial quota meter and export guide (Phase 1).**
  - Acceptance: a trial user sees used and limit for workspaces, members, issues and docs; a
    full-workspace export completes on the trial even when the caps are reached.
- **R2: Log Streams benchmark spike (Phase 2 gate, can start in Phase 1).**
  - Acceptance: a written report with cost per 1,000 active users, egress per event and the
    reconciled invoice, following the benchmark steps in `docs/09`.
- **R3: `system:getMeta` query (Phase 2).**
  - Acceptance: it returns the four fields in 1.4; a test proves it is public and allowlisted with
    a reason.
- **R4: Fork guide (Phase 1).**
  - Acceptance: [fork-and-self-host](../fork-and-self-host.md) exists, and its upstream-sync steps
    have been run once on a fresh fork.
- **R5: Local checkout and batch push (Layer 8b, Phase 1).**
  - Acceptance: `rumik docs checkout` writes only the docs the key can read; a batch push of 50
    docs in one run completes, or reports the conflicts and the `429` backoff; no write reaches a
    doc outside the key's scopes.
- **R6: Multi-server Desktop (Phase 1, backlog B2 in the 2026-12-14 spec).**
  - Acceptance: two servers with two identities switch without losing a session; signing out of one
    leaves the other signed in (the 2026-12-14 spec's own criteria).
- **R7: Send the Convex outreach (owner action, Phase 1).**
  - Acceptance: the owner sends the email in Section 6, and the answers are recorded in this spec.
- **R8: Non-seat pricing decision (Phase 2 gate).**
  - Acceptance: one model from Section 4 is chosen on measured data and recorded in `docs/08` and
    `docs/architecture.md`.

---

## 6. Open Convex Questions and Draft Outreach

### 6.1 The five questions

These are unanswered. Questions 1 to 3 gate the Desktop wizard (backlog B4). Question 5 gates the
100-team OAuth limit.

1. **Public PKCE without `client_secret`.** Can a Desktop OAuth client use PKCE with no secret?
2. **HTTP bundle push without the CLI.** Is there an HTTP API that uploads a precompiled bundle, so
   a Desktop app does not need Node, Bun or the Convex CLI?
3. **Desktop redirect URIs.** Can a public Desktop client register `rumik://` and localhost loopback
   redirect URIs?
4. **Recurring upgrade token lifecycle.** How long does a token last, and can it be refreshed, when
   a customer upgrades on a schedule?
5. **Free plan limits and OAuth verification.** How many projects does the Free plan allow per team,
   and what verification passes the 100-team OAuth limit?

### 6.2 Draft email to `platforms@convex.dev`

Not sent. The owner sends it.

> **Subject:** Questions about OAuth, deployment push and team limits for a third-party Desktop app
>
> Hello,
>
> We are building Rumik, an open-source (AGPL-3.0) workspace for docs, specs and issues, on Convex. Its
> Desktop app can connect a user's own Convex team and deploy the backend for them. We want to
> confirm five platform behaviors before we commit to that design:
>
> 1. Does the OAuth flow support public PKCE, so a Desktop client needs no `client_secret`?
> 2. Is there an HTTP API that pushes a precompiled backend bundle without the Convex CLI?
> 3. Can a public Desktop client register `rumik://` and localhost loopback redirect URIs?
> 4. For a customer who upgrades on a schedule, how long does an upgrade token last, and can it be
>    refreshed?
> 5. What are the Free plan project limits per team, and what verification is needed to exceed the
>    100-team limit for OAuth apps?
>
> Our current plan uses the CLI for setup and makes the Desktop wizard conditional on your answers.
> Thank you for any pointers to the relevant documentation.
>
> Cristian Sotomayor
> Creator of Rumik (rumik.dev)
> contacto@niway.dev

---

## Related

- [BYOC multi-server and setup design (2026-12-14)](2026-12-14-byoc-multi-server-and-setup-design.md):
  the predecessor. This spec re-sequences its backlog.
- BYOC CLI MVP strategy (2026-12-15): a proposal that lives on its own worktree branch, not on
  `main`. Its Phase 3 wording ("billed per seat or per team") is **superseded by the no-seat rule
  (C2)** and is not carried forward.
- [Architecture invariants](../architecture.md), [usage metering](../09-usage-metering.md),
  [pricing and unit economics](../08-pricing-and-unit-economics.md),
  [decisions and open questions](../11-decisions-and-open-questions.md).
- [Agents](../features/agents.md), [docs bank](../features/docs-bank.md),
  [production deploy](../features/production-deploy.md), [fork and self-host](../fork-and-self-host.md).
