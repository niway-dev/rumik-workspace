---
title: BYOC Multi-Server, Zero-Code Setup Wizard, and Email Providers
status: draft
date: 2026-12-14
owner: Cristian Sotomayor
---

# BYOC Multi-Server, Zero-Code Setup Wizard, and Email Providers

> **Update (2026-12-16):** strategic priority and sequencing have changed. Rumik Cloud comes first,
> the BYOC CLI moves to Phase 2, and the Desktop 3-step OAuth wizard (backlog B4) is deferred until
> `platforms@convex.dev` confirms public PKCE, an HTTP bundle push without the CLI, and the 100-team
> OAuth limit. See [Cloud-First Three-Track Strategy](2026-12-16-cloud-first-three-track-strategy.md).
> The sections below are kept unchanged for their technical detail. Where their sequencing differs
> from the 2026-12-16 spec, the 2026-12-16 spec governs.

> Status: **Draft spec for owner review and spike validation.** Follow the validation plan in
> Section 7 before committing to implementation.

## 1. Context, Owner Direction, and Separation of Facts

### 1.1 Owner's direction (approved intent)

- **BYOC is the primary product model:** Rumik must not force users onto Niway's Convex bill or a
  central account database. Every customer or team should be able to own their Convex deployment,
  secrets, email provider, and identity providers.
- **No central user directory / zero tracking by default:** Rumik never maintains a central root of
  accounts mapping `email -> workspaces/servers`. Server discovery happens through explicit URLs and
  signed invitation links carrying the target server origin.
- **Zero-intermediary secrets:** Niway/Rumik servers must never store or see customer secrets
  (`BETTER_AUTH_SECRET`, email provider API keys, OAuth client secrets, Convex deploy keys).
- **Desktop-first automatic setup; Web points users to their own Convex (or Desktop):** If direct
  zero-intermediary setup is cleaner and safer from Desktop (Tauri/Rust, no browser CORS limits),
  ship the automatic wizard in Desktop first while Web offers the capped trial sandbox and guided
  connection to the user's own Convex deployment.
- **Multi-account and multi-server in one client:** One person can hold isolated sessions across
  multiple servers and multiple identities simultaneously (e.g. `cristian@gmail.com` on a personal
  BYOC server + an invited studio server, alongside `cristian@company1.com` on a company server)
  without one login overwriting or leaking into another.
- **Capped "Try Rumik" sandbox:** Keep a low-friction trial on Rumik's managed deployment with hard
  quotas so visitors can evaluate the product without turning Rumik's cloud into a free hosting tier,
  with a clear export/migration path to BYOC.
- **Pluggable server providers configured without coding:** When `EMAIL_PROVIDER` is unset the
  server sends no mail (`none`, with OAuth + copyable links); the BYOC setup wizard recommends
  **Cloudflare Email Service** as the real provider, with **Resend** next. Auth and tool providers (Google OAuth, Passkeys/FIDO2, GitHub, SAML/OIDC SSO, connected
  tools) follow the same env-var management pattern inside the customer's Convex deployment.
- **Opt-in cross-device profile sync only:** Moving a local list of saved servers to a second device
  starts as manual URL entry or an encrypted local export file; any cloud sync of the server list
  must remain strictly opt-in and out of the open-source core's mandatory path.

### 1.2 Validated facts in the codebase today (`main` + `feat/google-oauth`)

- **Local SQLite replicas are already multi-server and multi-account safe:**
  - Desktop Rust (`apps/desktop-tauri/src-tauri/src/replica/commands.rs`) keys every replica file by
    `profile_file_name(&deployment_url, &user_id, &workspace_id)`.
  - Web OPFS (`apps/fullstack-fn-and-convex/src/lib/sync/open-web-replica.ts`) hashes
    `(deploymentUrl, userId)` for storage isolation and retired-replica markers.
