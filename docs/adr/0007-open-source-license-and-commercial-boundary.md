# ADR-0007: MIT Open-Source Core & Commercial Services Boundary

- **Status:** accepted by owner (2026-12-08) — ready for Fable review of repo/packaging boundaries
- **Decides:** License for the open-source core, SDK, CLI, and MCP versus the commercial boundary for Managed Cloud, Managed BYOC, and optional enterprise governance.

## Context

Owner direction clarified on 2026-12-08 (aligned with Wachiman's commercial protection philosophy):

1. **Individual / personal use** should be free and easy to adopt on the user's own infrastructure (BYOC Convex or self-hosted Docker).
2. **Multi-person companies / commercial teams** should have a clear, fair commercial path to pay for using the software (without predatory per-seat pricing — e.g., flat/tier org license or usage-based Managed Cloud/BYOC).
3. **Anti-clone protection:** Competitors must not be able to take the codebase, rebrand it, and sell it as a competing hosted SaaS without paying or contributing back.
4. **Managed hosting option:** Companies and users who do not want to create or manage a Convex account can pay Niway directly for Managed Cloud (or Managed BYOC).

> **Note vs. earlier draft (`08-pricing-and-unit-economics.md`):** Earlier notes assumed pure permissive open source without commercial-use restrictions on the core. This ADR explicitly captures the owner's updated preference for commercial protection and lays out the exact 3 legal architectures so owner + Fable can pick one cleanly.

## Candidate Models (Pick One With Fable)

### Option A (Matches Owner's Exact Words Closest): **Fair Source / Source-Available Commercial Threshold (FSL / PolyForm / Custom Commercial Threshold) + Apache-2.0 SDK/CLI/MCP**

- **SDK, CLI, MCP, schemas (`packages/core`, `packages/cli`, `packages/mcp`):** **Apache-2.0** (true OSI open source — zero friction for agents, CI pipelines, and ecosystem integrations).
- **App & Backend (`apps/web`, `apps/desktop`, `convex/`):** **Source-Available with Commercial Threshold** (e.g., **free for personal / solo use** — 1 user or up to N non-commercial/small-team users — and **prohibits reselling as a competing hosted service**; multi-person commercial organizations running self-hosted/BYOC purchase a simple **flat org commercial license**, or subscribe to **Niway Managed Cloud / Managed BYOC** where the license is included).
- _Pros:_ Directly enforces "free for individuals, paid for multi-person companies, protected from SaaS clones" — similar to Wachiman, Sentry (FSL), n8n (Sustainable Use License), and Convex's own self-hosted backend (FSL-1.1-Apache-2.0).
- _Cons:_ Cannot be marketed as OSI-certified "Open Source" for the main app (must be called **Source-Available / Fair Source**; only the SDK/CLI/MCP are OSI Open Source).

### Option B: **Dual License AGPL-3.0 + Commercial (App/Backend) + Apache-2.0 (SDK/CLI/MCP)**

- **App & Backend:** **AGPL-3.0** (100% OSI Open Source) + paid Commercial License option.
- **SDK, CLI, MCP:** **Apache-2.0**.
- _Pros:_ Legally OSI Open Source; blocks closed-source SaaS clones (anyone hosting modified code must open-source it under AGPL); most mid/large companies prefer paying for a commercial license or Managed Cloud rather than dealing with AGPL compliance.
- _Cons:_ A company _can_ legally run an unmodified AGPL instance internally for 500 employees for $0 without violating AGPL, so it protects against SaaS clones more strongly than against large unmodified internal company usage.

### Option C: **Open Core (Apache-2.0 Core + Paid Commercial Team/Enterprise Pack `ee/`)**

- **Solo/Core App + SDK + CLI + MCP:** **Apache-2.0** (free forever, single-user or basic workspace).
- **Commercial Multi-Person / Team & Control Plane (`ee/`):** Multi-member RBAC/org governance, Enterprise SSO/Okta/SAML/SCIM, audit logs, shared team draft reviews, Control Plane, Managed Cloud & Managed BYOC.
- _Pros:_ Pure Apache-2.0 on the core; monetization scales naturally when a solo user grows into a multi-person company needing team features or managed hosting.
- _Cons:_ Someone can still fork the Apache-2.0 solo/core layer; requires discipline deciding which team features live in `ee/` without feeling crippled.

## Decision (Settled by Owner — 2026-12-08)

Adopt **MIT License** for the entire open-source core (`packages/*`, `apps/*`, `convex/`, CLI, MCP, and `./rumik setup` BYOC provisioning), paired with a clean commercial services/operations boundary:

1. **MIT Core (Zero Friction, Maximum Growth & Sponsorships):**
   - Deliberate strategic bet inspired by **`mikecann/threadbear`** (MIT) and **T3 Code**: prior to mass adoption, frictionless MIT open source is the strongest distribution, sponsorship, and Convex co-marketing engine.
   - Any individual or team can fork, self-host, or run `./rumik setup` into their own Convex account with zero legal blockers.
2. **Commercial Revenue Path (Without Restricting Self-Hosters):**
   - **Niway Managed Cloud:** Usage-based pricing, unlimited people and agents, zero Convex account setup required.
   - **Managed BYOC:** Customer pays Convex directly; Niway charges a management fee for provisioning, upgrades, monitoring, and support.
   - **Optional Enterprise Governance Pack (`ee/` / separate commercial repo, post-MVP):** Multi-workspace fleet Control Plane, Bridge tenant migrations, SCIM/compliance exports, and SLA support.
   - **Sponsorships:** Clean MIT licensing removes legal barriers for corporate sponsors.
3. **Convex Self-Hosted License Transparency:**
   - Clearly document in `LICENSING.md` that while Rumik itself is **MIT**, Convex's optional self-hosted backend binary is licensed under **FSL-1.1-Apache-2.0**.

## Consequences

- Regardless of option A/B/C, **keeping `@rumik/core`, CLI, and MCP under Apache-2.0** guarantees zero friction for developers integrating agents, scripts, and CI/CD pipelines.
- Users who don't want a Convex account always have a frictionless **Niway Managed Cloud** path (usage-based, unlimited people & agents) that bundles the commercial license automatically.
- Requires legal review of exact license text before public Alpha (Phase 3) — reuse/adapt Wachiman's exact license pattern if choosing Option A.

## Non-goals

- Charging per-seat fees on either commercial self-hosted licenses or Managed Cloud (flat org tier or usage-based only).

## Reopen Condition

Must be finalized (`accepted`) in Step 0.6 before creating the public repository.
