# ADR-0005: Decentralized Auth (`@convex-dev/better-auth`), Enterprise OIDC/SAML, and BYOC Isolation

- **Status:** proposed (2026-12-08 — 90% ready for Fable review). Detailed by the [membership and delegated agents ADR](0012-membership-in-app-tables-and-agents-as-delegated-actors.md), pending implementation.
- **Decides:** Authentication architecture, identity ownership, agent credentials, CLI login, and BYOC deployment independence without a central vendor user database.

## Context

The user explicitly requires avoiding a centralized authentication database owned by Niway/the vendor, while supporting modern OAuth/OIDC/SAML identity providers (Google, GitHub, Okta, Entra ID, custom OIDC) across self-hosted, BYOC Convex, and managed deployments. In addition, AI agents and CLI workflows require scoped, revocable credentials that distinguish human identity from delegated agent actions.

## Decision

1. **Deployment-Local Auth via Better Auth (`@convex-dev/better-auth`):**
   - Authentication runs **directly inside each Convex Data Plane deployment** using the official `@convex-dev/better-auth` component (users, sessions, accounts, and workspace memberships live in the tenant's own Convex tables — **zero dependency on any central Niway database**).
   - **Pluggable Identity Providers (IdPs):**
     - Standard OAuth 2.0 / OIDC providers enabled via deployment env/config: **Google**, **GitHub**, generic OIDC, and optional email/password or magic link for self-hosted dev setups.
     - Enterprise SSO via **`@better-auth/sso`**: **Okta**, **Microsoft Entra ID**, and arbitrary **OIDC / SAML 2.0** providers configured per deployment/organization so enterprises keep their own IdP as the identity authority.
2. **CLI & Agent Authentication:**
   - **Human CLI login (`ol auth login`):** Uses **OAuth 2.0 Device Authorization Grant** (Better Auth Device Flow plugin) directly against the target workspace's `deploymentUrl`, storing short-lived refreshable tokens in OS keychain (never plaintext in repo).
   - **Agent / CI Credentials:** Issued via **`@better-auth/api-key`** (scoped, prefixed, expiring, revocable, rate-limited API keys). Every agent key binds to `(workspaceId, delegatingUserId, actorId, scopes)` — e.g., `issues:read`, `drafts:write` (without `drafts:publish` by default so agents propose drafts and humans approve).
3. **Strict Separation of Data Plane vs. Optional Control Plane:**
   - **Data Plane (Open Source Core):** Runs 100% standalone. A client connects with just a `deploymentUrl` (local self-hosted Docker Convex, customer's BYOC Convex Cloud deployment, or managed Convex deployment).
   - **Control Plane (Optional Commercial Service):** Manages billing, provisioning, schema rollouts, and workspace-to-deployment routing (`WorkspaceDeployment { workspaceId, deploymentUrl, hostingMode, schemaVersion, routingEpoch }`). It **never** sits in the hot read/write path and **never** holds user passwords or workspace issue payloads.
4. **1-Click BYOC Provisioning (Phase 3):**
   - Uses **Convex OAuth 2.0 Platform APIs** (team-scoped OAuth tokens) so a user authorizes creating a project and deploying the open-source backend directly into **their own Convex account** (customer pays Convex directly). Deployment secrets never reach browser/CLI clients.
5. **Offline Revocation Reality (Honest Security Model):**
   - Revoking a user or agent key immediately blocks all future server mutations/queries and sync fetches. Already-cached local data on a disconnected device cannot be remotely wiped while offline; mitigate via short-lived session checks on reconnect, OS-level encrypted storage where available, and explicit local cache purge on sign-out / 401/403 sync response.

## Alternatives Rejected

- **Centralized Niway Auth Database (or Clerk-only vendor lock-in):** Violates the core promise ("Your data, your infrastructure") and makes self-hosted/BYOC deployments depend on Niway's uptime and pricing.
- **External standalone Auth microservice alongside Convex:** Adds extra hosting, database, and operational burden for every self-hosted and BYOC customer.
- **Native `@convex-dev/auth` alone:** Solid for simple social login, but Better Auth provides a significantly stronger plugin ecosystem out of the box for Enterprise SAML/OIDC (`@better-auth/sso`), scoped API keys (`@better-auth/api-key`), and CLI Device Flow.

## Consequences

- Self-hosted and BYOC users own 100% of their user records, sessions, and IdP integration (Okta/Google/GitHub) inside their own Convex deployment.
- A user working across multiple independent deployments (e.g., personal BYOC + company Okta BYOC) authenticates cleanly per deployment profile (`ol profile use personal` / `ol profile use work`), matching the user's original requirement of keeping personal and corporate repos/workspaces strictly isolated.
- Requires Phase 0 spike verifying `@convex-dev/better-auth` compatibility with Convex self-hosted Docker backend + `@better-auth/sso` + `@better-auth/api-key` + Device Flow.

## Non-goals

- Global single-account cross-tenant identity federation managed by Niway across unrelated self-hosted installations.

## Reopen Condition

Reopen if Phase 0 spike reveals incompatibility between `@convex-dev/better-auth` and Convex self-hosted Docker or specific `@better-auth/sso` / Device Flow plugins in Convex's JS runtime (fallback: pure Convex OIDC/JWKS verification against external IdP + thin custom agent-token table).