- **Auth and invitations already live inside each Convex deployment:**
  - Better Auth runs as a Convex component (`packages/convex-api/convex/auth.ts`) with
    `requireEmailVerification: true`, `crossDomain` enabled for Desktop origins, and optional Google
    OAuth (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` on `feat/google-oauth`).
  - Invitations (`packages/convex-api/convex/model/invitations.ts`) are single-use tokens bound to
    the lowercased verified email, with `previewInvitation` and `acceptInvitation` already listed in
    `packages/convex-api/convex/lib/publicAllowlist.ts`.
- **Current single-server bottlenecks in clients:**
  - Desktop (`apps/desktop-tauri/src/lib/convex.ts` and `src/lib/auth-client.ts`) constructs one
    static `ConvexReactClient(VITE_CONVEX_URL)` and one static `createAuthClient` using
    `crossDomainClient()` with its single default `localStorage` cookie key.
  - Desktop `account-storage.ts` persists only one `LAST_PROFILE_KEY` (`{ userId, workspaceId }`).
  - Web (`apps/fullstack-fn-and-convex/src/lib/auth/auth-server.ts`) proxies `/api/auth/*` to a
    single build/worker-configured `VITE_CONVEX_SITE_URL`.

### 1.3 Hypotheses to validate before committing (Section 7)

- **H1:** Convex OAuth + Management API allows a Desktop app (Rust `reqwest`) to create a project/
  deployment, push a prebuilt `@rumik/convex-api` release, and set environment variables
  (`POST /api/v1/update_environment_variables`) without requiring the user to install Node/Bun/CLI.
- **H2:** Cloudflare Email Service REST API can be invoked directly from a Convex action using a
  scoped Cloudflare API Token + Account ID + verified domain with acceptable deliverability and
  error reporting.
- **H3:** `@convex-dev/better-auth`'s `crossDomainClient()` supports isolated per-server storage
  (via custom `storage` / `storagePrefix` backed by OS Keychain in Tauri) so switching between
  `cristian@gmail.com@serverA` and `cristian@company1.com@serverB` never clobbers session tokens.

### 1.4 Pending decisions (owner call after spikes)

- **D1 — Deployment push mechanism:** Can Desktop push `@rumik/convex-api` directly via Convex's
  deployment push API, or should Step 1 use a thin bundled/invoked `convex deploy` / Convex template
  link? _(Decided by Spike S1.)_
- **D2 — Web BYOC topology:** Should Web BYOC be (a) each customer connects their own domain/Worker
  to their Convex (keeping `HttpOnly` cookies per origin), or (b) a shared `app.rumik.dev` SPA
  connecting directly to arbitrary `*.convex.site` via `crossDomain`? _(Security trade-off in
  Section 6.2.)_
- **D3 — Anonymous usage metrics:** Whether to collect strictly opt-in, privacy-preserving aggregate
  telemetry (e.g., anonymous daily active client ping with no email, workspace name, or server URL)
  or rely solely on download/GitHub/sandbox metrics.

---

## 2. Entry Flow and Zero-Tracking Invitation Protocol

### 2.1 Entry screen ("What do you want to do?")

When a client has **zero saved servers** locally, it shows a clean two-choice entry screen (no empty
server sidebar):

1. **Button A — Try Rumik (Capped Sandbox):**
   - Connects immediately to Rumik's managed trial deployment (`trial.rumik.dev`).
   - Enforces server-side trial quotas, active only when `TRIAL_SANDBOX_MODE=true` (implemented in
     `trialQuotas.ts`): 1 owned workspace per person, 3 active members per workspace (pending
     invitations count as seats when inviting, and `reactivateMember` enforces the cap too), 500
     issues, 50 docs, and no agent or agent-key creation. Issue and doc counts come from the
     workspace counters and include archived rows, so archiving does not free quota. A visible quota
     meter and a one-click export/migration guide to BYOC are still planned.
2. **Button B — Set up your own cloud (BYOC):**
   - **Desktop (Tauri):** Launches the 3-step zero-code **Setup Your Cloud** wizard (Section 4).
   - **Web:** Shows the guided BYOC setup path (link to download/open Desktop for zero-intermediary
     automatic setup, or step-by-step instructions to connect an existing Convex deployment).
3. **Secondary link below both buttons — "Invited to a team?":**
   - Opens a single input accepting either a server URL (`https://acme-eng.convex.site` or
     `https://rumik.acme.com`) or a full invitation link.

Once the user has **>= 1 saved server**, the local **Server & Account Rail** appears on the left,
letting them switch servers/identities in one click or add another server.

### 2.2 Invitation flow without a central account root

Invitations never touch a Niway central database:

1. An admin in their own Convex deployment (`https://acme-eng.convex.site`) invites
   `cristian@company1.com` with role + team scopes (`invitations.createInvitation`).
2. That Convex deployment sends an email (via its configured Cloudflare Email Service / Resend
   adapter) or returns a copyable link:
   - Web link: `https://rumik.dev/join?server=https%3A%2F%2Facme-eng.convex.site&token=<token>`
   - Desktop deep link: `rumik://join?server=https%3A%2F%2Facme-eng.convex.site&token=<token>`
   - Custom-domain BYOC link (when the customer hosts their own web origin):
     `https://rumik.acme.com/invite/<token>`
3. The invitee clicks the link **without needing a pre-existing account**:
   - The client validates that `server` is a strict `https://` origin (no `http://` outside
     `localhost`, no credentials/userinfo in URL, no arbitrary path traversal).
   - The client calls the Convex query `previewInvitation(token)` **directly against the server's
     `.convex.cloud` URL** to fetch workspace name, role, inviter display name, and masked email hint
     (`c***@company1.com`). Convex queries run on `.convex.cloud`, while the Better Auth HTTP routes
     (sign-in, OAuth callback) run on `.convex.site`. The join link carries the `.convex.site`
     origin, so the client derives the `.convex.cloud` URL from it (same deployment name), or the
     link carries both origins.
   - **Explicit Host-Trust Gate:** The UI prominently displays the target host
     (`acme-eng.convex.site`) and asks the user to confirm trusting this server before showing any
     sign-in buttons.
4. The invitee signs in or creates an account **directly on `acme-eng.convex.site`** (via Google
   OAuth, Passkey, or email+password).
5. Upon verified authentication matching the invited email, the client calls
   `acceptInvitation(token)` on `acme-eng.convex.site` and saves
   `{ serverId, convexUrl, convexSiteUrl, label, email, userId, lastWorkspaceId }` to the device's
   local `ServerRegistry`.
6. **Returning on a new device:** No central directory is queried. The user either enters the team's
   server URL (`rumik.acme.com` / `acme-eng.convex.site`), clicks a server bookmark, or imports an
   encrypted local server-list backup (future opt-in). Because membership already exists on that
   Convex server, signing in with Google/Passkey immediately restores access to all workspaces there.

---

## 3. Multi-Account and Multi-Server Client Architecture

### 3.1 Local `ServerRegistry` (device-only, zero PII sent to Niway)

Replace the single static `VITE_CONVEX_URL` / `LAST_PROFILE_KEY` assumption with a local registry
stored in the app data directory (Desktop) or browser storage (Web):

```ts
export type ServerProfile = {
  /** Stable local UUIDv7 identifying this (server, account) slot. */
  id: string;
  /** Display label (workspace or server name, editable locally). */
  label: string;
  /** Hosting badge shown in the switcher. */
  kind: "byoc" | "invited" | "trial" | "self-hosted";
  /** Convex cloud URL for realtime queries/mutations/sync. */
  convexUrl: string;
  /** Convex site URL for Better Auth HTTP routes and `/agent/v1`. */
  convexSiteUrl: string;
  /** Optional custom web origin if the team hosts its own frontend. */
  webUrl?: string;
  /** Last signed-in identity on this server (null until sign-in completes). */
  account: {
    userId: string;
    email: string;
    lastWorkspaceId: string | null;
  } | null;
};
```

Key invariants:

- **One `(ConvexReactClient, AuthClient, KeychainSlot, SQLiteReplica)` tuple per `ServerProfile.id`:**
  Each saved server profile stores its own connection URLs (`convexUrl`, `convexSiteUrl`, optional
  `webUrl`), its own encrypted OS Keychain session slot (`rumik.auth.<profileId>`), and its own
  SQLite replica file (`profile_file_name(convexUrl, userId, workspaceId)`). Switching servers
  cleanly tears down subscriptions of the previous `ConvexReactClient`, hydrates the target
  profile's Keychain slot, opens its isolated SQLite replica, and mounts its `AuthClient`.
- **Desktop Google OAuth follows RFC 8252 (System Browser -> Deep Link -> Single-Use `ott`):**
  Google blocks OAuth inside embedded webviews (`disallowed_useragent`). Desktop opens the system
  browser against the target server's OAuth flow (`SITE_URL` / `convexSiteUrl`), Better Auth's
  `crossDomain` plugin issues an ephemeral single-use `ott` (~3 min TTL) without ever placing the
  session cookie in the URL, the browser redirects to `rumik://auth/callback?profile=<id>&ott=<token>&state=<state>`,
  and Desktop exchanges that `ott` via `POST /api/auth/cross-domain/one-time-token/verify` before
  persisting `Set-Better-Auth-Cookie` into `rumik.auth.<profileId>`.
- **Two accounts on the same or different servers never collide:**
  - `cristian@gmail.com` on `personal.convex.site` has `ServerProfile` A, Keychain slot A, SQLite
    replica A, and mirror folder A.
  - `cristian@company1.com` on `acme-eng.convex.site` has `ServerProfile` B, Keychain slot B, SQLite
    replica B, and mirror folder B.
  - Signing out of B wipes only B's Keychain session and retires only B's SQLite replica.

### 3.2 Session & cookie isolation (why it is safe — and the Web caveat)

Answering _"is connecting multiple accounts without breaking cookies insecure?"_:

- **On Desktop (Tauri) — SAFE when per-server storage is enforced:**
  - Desktop does **not** use shared browser cookies. Better Auth's `crossDomain` plugin transmits
    the session exclusively in the `Better-Auth-Cookie` header to the configured `baseURL`
    (`convexSiteUrl`).
  - **Required fix vs today's code:** Today `crossDomainClient()` uses one default `localStorage`
    key. To support multiple servers safely, each `ServerProfile` MUST pass its own scoped storage
    adapter (`storagePrefix: "rumik.auth." + profile.id`) backed by the **OS Keychain** via Tauri
    IPC (macOS Keychain / Windows Credential Manager / Linux Secret Service) rather than plaintext
    `localStorage`.
  - A token stored under `profile.id` is only ever attached to requests targeting
    `profile.convexSiteUrl`. Server A can never read, overwrite, or receive Server B's session.
- **On Web — explicit security boundary:**
  - Browsers isolate `HttpOnly` cookies **by origin**, not by arbitrary Convex host.
  - If a single shared web origin (`app.rumik.dev`) stored session tokens for 5 different BYOC
    servers in `localStorage` via `crossDomainClient()`, a single XSS bug on `app.rumik.dev` could
    exfiltrate tokens for all 5 servers at once.
  - **Recommended Web posture:**
    - For **Try Rumik** (`rumik.dev`) and **dedicated-domain BYOC** (`rumik.company1.com`): keep the
      current same-origin `/api/auth/*` proxy with `HttpOnly; Secure; SameSite=Lax` cookies.
      Different origins are isolated by the browser itself — zero cookie collision, zero token
      exposure to JS.
    - For **multi-account corporate + personal switching in one window**: use **Desktop (Tauri)**
      with OS Keychain isolation as the recommended client. (If shared-origin Web multi-server is
      ever added later, require strict CSP + short-lived tokens + explicit user opt-in.)

---

## 4. Zero-Code "Setup Your Cloud" Wizard (3 Steps)

Designed **Desktop-first** (Rust `reqwest` talks directly to Convex Management API with zero CORS
proxy and zero secret transit through Niway):

### Step 1 — Connect Convex & Master Account

- **Primary path (Convex OAuth):** User clicks **"Connect with Convex"**, completes OAuth in system
  browser (`rumik://convex-oauth-callback` or localhost loopback redirect), picks their Convex Team,
  and names the project (e.g., `rumik-prod`).
- **Fallback / self-hosted path:** Expandable "Manual / Self-Hosted" drawer accepting a Convex
  Deployment URL + temporary Deploy Key (works for self-hosted Convex Docker too).
- **Backend deploy:** Pushes the pinned, signed `@rumik/convex-api` release to the customer's
  deployment (exact push mechanism verified in Spike S1).
- **Master account metadata:** Collects the initial owner email and first workspace name.

### Step 2 — Encryption Secret & Email Service

- **Encryption secret (`BETTER_AUTH_SECRET`):** Generated locally on the user's machine via CSPRNG
  (256-bit base64url). Never leaves the user's device except directly over HTTPS to their Convex
  deployment.
- **`SITE_URL`:** Set to the deployment's `convexSiteUrl` (for Desktop-only/crossDomain) or the
  customer's custom web domain (`https://rumik.acme.com`).
- **Email Provider selector (stored as Convex env vars):**
  - **Cloudflare Email Service (the wizard's recommended provider; the default choice it
    pre-selects):** `EMAIL_PROVIDER=cloudflare`, `CF_ACCOUNT_ID`,
    `CF_EMAIL_API_TOKEN` (scoped to Email Sending only), `MAIL_FROM`.
  - **Resend:** `EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `MAIL_FROM`.
  - **None (the runtime default when `EMAIL_PROVIDER` is unset; OAuth + copyable invite links):**
    `EMAIL_PROVIDER=none` (zero email provider required;
    verification links continue logging to Convex for emergency fallback).
- **"Send test email" button:** Calls a guarded admin action on the customer's Convex deployment to
  verify delivery to the Master email before finishing.

### Step 3 — Auth & Tool Providers (Extensible)

- **Google OAuth:** Displays the exact precomputed Callback URL
  (`<SITE_URL>/api/auth/callback/google`), a direct link to
  `https://console.cloud.google.com/auth/clients`, and inputs for `GOOGLE_CLIENT_ID` and
  `GOOGLE_CLIENT_SECRET`.
- **Passkeys (FIDO2):** Toggleable (Phase 2 Better Auth plugin — zero external API keys).
- **Future providers using the exact same env-var push pattern:** GitHub OAuth, SAML/OIDC SSO
  (`@better-auth/sso`), GitHub PR webhooks, Linear Importer key.
- **Finish & Revoke:** Pushes all selected environment variables directly to the customer's Convex
  deployment via `POST https://<deployment>.convex.cloud/api/v1/update_environment_variables`,
  **discards and revokes** the temporary Convex setup token, and opens the new server to sign in as
  Master Owner.

### Post-Setup — Server Admin Panel (`Settings -> Server & Providers`)

- Accessible only to workspace owners who authenticate with a fresh short-lived Convex OAuth/Deploy
  Key session when modifying deployment env vars (regular app sessions never hold Convex
  management privileges!).
- Supports rotating `BETTER_AUTH_SECRET`, switching email providers (`cloudflare` <-> `resend`),
  adding/removing OAuth/SSO providers, and testing email delivery.

---

## 5. Pluggable Email Adapter Inside Convex

All auth, verification, and invitation logic remains **100% inside Convex** (`packages/convex-api`).
Email delivery is a thin outbound port invoked from Convex actions:

```ts
export type OutboundEmail = {
  to: string;
  subject: string;
  text: string;
  html?: string;
};

export interface EmailSender {
  send(message: OutboundEmail): Promise<void>;
}
```

Adapters selected by `EMAIL_PROVIDER` (Convex env var):

1. **`cloudflare` (the recommended real provider, not the runtime default):** Calls Cloudflare Email Service REST API directly via
   `fetch()` with `CF_ACCOUNT_ID`, `CF_EMAIL_API_TOKEN`, and `MAIL_FROM`. Requires zero Cloudflare
   Worker code on the customer's side and never moves auth/DB out of Convex.
2. **`resend`:** Calls `https://api.resend.com/emails` via `fetch()` with `RESEND_API_KEY` and
   `MAIL_FROM` (or `@convex-dev/resend` for durable retries when needed).
3. **`none` (the runtime default: it is used whenever `EMAIL_PROVIDER` is unset or blank):** Logs verification URLs to Convex logs (exact
   current behavior in `packages/convex-api/convex/auth.ts`) and relies on Google OAuth + copyable
   invitation links.

---

## 6. Security & Threat Model

| Threat                                                 | Mitigation (non-negotiable)                                                                                                                                                                                                                                    |
| ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Rumik / Niway sees customer secrets**                | Desktop Rust calls Convex Management API directly; `BETTER_AUTH_SECRET` is generated locally via OS CSPRNG; no secret is logged, cached on disk in plaintext, or sent to Niway.                                                                                |
| **Phishing via malicious `/join?server=evil.example`** | Strict `https://` origin parser (rejects non-HTTPS except `localhost`, rejects embedded credentials/paths); mandatory Host-Trust confirmation screen showing the exact domain before rendering login controls; never auto-sends tokens to an untrusted host.   |
| **Cross-server session leak / cookie collision**       | Desktop stores each server's `Better-Auth-Cookie` under an isolated OS Keychain slot keyed by `profile.id`, and sends it only to `profile.convexSiteUrl`. SQLite replicas and `.md` mirrors are already partitioned by `(deploymentUrl, userId, workspaceId)`. |
| **Shared-origin Web XSS exfiltrating all servers**     | Keep same-origin `HttpOnly` cookies on dedicated domains (`rumik.dev`, `rumik.company1.com`); keep multi-server switching Desktop-first until a safe Web isolation model is verified.                                                                          |
| **Long-lived Convex admin token stolen from client**   | The Convex OAuth / Deploy Key used in the wizard is held in memory only for the duration of setup, never persisted in SQLite or `localStorage`, and revoked/cleared immediately on finish or cancel.                                                           |
| **Abuse of "Try Rumik" free sandbox**                  | Server-side quota enforcement in Convex mutations (workspace/issue/doc/member caps + agent rate limits) rather than client-side checks.                                                                                                                        |
| **Unverified email claiming an invitation**            | Preserved from `docs/features/auth.md`: `requireVerifiedIdentity` requires `emailVerified === true` (either via OAuth provider verification or verified email token).                                                                                          |

---

## 7. Validation Plan (Spikes Before Full Build)

Per `AGENTS.md`, validate Convex Platform APIs, Cloudflare Email Service, and multi-server session
isolation with minimal spikes before building the full UI:

| Spike                                              | What to prove                                                                                                                                                                                                        | Pass criterion                                                                                                                                                                                   | Fallback if blocked                                                                                                                                                                                    |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **S1 — Convex BYOC Provisioning**                  | Test Convex OAuth App + `POST /v1/teams/:id/create_project` + deploying `packages/convex-api` + `POST /api/v1/update_environment_variables` from Rust/Bun. Also test browser CORS on `update_environment_variables`. | Programmatically provisions a fresh dev/prod Convex deployment, pushes schema + Better Auth component, sets `BETTER_AUTH_SECRET` + `SITE_URL`, and serves `/api/auth/get-session` with HTTP 200. | If pushing code without CLI is unsupported by Management API, bundle a 1-click guided CLI / GitHub "Deploy to Convex" step for Step 1 while keeping Steps 2–3 (env vars) 100% API-driven from Desktop. |
| **S2 — Cloudflare Email Service from Convex**      | Send a real verification + invitation email from a Convex action to `fetch()` against Cloudflare Email Service REST API using a scoped token.                                                                        | Email arrives in Gmail/Workspace inbox with valid SPF/DKIM/DMARC, latency `< 3s`, and typed error surfaced on invalid token/unverified domain.                                                   | Ship `resend` adapter first and keep `cloudflare` behind the same `EmailSender` port once Cloudflare Email Service REST permissions are confirmed.                                                     |
| **S3 — Desktop Multi-Server & Keychain Isolation** | Connect Desktop Tauri simultaneously to two distinct Convex deployments with two different emails (`gmail` + `company`), switch back and forth online and offline, and sign out of one.                              | Switching takes `< 200ms`, neither session clobbers the other, OS Keychain holds two separate entries, signing out of Server B leaves Server A signed in and its SQLite replica untouched.       | Use Tauri Stronghold / encrypted file store if OS Keychain UX triggers repeated prompts on Linux.                                                                                                      |

---

## 8. Small Backlog with Acceptance Criteria

Sequenced into small, independently shippable PRs (do not build all at once):

### B0 — Validation Spikes (S1, S2, S3)

- **AC:** Written evidence recorded in this spec (and feature docs upon approval) answering D1, D2,
  and Cloudflare Email Service API contract.

### B1 — Convex Pluggable Email Adapter (`cloudflare` + `resend` + `none`)

- **Scope:** `packages/convex-api/convex/lib/email.ts`, wire into `auth.ts` (`sendVerificationEmail`)
  and `invitations.ts` (optional email dispatch on invite creation), plus `sendTestEmail` owner
  action.
- **AC:**
  - `EMAIL_PROVIDER=none` (or unset) preserves exact existing log behavior; all existing tests pass.
  - `EMAIL_PROVIDER=cloudflare` and `EMAIL_PROVIDER=resend` validate their required env vars fail-closed
    without leaking secret values in errors, and pass mocked HTTP contract tests.
  - Invitation emails embed the configured `SITE_URL` + server origin and single-use token.

### B2 — Desktop Multi-Server `ServerRegistry` & Keychain Session Isolation

- **Scope:** `apps/desktop-tauri` dynamic `(ConvexReactClient, AuthClient)` provider, OS Keychain
  per-server storage adapter for `crossDomainClient`, local `ServerRegistry`, and left Server &
  Account switcher rail.
- **AC:**
  - User can add two Convex servers with two different emails (`gmail` and `company`), switch
    between them without losing sessions, and work offline on each isolated SQLite replica.
  - Signing out of Server B revokes only Server B's session and retires only Server B's replica.
  - Zero-server state renders the clean 2-button Entry screen ("Try Rumik" / "Setup Your Cloud" +
    "Invited to a team?").

### B3 — Zero-Tracking Invitation Join Flow (`/join` & `rumik://join`)

- **Scope:** Host validator, `previewInvitation` against target server, Host-Trust confirmation
  screen, sign-in/sign-up + `acceptInvitation` + save to local `ServerRegistry`.
- **AC:**
  - Opening a valid join link shows workspace preview + explicit host confirmation (`https://` only;
    rejects malformed/non-HTTPS URLs).
  - Accepting with a brand-new account via Google OAuth or email+password creates the account on the
    target Convex server, joins the workspace, and adds the server locally without calling any
    central Rumik API.

### B4 — Desktop 3-Step BYOC Setup Wizard & Server Admin Env Push

- **Scope:** Rust Tauri commands calling Convex Management API directly (`create_project`,
  `update_environment_variables`), 3-step wizard UI (Convex & Master -> Encryption Secret & Email ->
  Auth Providers), and post-setup Server Admin screen.
- **AC:**
  - `BETTER_AUTH_SECRET` is generated locally via CSPRNG and pushed directly to the user's Convex
    deployment; setup token is cleared from memory on completion/cancel.
  - Owner can configure Cloudflare/Resend + Google OAuth without touching CLI, send a test email,
    and immediately sign in to their new workspace.

### B5 — "Try Rumik" Capped Sandbox Quotas & BYOC Export

- **Scope:** Server-side quota guard enabled only when `TRIAL_SANDBOX_MODE=true` on Rumik's demo
  deployment + UI quota indicator + export/upgrade CTA to BYOC.
- **AC:**
  - Trial deployment enforces hard server-side caps (workspace/issue/doc/member limits) with clear
    typed errors; BYOC/self-hosted deployments (`TRIAL_SANDBOX_MODE` unset) have zero artificial
    caps.
