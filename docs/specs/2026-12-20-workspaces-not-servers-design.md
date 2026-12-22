# Workspaces, not servers (sign-in, invites, self-hosted)

- **Status:** proposed (2026-12-20). Tracker: [#250](https://github.com/niway-dev/rumik-workspace/issues/250).

## Summary (one minute)

Replace infrastructure-centric desktop sign-in ("Server", "BYOC", deployment URLs) with a workspace-first experience shared by desktop (`apps/desktop-tauri`) and web (`apps/fullstack-fn-and-convex`), plus a static `https://rumik.dev/join` page in `apps/web`. Every deployment publishes an unauthenticated `GET /.well-known/rumik.json` identity document so clients show workspace names and supported sign-in methods before sign-in, keeping the exact host as secondary monospace text. Invite links move to privacy-preserving fragments (`https://rumik.dev/join#<deployment-or-origin>/<token>`), so tokens never reach Rumik's servers. The web app stays scoped to Rumik Cloud; self-hosted users sign in on their own domain or desktop.

```mermaid
flowchart LR
  Invite["Invite link\nrumik.dev/join#host/token"] -->|"fragment stays local"| JoinPage["Static /join\n(apps/web)"]
  JoinPage -->|"GET /.well-known/rumik.json\n(no credentials)"| Deploy["Convex deployment\n(*.convex.site)"]
  JoinPage -->|"webUrl set"| WebApp["Web app\n(app.rumik.dev or custom)"]
  JoinPage -->|"no webUrl / desktop"| DeepLink["rumik://join?server=&token="]
  DeepLink --> Desktop["Desktop app\n(apps/desktop-tauri)"]
  Desktop -->|"GET rumik.json +\npreviewInvitation"| Deploy
  Desktop -->|"user clicks CTA\n(exact host shown)"| Auth["Better Auth +\nacceptInvitation"]
```

## What changes

| Thing                                | Today                                                     | After                                                                                        |
| ------------------------------------ | --------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Deployment identity                  | No public identity endpoint; clients show raw host        | `GET /.well-known/rumik.json` returns name, logo, mode, authMethods, signup, optional webUrl |
| Invite preview (`previewInvitation`) | Returns workspace name, role, inviter, emailHint, expired | Also returns live invited `teamNames` for the Invite screen                                  |
| Join links                           | Query `?server=&token=`; fragment rejected                | Fragment `rumik.dev/join#<host-or-deployment>/<token>`; legacy query links still parse       |
| Desktop pre-session UI               | Server bar, BYOC tag, "Servers and accounts" modal        | Cloud-first sign-in, Join, Invite, Chooser, workspace vocabulary                             |
| Host-Trust rule (`desktop-tauri.md`) | Zero requests before explicit confirmation                | Credential-less `rumik.json` + `previewInvitation` allowed; credentials wait for CTA         |
| Web auth & `/join`                   | `app.rumik.dev` login/signup/invite; no `/join` route     | Shared web-ui screens on `app.rumik.dev`; static `/join` on `apps/web`                       |
| In-app switcher                      | Panel header dropdown (`RumikSidebarSwitcher`)            | Rail top workspace mark popover grouped by deployment                                        |

## Decisions

| #   | Decision                                                                                         | Why                                                                                                                                                                             | Reopen when                                                   | Lands in                                                                 |
| --- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------ |
| 1   | Chooser unit is deployment pre-sign-in, then cached workspaces grouped by deployment             | One Convex deployment hosts many workspaces (e.g. Rumik Cloud). _Rejected:_ assuming one deployment equals one workspace.                                                       | Workspaces gain independent auth boundaries per tenant.       | `docs/features/desktop-tauri.md`, `docs/features/workspace-and-teams.md` |
| 2   | Public `GET /.well-known/rumik.json` from env vars, no PII, omit `schemaVersion`                 | Unauthenticated discovery drives name, logo, auth methods, and invite-only state; no deployment contract version exists yet. _Rejected:_ adding placeholder `schemaVersion`.    | Phase 2 `system:getMeta` ships a real contract version.       | `docs/features/auth.md`                                                  |
| 3   | Fragment invite links `https://rumik.dev/join#<host-or-deployment>/<token>` with 43-char token   | Fragment never reaches Rumik servers; 256-bit token stays unguessable; legacy `?server=&token=` still parses. _Rejected:_ short manual codes (`7Q2K-M4`).                       | Deep-link or browser fragment handling breaks on a target OS. | `docs/features/auth.md`, `docs/features/desktop-tauri.md`                |
| 4   | Static `/join` lives in `apps/web/src/pages/join.astro` (`rumik.dev`)                            | `apps/web` already serves `rumik.dev`; `apps/fullstack-fn-and-convex` serves `app.rumik.dev`. _Rejected:_ serving `/join` from the authenticated Worker.                        | `apps/web` migrates to an external repository.                | `docs/features/production-deploy.md`                                     |
| 5   | Rewrite Host-Trust in place: allow credential-less `rumik.json` + `previewInvitation` before CTA | Shows workspace name, inviter, and exact mono host (punycode) before sign-in; logo must be same-origin. Owner override (reopen signal not met).                                 | Signed server manifests exist out of band.                    | `docs/features/desktop-tauri.md` (Layer 3)                               |
| 6   | Web parity Option 1: `app.rumik.dev` targets Rumik Cloud only                                    | Preserves same-origin `HttpOnly` cookies and SSR; self-hosted web lives on the customer's `webUrl`. _Rejected:_ browser connecting to arbitrary deployments via `localStorage`. | Isolated web multi-origin token storage is proven safe.       | `docs/features/auth.md`, `docs/features/workspace-and-teams.md`          |
| 7   | Extend `previewInvitation` with live `teamNames`                                                 | Invite screen shows inviter and team; 256-bit token already gates workspace and inviter names. _Rejected:_ omitting team names from invites.                                    | Private team names must be hidden before acceptance.          | `docs/features/workspace-and-teams.md`                                   |
| 8   | Keep pre-session shared UI English-only; pass `copy` prop on rail switcher                       | Matches recorded desktop pre-session English decision and web auth pages; rail switcher sits inside localized signed-in shell. _Rejected:_ translating half a screen.           | Pre-session auth surfaces are localized together.             | `docs/features/desktop-tauri.md`, `docs/features/web-ui-and-tokens.md`   |
| 9   | Defer `WS-Host` self-host wizard; footer links to `https://rumik.dev/docs/deployment`            | Blocked on Cloud-First Strategy Decision 9 (Convex public PKCE, HTTP bundle push, 100-team OAuth limit). _Rejected:_ shipping a CLI-dependent wizard now.                       | `platforms@convex.dev` confirms all three prerequisites.      | `docs/features/desktop-tauri.md`                                         |

## Layers

| #   | Goal                                                                                                                                                               | Criteria                                              | Risk      | Depends on |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------- | --------- | ---------- |
| 1   | Server: `GET /.well-known/rumik.json` route + env sync, `previewInvitation` `teamNames`, tests (`docs/features/auth.md`)                                           | AC1, AC2, AC15                                        | 🟢 Low    | —          |
| 2   | Shared: join-link v2 parser, identity fetch/validation/cache in `@rumik/application`, pre-session UI in `@rumik/web-ui` (`docs/features/web-ui-and-tokens.md`)     | AC3, AC4, AC5, AC8, AC10, AC15, AC16                  | 🟡 Medium | 1          |
| 3   | Desktop: workspace sign-in, Join, Invite, Chooser, `GateProblem` copy, remove server bar/modal, rewrite Host-Trust in `docs/features/desktop-tauri.md`             | AC5, AC6, AC7, AC8, AC9, AC10, AC11, AC12, AC15, AC16 | 🔴 High   | 2          |
| 4   | Web: shared screens on `app.rumik.dev`, static `apps/web/src/pages/join.astro`, emit v2 join links (`docs/features/production-deploy.md`, `docs/features/auth.md`) | AC5, AC6, AC7, AC8, AC9, AC13, AC15, AC16             | 🟡 Medium | 2          |
| 5   | In-app rail switcher on desktop and web (`Rail` workspace mark + popover grouped by deployment), absorb decisions, delete spec                                     | AC8, AC11, AC14, AC15                                 | 🟡 Medium | 3, 4       |

## Open questions

- Confirm default `RUMIK_INSTANCE_NAME` for Rumik Cloud: `"Rumik Cloud"` (default applied here so pre-sign-in rows read clearly alongside self-hosted deployments).
- Confirm whether `apps/web` stays in this repo through Layer 4; default is yes (`apps/web/src/pages/join.astro`), porting if `apps/web` moves out first.

## Out of scope

- Self-host setup wizard (`WS-Host` artboard): deferred behind Cloud-First Strategy Decision 9 until Convex confirms public PKCE, HTTP bundle push without CLI, and the 100-team OAuth limit.
- Short manual invite codes (`7Q2K-M4` placeholder): guessable against a public endpoint.
- Hosted `app.rumik.dev` browser connecting directly to third-party self-hosted Convex deployments.
- Cross-device sync of the local workspace list or a central email-to-workspace directory.
- Translating pre-session sign-in, join, invite, and chooser screens.

## Failures this must protect against

- **Host spoofing / phishing via `rumik.json`:** an attacker runs a deployment whose `name` is `"Rumik Cloud"` or an employer's name and whose `logoUrl` copies their mark. Protection: the exact host is always rendered in monospace (punycode preserved), self-hosted invites show the shield notice `"Self-hosted by {name}"` + host, `logoUrl` must be same-origin with the deployment, and no credential, OAuth flow, profile save, or `acceptInvitation` runs until the user presses the CTA.
- **A self-hosted deployment posing as Rumik Cloud:** `rumik.json` is unauthenticated, so any deployment can answer `mode: "cloud"`. Protection: the client shows the `Cloud` tag and hides the host only when the deployment origin equals the Cloud origin compiled into that build (`resolveDisplayMode`); `mode` from the JSON alone never hides a host (AC16).
- **Open redirect through `rumik.dev/join`:** a link with an attacker's deployment whose `webUrl` points at a phishing page would bounce a visitor there from a trusted `rumik.dev` address. Protection: automatic navigation happens only for the Cloud origin; every other target shows both hosts and needs a click (AC13).
- **Cross-origin `logoUrl` tracking or SSRF:** a malicious `rumik.json` returns `logoUrl: "https://tracker.example/pixel.png"` or an internal IP. Protection: both server derivation and client validation reject any `logoUrl` whose origin differs from the deployment's `convexSiteUrl` origin (and reject non-`https:` except loopback dev); UI never renders `<img src>` from unvalidated URLs.
- **Invite token leakage to Rumik's servers:** sending the token in a query string or path to `rumik.dev/join` logs it in CDN/Worker access logs. Protection: v2 invite links place `<host-or-deployment>/<token>` strictly in `#` (never transmitted in HTTP requests), `apps/web/src/pages/join.astro` sends `Referrer-Policy: no-referrer` and makes zero requests carrying the token to Rumik, and only sends the token to the target deployment's `previewInvitation` or `rumik://join`.
- **Hostile or non-Rumik host hang / payload abuse:** entering an arbitrary URL on Join could stall, stream gigabytes, return an HTML 200 page, or redirect cross-origin. Protection: `fetchDeploymentIdentity` enforces a 5 s timeout, a 16 KiB body cap, `credentials: "omit"`, `redirect: "error"`, and strict JSON schema validation; every non-Rumik response renders `"No Rumik workspace answers there."` and keeps the user's input.
- **Session or replica cross-contamination:** switching deployments or workspaces on desktop must never leak Better Auth cookies or SQLite rows. Protection: existing per-profile OS keychain slots (`rumik.auth.<profileId>`), per-profile runtime teardown, and SQLite paths keyed by `sha256(deploymentUrl \n userId \n workspaceId)` remain unchanged.
- **Self-hosted deployment without a web app (`webUrl: null`):** a desktop-only Convex deployment sets `SITE_URL = CONVEX_SITE_URL`. Protection: `rumik.json` omits `webUrl` when `SITE_URL` equals `CONVEX_SITE_URL`, `/join` hands off to `rumik://join` + "Download Rumik", and the desktop Invite screen completes account creation via `authClient.signUp.email` or Google OAuth inline.
- **Invite-only deployment blocking invited sign-up:** hiding `"Create an account"` on Sign-in when `signup === "invite-only"` must not block invited users. Protection: invited users land on the Invite screen (`WS-Invite`), which shows `"Create account and join"`, and `/auth/signup` remains directly reachable with `InviteOnlyNotice`; Better Auth's `user.create.before` gate still allows live invitations.
- **Legacy join link regression:** existing `https://rumik.dev/join?server=<origin>&token=<token>` and `rumik://join?server=<origin>&token=<token>` links must keep working. Protection: `parseJoinLink` and `apps/web/src/pages/join.astro` support both v2 fragment and v1 query formats, with unit tests for both.
- **Route and guard audit regressions:** adding `/.well-known/rumik.json` or updating `previewInvitation` could trip `agentRoutes.test.ts`, `guardCoverage.test.ts`, `functionClasses.test.ts`, or `modulePaths.test.ts`. Protection: camelCase Convex filenames only, explicit `PUBLIC_META_ROUTES` registration, zero `ctx.auth` in transport files, updated `PUBLIC_ALLOWLIST` reason.

## Acceptance criteria

- [ ] **AC1** `GET /.well-known/rumik.json` returns `name`, `logoUrl`, `mode`, `authMethods`, `signup`, and optional `webUrl` from env vars with CORS `*`, zero PII, and no `ctx.auth`.
- [ ] **AC2** `invitations:previewInvitation` also returns live `teamNames` for the invited teams, keeping `PUBLIC_ALLOWLIST`, `guardCoverage`, and `agentRoutes` tests green.
- [ ] **AC3** `parseJoinLink` accepts `https://rumik.dev/join#<host-or-deployment>/<token>`, `rumik://join#<host-or-deployment>/<token>`, and legacy `?server=&token=` links; rejects non-43-char tokens and non-HTTPS hosts.
- [ ] **AC4** Shared identity fetcher validates `rumik.json` (timeout, size cap, schema), caches per deployment on device, and classifies non-Rumik hosts as `"not-a-rumik-workspace"`.
- [ ] **AC5** A `logoUrl` on another origin than the deployment is rejected by validator and UI; zero cross-origin image requests are issued.
- [ ] **AC6** A Cloud-only new user completes sign-up and sign-in on desktop and web without seeing "server", "BYOC", "Convex", or any `.convex.site` host.
- [ ] **AC7** Opening an invite link reaches the target workspace's Invite screen without typing or pasting a URL, showing inviter, team, and mono host.
- [ ] **AC8** Every workspace surface shows workspace name first; the host appears only as secondary monospace text (punycode preserved).
- [ ] **AC9** No credential, OAuth start, profile save, or `acceptInvitation` runs before the person clicks the CTA on a screen showing the exact host.
- [ ] **AC10** Non-Rumik host renders "No Rumik workspace answers there. Check the link with whoever invited you. The invite may also have expired." keeping typed input.
- [ ] **AC11** With two stored workspaces and no valid session, desktop launch opens the Chooser; each deployment keeps an isolated keychain session and replica.
- [ ] **AC12** Desktop removes the sign-in server bar, "Servers and accounts" modal, "Use the account you created on the web.", and "Change server" in `GateProblem`.
- [ ] **AC13** Static `https://rumik.dev/join` reads only `location.hash`, navigates on its own only to Rumik Cloud, shows the host and waits for a click before opening any self-hosted `webUrl` or `rumik://join`, offers "Download Rumik", and never sends the token to Rumik.
- [ ] **AC14** In-app rail switcher on desktop and web lists cached workspaces grouped by deployment, switches valid sessions instantly, and routes expired ones to sign-in.
- [ ] **AC16** A deployment that is not the build's own Cloud origin never shows the `Cloud` tag or "Hosted by Rumik": it shows `Self-hosted` and its exact host, even when its `rumik.json` reports `mode: "cloud"` and the name "Rumik Cloud" (unit test on `resolveDisplayMode` plus one rendered-card test).
- [ ] **AC15** `bun run verify` passes on every layer; Layer 3 rewrites the Host-Trust decision in place, and the last layer absorbs decisions and deletes this spec.

---

## 1. Codebase Verification & Reconciliation Against the Brief

Every assumption in the feature brief was verified against `origin/main` (commit `99d33125`). Where the codebase differed from the brief, the codebase governs:

1. **Rail + panel navigation shell is already shipped on `main`:** `CLAUDE.md` (line 18) still says the rail + panel shell is on stack branches and not shipped, but `packages/web-ui/src/components/rumik/nav-shell.tsx`, `rail.tsx`, `area-panel.tsx`, `apps/fullstack-fn-and-convex/src/components/nav/workspace-shell.tsx`, and `apps/desktop-tauri/src/features/nav/` are already merged on `main` (PRs #228, #236–#241, #247). Open PR #243 (`feat/nav-home-desktop-polish`) is follow-up polish only. Therefore Layer 5 has **no external dependency** on an unshipped shell branch; it depends only on Layers 3 and 4. Today `Rail` (`packages/web-ui/src/components/rumik/rail.tsx`) has no workspace mark slot at its top (the current workspace switcher sits inside the panel header via `RumikSidebarSwitcher`), so Layer 5 adds a top `workspace` slot to `Rail`.
2. **Domain split (`rumik.dev` vs `app.rumik.dev`):** `apps/web/wrangler.jsonc` owns `rumik.dev` and `www.rumik.dev` (Astro static assets), while `apps/fullstack-fn-and-convex/wrangler.jsonc` owns `app.rumik.dev` (TanStack React Start Worker proxying `/api/auth/*` to Rumik Cloud's Convex deployment; `SITE_URL=https://app.rumik.dev`). Therefore:
   - Static `/join` lives in **`apps/web/src/pages/join.astro`** (served at `https://rumik.dev/join`).
   - Authenticated web app screens (Sign-in, Sign-up, Invite, Chooser, Rail Switcher) live in **`apps/fullstack-fn-and-convex`** (served at `https://app.rumik.dev`).
   - Self-host documentation link ("Host Rumik on your own Convex") points to **`https://rumik.dev/docs/deployment`** (`apps/web/src/content/docs/docs/deployment.mdx`, backed by `docs/fork-and-self-host.md`).
3. **No deployment `schemaVersion` exists:** `system:getMeta` / `protocolVersion` in `docs/specs/2026-12-16-cloud-first-three-track-strategy.md` is Phase 2 and not built. `schemaVersion: 1` in `packages/convex-api/convex/schema.ts:555` is strictly the ProseMirror body document format on body tables, and `PROTOCOL_VERSION = 1` in `packages/infra-sync/src/web-sqlite/protocol.ts` is the local browser SQLite worker IPC protocol. Per Owner Decision 2, **`schemaVersion` is omitted** from `/.well-known/rumik.json`.
4. **`previewInvitation` currently omits team names:** `packages/convex-api/convex/model/invitations.ts:223-229` returns `{ workspaceName, role, invitedByName, emailHint, expired }` without team names, even though `invitation.teamIds` is stored on the row. Layer 1 extends `previewInvitation` to return `teamNames: string[]` (names of live, non-archived invited teams) so the Invite screen can render `"Cristian invited you as a member of the Dev team."` (or omit the team clause when `teamNames` is empty).
5. **Deploy-order safety for emitting v2 join links:** Today `apps/desktop-tauri/src/features/directory/desktop-members-settings.tsx:91`, `apps/fullstack-fn-and-convex/src/components/directory/members-settings-page.tsx:103`, `apps/fullstack-fn-and-convex/src/components/onboarding/onboarding-flow.tsx:409`, and `packages/convex-api/convex/emailActions.ts:59` (`buildInviteUrl`) emit `<origin>/invite/<token>`. Switching emitted links to `https://rumik.dev/join#<deployment-or-origin>/<token>` before `apps/web/src/pages/join.astro` is live would break invite links with 404s. Therefore Layer 2 adds v2 parsing and building in `@rumik/application/byoc`, while **Layer 4** (which ships `apps/web/src/pages/join.astro`) switches the emitted copyable and emailed invite links to v2 format (keeping `/invite/$token` alive on `app.rumik.dev` as the web landing route).
6. **Rust `deep_link.rs` already accepts fragments:** `apps/desktop-tauri/src-tauri/src/deep_link.rs:73-81` checks only `url.scheme() == "rumik"`, byte cap (4096), and control characters. No Rust command signature changes are required; only the TypeScript parser in `apps/desktop-tauri/src/lib/deep-link.ts:96` currently rejects `url.hash !== ""` and will delegate join-link parsing to `@rumik/application/byoc`.
7. **Reconciling `signup: "invite-only"` hiding with existing `/auth/signup`:** Decision 2 hides `"New here? Create an account"` on the Sign-in screen when `signup === "invite-only"`. Existing `docs/features/auth.md` keeps `/auth/signup` usable with `InviteOnlyNotice` for invited/allowlisted users. Both hold cleanly together: Sign-in hides the self-serve `"Create an account"` footer link when `signup === "invite-only"`, while invited users arrive through the Invite screen (`WS-Invite`) which offers `"Create account and join"`, and `/auth/signup` remains directly accessible for allowlisted waitlist users.
8. **Design reference (`WS-SignIn.dc.html`) adjustments for approved decisions:**
   - Domain `rumik.app` -> **`rumik.dev`** (Owner Decision 7).
   - Short code `7Q2K-M4` and `"Invite link or code"` -> 43-char base64url token only, label **`"Invite link or workspace address"`** (Owner Decision 3).
   - `"happy-otter-123.convex.site · 6 members"` on Join Found card -> host only (`happy-otter-123.convex.site`), no member count (Owner Decision 2: no sensitive counts).
   - `WS-Host` wizard -> deferred out of this stack (Owner Decision 6 / Cloud-First Strategy Decision 9).

---

## 2. Research: Pre-Login Instance Discovery & Identity in Multi-Instance Products

1. **RFC 8615 — Well-Known Uniform Resource Identifiers (`/.well-known/`):** Standardizes site-wide discovery metadata under `/.well-known/` so clients probe a predictable, collision-free path over HTTPS before authenticating, avoiding scraping HTML or guessing API prefixes. Source: [IETF Datatracker — RFC 8615](https://datatracker.ietf.org/doc/html/rfc8615).
2. **Matrix Client-Server Discovery (`GET /.well-known/matrix/client`):** Matrix clients (Element, FluffyChat) fetch an unauthenticated JSON document over HTTPS with `Access-Control-Allow-Origin: *` and `Content-Type: application/json` to resolve homeserver base URLs and identity metadata before login. Crucially, clients require strict HTTPS, treat missing/invalid JSON cleanly, and fall back to explicit host verification rather than silent redirects. Source: [Matrix Client-Server API Specification — Client-Server Discovery](https://spec.matrix.org/latest/client-server-api/#client-server-discovery).
3. **Mastodon Instance Metadata (`GET /api/v2/instance`):** Decentralized Mastodon clients query a public unauthenticated JSON endpoint returning instance `title`, `domain`, `thumbnail`/`icon`, and `registrations` (whether open sign-up is enabled or invite/approval-only) so the login UI adapts before any credential is submitted. Unlike Mastodon, Rumik intentionally omits `usage` user counts and server version fingerprints from public metadata. Source: [Mastodon API Docs — `GET /api/v2/instance`](https://docs.joinmastodon.org/methods/instance/).
4. **Zulip Pre-Login Server Settings (`GET /api/v1/server_settings`):** Self-hosted and cloud Zulip desktop/mobile clients issue one unauthenticated GET to discover `realm_name`, `realm_icon`, and enabled `authentication_methods` / `external_authentication_methods` (password, Google, SAML, etc.). Clients render only the enabled auth buttons and show the organization's name and icon above the login card. Note Zulip's multi-tenant lesson: a root multi-tenant domain cannot return single-tenant realm branding before sign-in, matching Rumik's Decision 1 (deployment identity pre-sign-in, workspace list post-sign-in). Source: [Zulip REST API — Get Server Settings](https://zulip.com/api/get-server-settings).
5. **Mattermost Client Config (`GET /api/v4/config/client`) & Desktop Workspace Switcher:** Mattermost's desktop app combines a top-left multi-server switcher (supporting isolated sessions per server and "Add a server") with an unauthenticated `GET /api/v4/config/client` bootstrap call that returns branding and enabled auth methods before sign-in. Its historical pain point — forcing every user to manually type raw URLs and display names — is what Rumik's fragment invite link + `rumik.json` auto-discovery eliminates. Sources: [Mattermost API — Client Config](https://api.mattermost.com/#tag/system/operation/GetClientConfigOld); [Mattermost Desktop App Guide](https://docs.mattermost.com/install/desktop-app-install.html).
6. **Bitwarden Pre-Login Environment Selector:** Bitwarden defaults all clients cleanly to Cloud so cloud-only users never see self-hosted plumbing, tucking self-hosted server URL entry behind a quiet pre-login selector that validates strict `https://` base URLs and derives sub-endpoints automatically. Rumik mirrors this: first launch targets Rumik Cloud with zero server chrome, while quiet links below the card open self-hosted/invite Join. Source: [Bitwarden Help — Connect Clients to Self-Hosted Server](https://bitwarden.com/help/connect-to-a-self-hosted-server/).
7. **Slack & Linear Workspace Switchers:** Slack exposes a workspace switcher anchored at the top-left rail/header with workspace name primary and workspace URL muted underneath, and distinguishes invite/URL sign-in from centralized email lookup (`slack.com/signin`). Because Rumik enforces a zero-central-directory invariant (no Niway email-to-deployment map), Rumik uses Slack/Linear's top-left rail switcher ergonomics paired with privacy-preserving fragment invite links instead of central email discovery. Sources: [Slack Help — Sign in to Slack](https://slack.com/help/articles/212681477-Sign-in-to-Slack); [Linear Docs — Workspaces](https://linear.app/docs/workspaces).

---

## 3. Vocabulary Mapping & Removed UI

Every user-facing string across desktop (`apps/desktop-tauri`), web (`apps/fullstack-fn-and-convex`), static join (`apps/web`), and shared UI (`packages/web-ui`) uses this vocabulary:

| Concept                                                       | Old UI copy / element                                            | New UI copy / element                                                                    |
| ------------------------------------------------------------- | ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Deployment / server noun                                      | `Server`, `Servers`                                              | `Workspace`, `Workspaces`                                                                |
| Customer-hosted tag                                           | `BYOC`, `Invited`, `Trial`                                       | `Self-hosted` (for `mode === "self-hosted"`)                                             |
| Hosted cloud tag                                              | _(no label)_ / `Trial`                                           | `Cloud` (for `mode === "cloud"`)                                                         |
| Stored list heading                                           | `Servers and accounts`                                           | `Workspaces on this device` (rail switcher) / `Choose a workspace` (pre-session chooser) |
| Remove action                                                 | `Remove` / `Remove and sign out`                                 | `Sign out and remove` (inside row overflow menu `⋯`)                                     |
| Add entry CTA                                                 | `+ Add server / Join by invite`, `Add BYOC / Self-hosted server` | `Add a workspace`                                                                        |
| Unreachable title (`gate-problem.tsx`)                        | `Can't reach <shortHost>` / `Can't reach your server`            | `Can't reach {workspace name}` (with host as secondary monospace text)                   |
| Unreachable switch button (`gate-problem.tsx`)                | `Change server`                                                  | `Switch workspace`                                                                       |
| Acquire failure card (`server-session-provider.tsx`)          | `Could not open this server` / `Switch server`                   | `Can't reach {workspace name}` (host as secondary mono) / `Switch workspace`             |
| Removed sign-in description (`sign-in-screen.tsx`)            | `Use the account you created on the web.`                        | **Removed** (replaced by `Welcome back.` or `Use your {name} account.`)                  |
| Removed sign-in bar (`server-switcher.tsx`)                   | `ServerSwitcherButton` (`Server · <host> · Change`)              | **Removed**                                                                              |
| Removed modal (`server-switcher.tsx`, `add-server-panel.tsx`) | `ServerSwitcherDialog`, `AddServerPanel`                         | **Removed** (replaced by full-screen Chooser + Join views and rail Switcher popover)     |
| Removed menu item (`server-switcher.tsx`)                     | `ServerSwitcherMenuItem` (`Server: <label>`)                     | **Removed** (replaced by rail top workspace mark Switcher in Layer 5)                    |

---

## 4. Design Reference: Exact Copy, Tokens, Screens & Client Parity

All six screens come from one unified design system (`WS-SignIn`, `WS-Invite`, `WS-Join`, `WS-Choose`, `WS-Switcher`, plus deferred `WS-Host`). Sample values in the mockup (`happy-otter-123`, `7Q2K-M4`, `Niway`, `Rumik Core`, `cristian@niway.dev`, `6 members`, `schema v7`) are illustrative placeholders and MUST NOT be hardcoded.

### 4.1 Shared Visual Tokens (mapped to `@rumik/tokens/v5.stylex` + `radii.stylex`)

Use `@rumik/tokens/v5.stylex` (`v5`, `v5Accent`, `paperTheme`, `pitchTheme`) and `@rumik/tokens/radii.stylex` exclusively via StyleX (never unlayered CSS, never hardcoded hex colors outside tokens):

- **Page canvas:** `backgroundColor: v5.bg`, `color: v5.ink`, centered flex column (`alignItems: "center"`, `gap: "24px"`), top padding `72px` (`110px` on Chooser). Top Rumik emblem: `44px × 44px`, `borderRadius: "11px"`, `border: 1px solid v5.line2`, `backgroundColor: v5.surf` containing `<RumikMark size={24} />` (hidden on in-app Switcher).
- **Auth card (`.auth`):** `width: "100%"`, `maxWidth: "520px"`, `padding: "28px"`, `gap: "18px"`, `borderRadius: "14px"` (`radii.dialog`), `border: 1px solid v5.line`, `backgroundColor: v5.surf`, `boxShadow: v5.sheen`.
- **Card heading (`h2`):** `fontSize: "20px"`, `lineHeight: 1.25`, `fontWeight: 600`, `letterSpacing: "-0.015em"`. Note copy: `fontSize: "13px"`, `lineHeight: 1.55`, `color: v5.ink2`.
- **Workspace identity card (`.wsid`):** `display: "flex"`, `alignItems: "center"`, `gap: "12px"`, `padding: "12px"`, `borderRadius: "10px"` (`radii.card`), `border: 1px solid v5.line` (or `v5.live` when in Join "Found" state), `backgroundColor: v5.col`.
- **Workspace mark (`.wlogo`):** `36px × 36px` (`52px × 52px` on Invite header, `30px × 30px` in Switcher popover, `24px × 24px` inside `36px × 36px` rail trigger), `borderRadius: "9px"` (`13px` / `8px` / `7px`), `border: 1px solid v5.line2`, `backgroundColor: v5.surf`, `fontWeight: 600`. Renders same-origin `<img src={logoUrl} alt="" />` if validated same-origin and loaded cleanly; otherwise renders uppercase first grapheme/initial of `{name}`.
- **Mode pill (`.tagc`):** `height: "19px"`, `paddingInline: "7px"`, `borderRadius: "999px"`, `border: 1px solid v5.line2`, `fontSize: "10.5px"`, `fontWeight: 500`, `color: v5.ink2`. Text: `Cloud` or `Self-hosted`.
- **Host mono line:** `fontFamily: v5.fontMono`, `fontSize: "11px"`, `color: v5.ink3`. Shows exact normalized host (punycode preserved, e.g. `happy-otter-123.convex.site` or `xn--...`) for self-hosted deployments, or `"Hosted by Rumik"` when `mode === "cloud"` (never `.convex.site` for Cloud!).
- **Primary CTA (`.cta`):** `height: "38px"`, `borderRadius: "8px"`, `fontWeight: 600`, inverted high-contrast fill (`v5.ink` fill / `v5.bg` text — matching `--cta: #E6E6E3 / --cta-ink: #0A0A09` in obsidian and `#181816 / #F7F6F3` in paper).
- **Secondary outline button (`.obtn`):** `height: "38px"`, `borderRadius: "8px"`, `border: 1px solid v5.line2`, `backgroundColor: "transparent"` (hover `v5.hov`), `color: v5.ink`.
- **Separator (`.sepl`):** `fontFamily: v5.fontMono`, `fontSize: "11px"`, `color: v5.ink3`, text `"or with email"`, flanked by `1px` `v5.line` rules.
- **Inputs (`.inp`):** `height: "38px"`, `paddingInline: "12px"`, `borderRadius: "8px"`, `border: 1px solid v5.line2`, `backgroundColor: v5.bg`, `color: v5.ink`.

### 4.2 Screen-by-Screen Specification & Exact Copy

#### Screen 1: Sign-in (`WS-SignIn`)

- **State A — First launch / Cloud default (no selected non-cloud workspace, `hasWs === false`):**
  - No workspace identity card inside the card; no server bar anywhere.
  - Heading: **`Sign in to Rumik`**
  - Subtitle: **`Welcome back.`**
  - Auth methods rendered strictly from `identity.authMethods`:
    - If `"google"` included: outline button **`Continue with Google`**, followed by separator **`or with email`** (when `"password"` is also included).
    - If `"password"` included:
      - Field **`Email`**, placeholder `you@company.com`.
      - Field **`Password`** with right-aligned quiet link **`Forgot?`**, placeholder `Your password`.
      - Primary button: **`Sign in`**.
  - Account creation footer (shown **only** when `identity.signup === "open"`): **`New here? Create an account`** (hidden when `signup === "invite-only"`).
  - Two quiet lines beneath the card:
    1. **`Got an invite? Join a workspace`** (desktop: opens Join screen; web on `app.rumik.dev`: opens Join screen for Cloud invites or hands off to `rumik.dev/join` / self-hosted `webUrl`).
    2. **`Your team hosts its own Rumik? Sign in to a self-hosted workspace`** (desktop: opens Join screen; web on `app.rumik.dev`: opens Join screen which resolves `rumik.json` and redirects to `webUrl` or hands off to Desktop via `rumik://` — never stores third-party tokens on `app.rumik.dev`).
  - **Cloud-only invariant (AC6):** A Cloud-only new user completes sign-up and sign-in without ever seeing `"server"`, `"BYOC"`, `"Convex"`, or any `*.convex.site` host.
- **State B — Selected workspace (`hasWs === true`, e.g., self-hosted or switched from Chooser):**
  - Top of card displays the Workspace Identity Card: mark (same-origin logo or initial), **`{name}`**, mode pill (`Cloud` or `Self-hosted`), secondary mono line (`Hosted by Rumik` for `cloud`, exact punycode host e.g. `happy-otter-123.convex.site` for `self-hosted`), and right-aligned ghost button **`Switch`** (opens Chooser).
  - Heading: **`Sign in to {name}`**
  - Subtitle: **`Use your {name} account.`**
  - Same auth methods & `signup` visibility rules from `identity`.
  - Beneath card: single quiet line **`Got an invite? Join a workspace`** (second self-hosted line hidden since a workspace is already selected).
  - **Desktop-specific behavior:** Keeps the RFC 8252 Google sign-in pending state ("Finish signing in in your browser, then come back to Rumik.", copy sign-in link, pasted `rumik://auth/callback` fallback, `googleFailure` alert) and OS keychain warning banners from `apps/desktop-tauri/src/features/account/sign-in-screen.tsx`. When `"Create an account"` is clicked (`signup === "open"`): opens `${webUrl}/auth/signup` in system browser when `webUrl` is present, or switches to an inline desktop email+password sign-up view when `webUrl` is absent. `"Forgot?"` opens `${webUrl}/auth/forgot-password` when `webUrl` is present; when absent it shows an inline notice on the sign-in card: `"This workspace can't reset passwords by email. Ask its admin for help."`
  - **Web-specific behavior (`app.rumik.dev`):** Runs at `/auth/login` (and `/auth/signup` keeps `InviteOnlyNotice` + `VITE_WAITLIST_URL` when `inviteOnly` is true, preserving existing invite-only onboarding). Preserves `?redirect=` via `safeRedirect` and `?error=` via `oauthErrorNotice`. Removes the legacy footer text `"Auth runs inside your Convex deployment"` from `auth-shell.tsx` so Cloud users never see `"Convex"` on sign-in!

#### Screen 2: Invite (`WS-Invite`)

- **Trigger:**
  - Desktop: `rumik://join#...` (or legacy `rumik://join?server=&token=`) deep link, or pasting a join link into Join (`WS-Join`).
  - Web (`app.rumik.dev`): `/invite/$token` (Cloud invites, or redirected from `rumik.dev/join` when `webUrl` points to `app.rumik.dev`).
- **Pre-confirmation fetches (credential-less, permitted by rewritten Host-Trust Decision 5):**
  1. Resolve deployment origin from link.
  2. `GET https://<site>/.well-known/rumik.json` (`credentials: "omit"`).
  3. `previewInvitation({ token })` via `ConvexHttpClient` against derived `.convex.cloud` URL (or custom Convex URL if non-`*.convex.site`).
  - If `rumik.json` fails validation -> show the Join error state (`"No Rumik workspace answers there..."`).
  - If `previewInvitation` returns `null` -> show `"This invitation is no longer valid."` with a **`Back`** / **`Go to Rumik`** action.
  - If `previewInvitation.expired === true` -> show `"This invitation has expired. Ask a workspace admin for a new link."` with no sign-in CTA.
- **Layout & exact copy:**
  - Centered header: `52px` workspace mark (same-origin logo or initial), heading **`Join {workspaceName} on Rumik`**, subtitle:
    - With 1 team: **`{inviterName} invited you as a {role} of the {teamName} team.`** (uses `"an admin"` / `"a member"`, and `"A workspace admin"` if `inviterName` is empty).
    - With multiple teams: **`{inviterName} invited you as a {role} of {teamNames joined with ", "}.`**
    - With 0 teams: **`{inviterName} invited you as a {role}.`**
    - Email hint shown quietly: **`Invitation for {emailHint}`**.
  - **Host-Trust identity notice card** (always shown for `mode === "self-hosted"`, optional muted `"Hosted by Rumik"` for `mode === "cloud"`):
    - Shield icon, title **`Self-hosted by {instanceName}`**
    - Body: **`This workspace runs on {instanceName}'s own Convex account, not on Rumik Cloud.`**
    - Secondary mono line: exact punycode host (e.g. `happy-otter-123.convex.site`).
  - **When already signed in to that deployment (web or desktop):**
    - Shows `Signed in as {email}` + primary CTA **`Accept invitation`** + secondary **`Sign out and switch account`** (keeps wrong-account `FORBIDDEN` guidance from `routes/invite/$token.tsx`).
  - **When signed out on that deployment:**
    - If `"google"` in `authMethods`: outline button **`Continue with Google`**, followed by separator **`or with email`**.
    - Email + password account creation form:
      - `Name` (required by Better Auth `signUp.email`, min 2 chars; on Invite screen keep compact above Email or on submit step — exact inputs: `Name`, `Email` placeholder `you@company.com`, `Password` placeholder `At least 8 characters`).
      - Primary CTA: **`Create account and join`**.
      - Note: on Desktop, clicking **`Continue with Google`** or **`Create account and join`** IS the Host-Trust confirmation click — only THEN does the client save the deployment profile in `ServerRegistry`, stage `pendingInvite`, and initiate OAuth or `authClient.signUp.email`!
    - Footer link: **`Already have an account in {workspaceName}? Sign in`** (switches to `WS-SignIn` for that deployment with the `pendingInvite` retained once trusted).
  - Quiet mono provenance line beneath card (when opened from a link): **`Opened from rumik.dev/join#<host-or-deployment>`** (NEVER render the invite token in visible provenance text or logs — show only the host/deployment slug, or redact token, to prevent shoulder-surfing/screenshot leaks!).

#### Screen 3: Join a workspace (`WS-Join`)

- **Heading:** **`Join a workspace`**
- **Subtitle:** **`Paste the invite link your team sent you, or enter a workspace address.`**
- **Input:**
  - Label: **`Invite link or workspace address`**
  - Monospace input placeholder: **`rumik.dev/join#…  or  https://…`**
  - Adjacent outline button: **`Find`** (submits on Enter too; disabled while empty or probing).
- **Behavior of `Find`:**
  1. Parse input with `parseJoinInput(raw)` (in `@rumik/application/byoc`):
     - If it is a v2 or v1 join link (with token) -> resolve deployment origin, fetch `rumik.json` AND `previewInvitation({ token })`, and transition directly to the **Invite** screen (`WS-Invite`) (or show `"No Rumik workspace answers there..."` if `rumik.json` fails).
     - If it is a bare deployment name (`happy-otter-123`) or `https://` origin (`https://happy-otter-123.convex.site` or custom domain) -> fetch `GET https://<site>/.well-known/rumik.json` (`credentials: "omit"`).
     - If non-`*.convex.site` self-hosted origin where `.convex.cloud` cannot be derived, allow an expandable `"Convex deployment URL"` input if `rumik.json` does not supply `convexUrl` (see Section 5.1: optional `convexUrl` in `rumik.json` solves custom domains cleanly without a second field!).
  2. **Found state:** Renders the Workspace Identity Card with `borderColor: v5.live`: mark, **`{name}`**, mode pill (`Cloud` / `Self-hosted`), mono host (punycode, NO member count), right-aligned green status **`Found`**, followed by full-width primary CTA **`Continue to {name}`**.
     - On Desktop: pressing **`Continue to {name}`** saves/activates the deployment profile in `ServerRegistry` and opens `WS-SignIn` for `{name}`.
     - On Web (`app.rumik.dev`): if the found deployment matches Rumik Cloud's origin, continues to `/auth/login`; if it is self-hosted with `webUrl`, button navigates to `webUrl`; if self-hosted with no `webUrl`, shows **`Open in Rumik Desktop`** (`rumik://...`) + **`Download Rumik`**.
  3. **Not-found / non-Rumik state (`role="alert"`):**
     - Red status dot (`v5.danger`) + exact copy:
       **`No Rumik workspace answers there.`** `Check the link with whoever invited you. The invite may also have expired.`
     - Input value is preserved untouched so the person can fix a typo.
     - Appears for EVERY non-Rumik failure (DNS error, timeout, 404, non-JSON 200 HTML page, invalid schema, cross-origin redirect) — never raw `TypeError: Failed to fetch` or generic network text.
- **Card footer (top border `v5.line`):**
  - Left: quiet link **`Back`** (returns to previous screen: Sign-in or Chooser).
  - Right: **`Setting one up for your team? Host Rumik on your own Convex`** — external link opening `https://rumik.dev/docs/deployment` (`openExternalUrl` on desktop, `target="_blank" rel="noopener noreferrer"` on web).

#### Screen 4: Chooser (`WS-Choose`)

- **When shown:**
  - Desktop launch when `ServerRegistry` holds **> 1** stored deployment AND none of them currently has a valid hydrated session (`!sessionStore.hasSession()` across all stored deployments — or when the active deployment has no valid session and > 1 entry exists). Wait: let's make the launch rule crystal clear and deterministic:
    - 0 stored deployments (or 1 stored deployment = Rumik Cloud default) with no valid session -> straight to **Sign-in** (`WS-SignIn`).
    - 1 stored deployment with a valid session -> straight to that deployment's shell (existing boot/offline launch behavior).
    - > 1 stored deployments where the last active deployment has a valid session -> open the last active deployment (instant return to work).
    - > 1 stored deployments where **none** has a valid session (checked via lightweight keychain hydration / `hasSession()` across stored profiles at boot, no network calls) -> show **Chooser** (`WS-Choose`).
    - Always shown whenever the user clicks **`Switch`** on Sign-in (`WS-SignIn`) or **`Switch workspace`** on the unreachable screen (`GateProblem`).
  - Web (`app.rumik.dev`): shown at `/workspaces` (or when clicking `Switch` / signing in with multiple Cloud workspaces if needed) listing the user's Rumik Cloud workspaces (one deployment, one cookie); clicking a workspace navigates to `/w/$slug`.
- **Exact copy:**
  - Heading: **`Choose a workspace`**
  - Subtitle: **`Each workspace keeps its own sign-in on this device.`**
  - One row (`.wsrow`) per stored entry:
    - Workspace mark (same-origin logo or initial)
    - Primary line: **`{name}`** + mode pill (`Cloud` / `Self-hosted`). (If a deployment caches multiple workspaces after sign-in, show either the cached workspace rows grouped under the deployment label or the deployment row pre-sign-in; each row shows its workspace/deployment name first, never the raw host as title.)
    - Secondary line: `{lastEmail}` (or `"Not signed in yet"` if never signed in), with subtle mono host tooltip / secondary text for self-hosted entries when disambiguating.
    - Right status: **`Signed in`** (`color: v5.live`) when that deployment's keychain slot holds a session, or **`Sign in again`** (`color: v5.ink3`) otherwise.
    - Overflow trigger button (`⋯`, `aria-label="More for {name}"`, `aria-expanded`) opening a Base UI `DropdownMenu` with two items:
      1. **`Copy workspace address`** (copies `convexSiteUrl` or `webUrl`, never a token)
      2. **`Sign out and remove`** (`color: v5.danger`; clears only that deployment's keychain slot, wipes its local replica best-effort, removes it from `ServerRegistry`; shows inline confirmation if unsynced outbox items exist on the active workspace).
  - Full-width outline button below list: **`+ Add a workspace`** (opens Join `WS-Join`).
  - Quiet line beneath card: **`New to Rumik? Create a workspace on Rumik Cloud`** (switches to Rumik Cloud default sign-in/sign-up).

#### Screen 5: In-app Rail Switcher (`WS-Switcher`)

- **Trigger:** Workspace mark button (`36px × 36px` `.rb`, containing a `24px × 24px` workspace initial or same-origin logo) at the **very top of `Rail`** (`packages/web-ui/src/components/rumik/rail.tsx`), above a `20px × 1px` horizontal divider (`v5.line2`), above the area icons (`Home`, `Issues`, `Docs`, `Notes`, `Calendar`). `aria-label="{workspaceName}, switch workspace"`, `aria-expanded`.
- **Popover (`width: 340px`, positioned to the right of the rail at `left: 56px`, using `@rumik/web-ui` `Popover` / `DropdownMenu` with standard `overlayMotion`):**
  - Monospace uppercase caption (`.cap`): **`Workspaces on this device`** (web: **`Workspaces`** or **`Workspaces on this device`** for parity).
  - **Grouped workspace list (Decision 1):**
    - On Desktop: grouped by deployment (deployment heading with mode pill `Cloud` / `Self-hosted` and mono host when > 1 deployment exists, or flat when single deployment):
      - For any deployment that has been signed in at least once: lists its **cached workspaces** (`{ workspaceId, name, slug }[]` persisted in the registry whenever `listMyWorkspaces` answers), each showing workspace mark, workspace name, mode pill, account email, and either a checkmark (current workspace), no label (valid session — instant switch), or **`Sign in`** (no valid session — switches to that deployment's `WS-SignIn`).
      - For a deployment added before its first sign-in (0 cached workspaces yet): shows the deployment row (`rumik.json` `name`) with **`Sign in`**.
    - On Web (`app.rumik.dev`): lists all Rumik Cloud workspaces from `api.workspaces.listMyWorkspaces` (one deployment, one session cookie), current one checked; clicking another navigates to `/w/$slug`.
  - Divider (`1px`, `v5.line`).
  - Footer actions:
    1. **`+ Add a workspace`** (desktop: opens Join `WS-Join`; web: opens `/onboarding` to create a workspace or Join modal for invites).
    2. **`Workspace settings`** (desktop: opens `{ kind: "settings" }` tab; web: navigates to `/w/$slug/settings/general`).
    3. **`Sign out of {name}`** (`color: v5.ink2`; signs out only the active deployment on desktop, keeping other deployments' sessions untouched; preserves the unsynced-changes confirmation guard when `pending > 0`).
- **Interaction with existing panel header:** Keep the workspace name link at the top of `AreaPanel` pointing to the Workspace overview page (`/w/$slug/workspace` on web, `{ kind: "workspace" }` tab on desktop), removing the duplicated account/server dropdown from the panel header once the rail switcher takes over switching and sign-out (or keeping only the plain link to Workspace overview).

#### Screen 6: Unreachable State (`GateProblem` & `ServerSessionProvider` acquire failure)

- Title: **`Can't reach {workspace name}`** (falls back to `Can't reach this workspace` only if no name is cached).
- Secondary mono host line directly below the title (for self-hosted deployments; `"Hosted by Rumik"` for Cloud).
- Actions: **`Try again`**, **`Work offline`** (when a local replica exists), **`Switch workspace`** (opens Chooser `WS-Choose`), **`Sign out`**.

#### Screen 7 (Deferred — Out of Scope): Self-Host Setup Wizard (`WS-Host`)

- Out of this stack per Cloud-First Strategy Decision 9. Until Convex confirms public PKCE, HTTP bundle push without CLI, and the 100-team OAuth limit, `"Host Rumik on your own Convex"` on Join links directly to `https://rumik.dev/docs/deployment`.

---

## 5. Data Contracts & Protocols

### 5.1 Deployment Metadata Endpoint: `GET /.well-known/rumik.json`

**Module:** `packages/convex-api/convex/lib/wellKnownRoutes.ts` (strictly camelCase per `CLAUDE.md`).

**Response (`200 OK`):**

```json
{
  "name": "Rumik Cloud",
  "logoUrl": null,
  "mode": "cloud",
  "authMethods": ["password", "google"],
  "signup": "invite-only",
  "webUrl": "https://app.rumik.dev"
}
```

**TypeScript contract (shared in `@rumik/application/byoc` and mirrored in `convex/lib/wellKnownRoutes.ts`):**

```ts
export type DeploymentMode = "cloud" | "self-hosted";
export type AuthMethod = "password" | "google";
export type SignupPolicy = "open" | "invite-only";

export interface DeploymentIdentity {
  /** Human-readable name of this deployment (1..80 chars, no control chars). */
  readonly name: string;
  /** Same-origin logo URL relative to this deployment's site origin, or null. */
  readonly logoUrl: string | null;
  /** "cloud" only when RUMIK_INSTANCE_MODE === "cloud"; otherwise "self-hosted". */
  readonly mode: DeploymentMode;
  /** Enabled sign-in methods; always includes "password", includes "google" when OAuth env is set. */
  readonly authMethods: readonly AuthMethod[];
  /** "invite-only" when SIGNUP_INVITE_ONLY === "true"; otherwise "open". */
  readonly signup: SignupPolicy;
  /** Optional customer/cloud web app origin (https, or loopback http in dev). Omitted/undefined when desktop-only. */
  readonly webUrl?: string;
  /** Optional Convex deployment URL (*.convex.cloud or custom) when non-derivable from the site host. */
  readonly convexUrl?: string;
}
```

**Derivation from Convex deployment environment variables (pure function `buildDeploymentIdentity(env)`):**

- `mode`: `env.RUMIK_INSTANCE_MODE === "cloud" ? "cloud" : "self-hosted"` (fail-safe: self-hosted deployments need zero configuration to report `"self-hosted"`).
- `name`: trimmed `env.RUMIK_INSTANCE_NAME` (control chars stripped, max 80 chars); defaults to `"Rumik Cloud"` when `mode === "cloud"`, else `"Rumik"`.
- `logoUrl`: read `env.RUMIK_INSTANCE_LOGO_URL?.trim()`. If absent/blank -> `null`. If present:
  - Resolve against `env.CONVEX_SITE_URL` (allows either a relative path like `"/brand/logo.png"` or a full URL).
  - Accept **only** if `resolved.origin === siteOrigin` AND protocol is `https:` (or `http:` for loopback `localhost` / `127.0.0.1`). Anything cross-origin or invalid returns `null` (fail closed).
- `authMethods`: `isGoogleOAuthEnabled(env) ? ["password", "google"] : ["password"]` (reuses `packages/convex-api/convex/lib/authEnv.ts`).
- `signup`: `isSignupInviteOnly(env) ? "invite-only" : "open"` (reuses `packages/convex-api/convex/lib/signupGate.ts`).
- `webUrl`: optional. Read `env.RUMIK_WEB_URL?.trim() || env.SITE_URL?.trim()`. Parse with `new URL(...)`; include only when valid `https:` (or loopback `http:`) with no credentials AND `parsed.origin !== siteOrigin` (so a desktop-only deployment where `SITE_URL === CONVEX_SITE_URL` omits `webUrl` instead of redirecting browsers to `.convex.site`).
- `convexUrl`: optional. Read `env.CONVEX_CLOUD_URL?.trim()` (built-in Convex env var, or optional `RUMIK_CONVEX_URL`). Include only when valid `https:` (or loopback `http:`) AND the site host is NOT standard `*.convex.site` (so self-hosted Docker / custom-domain Convex instances can advertise their Convex API origin cleanly without manual entry!).
- **Strictly excluded:** No `schemaVersion` (none exists yet), no member counts, no emails, no workspace names/slugs, no allowlist state, no secrets, no database reads, no `ctx.auth`.

**HTTP headers on `GET /.well-known/rumik.json`:**

- `Content-Type: application/json; charset=utf-8`
- `Cache-Control: public, max-age=300`
- `Access-Control-Allow-Origin: *`
- `Access-Control-Allow-Methods: GET, OPTIONS` (plus `OPTIONS /.well-known/rumik.json` returning `204` if needed, though credential-less `GET` without custom headers is a CORS simple request)
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: no-referrer`

**Prod env sync (`scripts/env-sync-convex-prod.ts` & `docs/features/env-config.md`):**

- Add optional `RUMIK_INSTANCE_NAME` (trimmed, 1..80 chars, no control chars), `RUMIK_INSTANCE_MODE` (`"cloud" | "self-hosted"` strict enum), and `RUMIK_INSTANCE_LOGO_URL` (optional; validated relative path or same-origin URL). If omitted in CI, preserve existing deployment value (same pattern as `SIGNUP_INVITE_ONLY`).

### 5.2 Invitation Preview Extension (`previewInvitation`)

In `packages/convex-api/convex/model/invitations.ts`:

- Resolve each `teamId` in `invitation.teamIds` via `loadTeamById(ctx.db, teamId)`; collect `team.name` for rows where `team !== null && team.workspaceId === invitation.workspaceId && team.archivedAt === undefined`.
- Return `{ workspaceName, role, invitedByName, emailHint, expired, teamNames }`.
- Update `PUBLIC_ALLOWLIST["invitations:previewInvitation"]` in `packages/convex-api/convex/lib/publicAllowlist.ts` to document `teamNames`.

### 5.3 Join Link v2 Grammar & Backward Compatibility (`packages/application/src/byoc/joinLink.ts`)

**Canonical v2 formats:**

1. Web link: `https://rumik.dev/join#<target>/<token>`
2. Desktop deep link: `rumik://join#<target>/<token>`

Where:

- `<token>` matches `INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/` (existing 256-bit base64url token). Short codes (e.g. `7Q2K-M4`) are **rejected**.
- `<target>` is either:
  - A **bare Convex deployment slug** matching `/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])$/` (e.g. `happy-otter-123`) -> resolves to `convexSiteUrl = "https://<slug>.convex.site"` and `convexUrl = "https://<slug>.convex.cloud"`.
  - A **full origin** (raw `https://...` or percent-encoded `https%3A%2F%2F...`, or `http://localhost[:port]` / `http://127.0.0.1[:port]` for local dev), validated by `checkServerOrigin` (no userinfo, no path/query/fragment, strict https outside loopback, punycode preserved in `host`). Because a full origin contains `//`, split the fragment on the **last `/`** (`const slash = fragment.lastIndexOf("/")`): `rawTarget = fragment.slice(0, slash)`, `rawToken = fragment.slice(slash + 1)`. Reject empty target, extra trailing slashes, or invalid token.

**Legacy v1 formats (MUST continue parsing identically):**

- `https://rumik.dev/join?server=<encoded-origin>&token=<token>`
- `rumik://join?server=<encoded-origin>&token=<token>`

**Builder (`buildJoinLink`):**

- Emits v2 fragment format by default:
  - If `serverOrigin` is `https://<slug>.convex.site` (no port) -> `https://rumik.dev/join#<slug>/<token>` (or `rumik://join#<slug>/<token>` when `scheme: "rumik"`).
  - Otherwise (custom domain or loopback) -> `https://rumik.dev/join#${encodeURIComponent(server.origin)}/${token}` (or `rumik://join#...`).
- Note on `serverOrigin` with percent-encoding: `parseJoinLink` calls `decodeURIComponent(rawTarget)` when `rawTarget` contains `%`, then validates via `checkServerOrigin`, rejecting malformed `%` escapes cleanly.

**Combined Join input parser (`parseJoinInput(raw: string)` in `@rumik/application/byoc`):**
Used by the single input on `WS-Join`:

```ts
export type ParsedJoinInput =
  | { kind: "invite"; link: ParsedJoinLink }
  | { kind: "deployment"; server: ValidatedOrigin; derivedConvexUrl: string | null };
```

- Accepts:
  1. Any v2 or v1 `https://rumik.dev/join...` or `rumik://join...` invite link -> `{ kind: "invite", link }`.
  2. A bare Convex deployment name (`happy-otter-123`) -> `{ kind: "deployment", server: { origin: "https://happy-otter-123.convex.site", host: "happy-otter-123.convex.site" }, derivedConvexUrl: "https://happy-otter-123.convex.cloud" }`.
  3. A full `https://` origin (or bare hostname like `rumik.acme.com`, normalized with `https://` prefix if it contains a dot and no scheme, then strictly validated via `checkServerOrigin` -> punycode host in `url.host`) -> `{ kind: "deployment", server, derivedConvexUrl }`.
- Rejects non-https schemes, credentials, paths, whitespace/control chars, and invalid tokens with typed `ByocError`.

### 5.4 Deployment Identity Fetcher, Same-Origin Logo Guard & Per-Device Cache (`packages/application/src/byoc/deploymentIdentity.ts`)

**Pure validator (`validateDeploymentIdentity(raw: unknown, deploymentOrigin: string)`):**

- Checks `raw` is a plain object.
- `name`: non-empty string, trimmed, `1..80` chars, no ASCII control chars (`[\x00-\x1f\x7f]`).
- `mode`: strictly `"cloud"` or `"self-hosted"`.
- `authMethods`: non-empty array containing only `"password"` and/or `"google"` (deduplicated).
- `signup`: strictly `"open"` or `"invite-only"`.
- `logoUrl`: `null` or string; any other type fails validation. A string goes through `sanitizeLogoUrl(rawLogoUrl, deploymentOrigin): string | null`, which resolves it against `deploymentOrigin` and returns the absolute URL only when its origin equals `deploymentOrigin`, the protocol is `https:` (or `http:` on loopback) and it carries no credentials; otherwise it returns `null`. `validateDeploymentIdentity` stores that result, so a cross-origin or malformed `logoUrl` becomes `null` and never fails sign-in. `isSameOriginLogoUrl(url, origin)` is exported as the boolean form, and `WorkspaceMark` calls it again before setting `<img src>` (a cached profile may predate the rule). Tests cover both: the validator returns `logoUrl: null` for a cross-origin value, and the rendered mark has no `<img>`.
- **Displayed mode is decided by the client, never by the JSON alone:** export `resolveDisplayMode(identity, deploymentOrigin, trustedCloudOrigins): "cloud" | "self-hosted"`, which returns `"cloud"` only when `identity.mode === "cloud"` AND `deploymentOrigin` is one of `trustedCloudOrigins` (the site origin the client build ships with: the desktop default profile's `VITE_CONVEX_SITE_URL`, the web app's `ENV.VITE_CONVEX_SITE_URL`). Every other deployment renders the `Self-hosted` pill and its exact host in mono, even when its JSON says `"cloud"` and its name says `"Rumik Cloud"`. `"Hosted by Rumik"` and the hidden host are allowed only for `resolveDisplayMode(...) === "cloud"`. Every screen and the cached `ServerProfile.mode` use this function's result.
- `webUrl`: optional `undefined` or valid `checkServerOrigin` origin.
- `convexUrl`: optional `undefined` or valid `checkServerOrigin` origin.

**Fetcher (`fetchDeploymentIdentity(siteOrigin: string, options?: { fetchImpl?: FetchPort; timeoutMs?: number; maxBytes?: number })`):**

- Default `timeoutMs = 5_000`, `maxBytes = 16_384`.
- Calls `fetchImpl(`${normalizedOrigin}/.well-known/rumik.json`, { method: "GET", credentials: "omit", redirect: "error", headers: { accept: "application/json" }, signal })`.
- Checks `response.ok` (`status === 200`), checks `content-type` includes `application/json`, reads body with streaming byte cap (`<= maxBytes`), parses JSON, runs `validateDeploymentIdentity(parsed, normalizedOrigin)`.
- Returns a discriminated union:
  ```ts
  export type FetchIdentityResult =
    | { ok: true; identity: DeploymentIdentity; fetchedAt: number }
    | { ok: false; reason: "not-a-rumik-workspace" | "unreachable"; detail: string };
  ```
- Any HTTP 404/4xx/5xx, non-JSON content-type, oversized body, redirect, or schema mismatch returns `{ ok: false, reason: "not-a-rumik-workspace", ... }`. Network failure / abort / timeout returns `{ ok: false, reason: "unreachable", ... }`. On the Join (`WS-Join`) screen, **both** failure reasons render the exact `"No Rumik workspace answers there. Check the link with whoever invited you. The invite may also have expired."` alert!

**Per-device cache (`DeploymentIdentityCache` in `@rumik/application/byoc` + `ServerProfile` extension on desktop):**

- Extend `ServerProfile` (`apps/desktop-tauri/src/lib/server-profile.ts`) with non-secret cached metadata (stored in existing `localStorage` `rumik.servers.v1`, preserving backward compatibility with existing stored profiles):
  ```ts
  readonly mode?: "cloud" | "self-hosted"; // derived from rumik.json; falls back from legacy kind ("trial" -> "cloud", others -> "self-hosted")
  readonly logoUrl?: string | null;        // always re-checked with isSameOriginLogoUrl(logoUrl, convexSiteUrl) before render
  readonly authMethods?: readonly ("password" | "google")[];
  readonly signup?: "open" | "invite-only";
  readonly identityFetchedAt?: number;
  readonly cachedWorkspaces?: readonly { readonly workspaceId: string; readonly name: string; readonly slug: string }[];
  ```
- Legacy `kind: "byoc" | "invited" | "trial" | "self-hosted"` remains readable in `readProfile` so existing devices migrate transparently with zero data loss; UI renders `mode === "cloud" ? "Cloud" : "Self-hosted"` and never displays `"BYOC"`, `"Invited"`, or `"Trial"`.
- `ServerSessionProvider` refreshes `rumik.json` in the background (stale after 5 minutes) whenever a profile is opened online, updating `label` (name), `mode`, `logoUrl`, `authMethods`, `signup`, and `webUrl`.
- Whenever `api.workspaces.listMyWorkspaces` returns on a signed-in desktop deployment, `AccountGate` updates `profile.cachedWorkspaces` in `ServerRegistry` so the Chooser and in-app Rail Switcher can list workspaces grouped by deployment even before switching back!

### 5.5 Rewritten Host-Trust Decision (Lands In Place in `docs/features/desktop-tauri.md` in Layer 3)

Existing decision (`docs/features/desktop-tauri.md:240`) has _Reopen when:_ "servers can be verified out of band (a signed server manifest)." That signal is **not met** (`rumik.json` is unsigned and controlled by the host operator); the owner explicitly overrides it to enable workspace identity preview while keeping credentials protected. Layer 3 replaces line 240 of `docs/features/desktop-tauri.md` in place with:

> - **Joining a workspace allows credential-less identity discovery before confirmation, never credentials:** a `rumik://join` link or pasted address is attacker-controllable, so before confirmation the client may only make credential-less reads (`GET /.well-known/rumik.json` with `credentials: "omit"`, `redirect: "error"`, 5 s timeout, 16 KiB cap, and the public `invitations:previewInvitation` query) to render the workspace name, inviter, team, and exact host in monospace (punycode preserved). Because the host controls `name` and `logoUrl`, `logoUrl` is rendered only when same-origin with the deployment, self-hosted invites show the `"Self-hosted by {name}"` notice with the host, and no credential, OAuth start, profile save, or `acceptInvitation` runs until the member clicks the screen's call to action. _Rejected:_ blocking all pre-confirmation reads (hides the workspace name and inviter behind a raw host); trusting cross-origin logos (tracking pixel / phishing risk); auto-connecting without a click. _Reopen when:_ deployments publish cryptographically signed manifests verified out of band.

---

## 6. Standalone Layer Implementation Guides

Each row of `## Layers` is built in its own PR and fresh thread. Every layer runs `bun run verify` (and `bun run build --filter='@rumik/*'` before type-checking after any `@rumik/web-ui` or `@rumik/application` edit).

Section 7 holds the structural contract of each layer. Where it names a different home for a function than this section does, section 7 wins.

### Layer 1 — Server: `/.well-known/rumik.json`, `previewInvitation` `teamNames`, and Prod Env Sync

- **Criteria:** `AC1`, `AC2`, `AC15`.
- **Depends on:** None.
- **Files to create / edit:**
  - **Create** `packages/convex-api/convex/lib/wellKnownRoutes.ts` (camelCase):
    - Export `PUBLIC_META_ROUTES` (`[{ method: "GET", path: "/.well-known/rumik.json" }, { method: "OPTIONS", path: "/.well-known/rumik.json" }]` or GET only — include OPTIONS returning `204` with `Access-Control-Allow-Origin: *`, `Access-Control-Allow-Methods: GET, OPTIONS` so any browser preflight succeeds cleanly), `buildDeploymentIdentity(env)`, and `publicMetaRoute(http, def)`.
    - Zero references to `ctx.auth`, `getUserIdentity`, or `requireVerifiedIdentity`.
    - Reuse `isGoogleOAuthEnabled` (`lib/authEnv.ts`) and `isSignupInviteOnly` (`lib/signupGate.ts`).
  - **Edit** `packages/convex-api/convex/http.ts`: register `PUBLIC_META_ROUTES` via `publicMetaRoute`.
  - **Edit** `packages/convex-api/convex/model/invitations.ts`: in `previewInvitation`, load live non-archived teams for `invitation.teamIds` and include `teamNames: string[]` in the return object.
  - **Edit** `packages/convex-api/convex/lib/publicAllowlist.ts`: update `invitations:previewInvitation` reason to mention `teamNames`.
  - **Edit** `packages/convex-api/tests/agentRoutes.test.ts`: add `"lib/wellKnownRoutes.ts"` to `TRANSPORT_FILES`, pass `PUBLIC_META_ROUTES` to `unregisteredRoutes`, and add explicit route assertions.
  - **Create** `packages/convex-api/tests/wellKnownRoutes.test.ts`: test `buildDeploymentIdentity` (default self-hosted, cloud mode, Google on/off, invite-only on/off, same-origin vs cross-origin `logoUrl` rejected, `webUrl` omitted when equal to `CONVEX_SITE_URL`, no `schemaVersion` or PII) and HTTP `t.fetch("/.well-known/rumik.json")` headers (`200`, `application/json`, `access-control-allow-origin: *`, `cache-control`).
  - **Edit** `packages/convex-api/tests/invitations.test.ts`: assert `previewInvitation` returns live `teamNames` and excludes archived teams.
  - **Edit** `scripts/env-sync-convex-prod.ts` (+ its unit tests) and `docs/features/env-config.md`: support optional `RUMIK_INSTANCE_NAME`, `RUMIK_INSTANCE_MODE`, and `RUMIK_INSTANCE_LOGO_URL` (fail-closed validation; omitted preserves deployment setting).
- **Lands in:** `docs/features/auth.md` (updated when layer ships or absorbed in Layer 5).

### Layer 2 — Shared: Join-Link v2 Parser, Identity Fetch/Cache, and Shared Pre-Session UI

- **Criteria:** `AC3`, `AC4`, `AC5`, `AC8`, `AC10`, `AC15`, `AC16`.
- **Depends on:** Layer 1.
- **Files to create / edit:**
  - **Edit** `packages/application/src/byoc/joinLink.ts` & `packages/application/src/byoc/index.ts`:
    - Upgrade `parseJoinLink` to accept v2 fragment links (`https://rumik.dev/join#<slug-or-origin>/<token>` and `rumik://join#<slug-or-origin>/<token>`) AND legacy v1 query links (`?server=&token=`), returning `{ scheme, server, token, derivedConvexUrl, format: "v2" | "v1" }`.
    - Upgrade `buildJoinLink` to emit v2 fragment format (`https://rumik.dev/join#<slug>/<token>` for `*.convex.site`, percent-encoded origin otherwise).
    - Add `parseJoinInput(raw)` supporting invite links, bare deployment slugs, and full origins (preserving punycode via WHATWG `URL.host`).
    - Export `deriveConvexCloudUrl(siteOrigin)` from `@rumik/application/byoc` so desktop and web share one helper.
  - **Create** `packages/application/src/byoc/deploymentIdentity.ts` (exported via `packages/application/src/byoc/index.ts`):
    - Export `DeploymentIdentity`, `isSameOriginLogoUrl`, `sanitizeLogoUrl`, `validateDeploymentIdentity`, `fetchDeploymentIdentity` (5 s timeout, 16 KiB cap, `credentials: "omit"`, `redirect: "error"`), and a pure `createIdentityCache(storage)` helper (keyed by normalized site origin).
  - **Add tests** in `packages/application/src/byoc/__tests__/`: joinLink v2 + v1 tests (reject short codes like `7Q2K-M4`, reject non-https, accept bare slug, accept custom domain, preserve punycode), identity fetcher/validator/cache tests (same-origin logo passes, cross-origin logo returns `null`, HTML 200 / 404 / oversized body / redirect / timeout all classify as non-Rumik or unreachable).
  - **Create** shared StyleX components in `packages/web-ui/src/components/rumik/workspace-auth/` (exported from `packages/web-ui/src/index.ts`; remember `bun run build --filter='@rumik/*'` and verify every app's `postcss.config` globs `packages/web-ui/src/components/**/*.tsx` cover nested folders!):
    - `workspace-mark.tsx`: renders same-origin validated `<img>` (with `onError` fallback) or uppercase initial; never sets `src` if `!isSameOriginLogoUrl(logoUrl, deploymentOrigin)`.
    - `workspace-identity-card.tsx`: `.wsid` card with mark, name, `Cloud` / `Self-hosted` pill, mono host (or `"Hosted by Rumik"`), optional right slot (`Switch` button or `Found` label), optional `found` border state.
    - `workspace-sign-in-card.tsx`: `WS-SignIn` layout (Cloud default & selected-workspace states, `authMethods`-driven Google button + `"or with email"` separator + email/password form + `"Forgot?"`, `signup`-driven `"New here? Create an account"`, quiet footer links, optional slots for notices / desktop Google pending handoff).
    - `workspace-invite-card.tsx`: `WS-Invite` layout (52px mark, `"Join {workspaceName} on Rumik"`, inviter/role/team subtitle, `"Self-hosted by {instanceName}"` shield card with mono host, Google + email account creation or accept-as-signed-in state, `"Already have an account in {workspaceName}? Sign in"`, provenance line with token redacted).
    - `workspace-join-card.tsx`: `WS-Join` layout (single input + `Find`, `Found` identity card + `"Continue to {name}"`, exact `"No Rumik workspace answers there. Check the link with whoever invited you. The invite may also have expired."` alert preserving typed value, `Back` + `"Host Rumik on your own Convex"` external docs link).
    - `workspace-chooser-card.tsx`: `WS-Choose` layout (`"Choose a workspace"`, `"Each workspace keeps its own sign-in on this device."`, rows with mark, name, mode pill, email, `"Signed in"` / `"Sign in again"`, overflow `⋯` menu with `"Copy workspace address"` & `"Sign out and remove"`, `"+ Add a workspace"`, `"New to Rumik? Create a workspace on Rumik Cloud"`).
    - `auth-screen-frame.tsx`: centered obsidian/paper canvas with top 44px Rumik emblem container (`<RumikMark size={24} />`).
  - **Add tests** in `packages/web-ui/src/components/rumik/workspace-auth/__tests__/`: verify all 4 screens' copy, cross-origin `logoUrl` renders zero `<img>` tags, `invite-only` hides `"Create an account"`, `authMethods: ["password"]` hides Google button, non-Rumik error keeps typed text.

### Layer 3 — Desktop: Workspace-First Pre-Session Flows & Host-Trust Rewrite

- **Criteria:** `AC5`, `AC6`, `AC7`, `AC8`, `AC9`, `AC10`, `AC11`, `AC12`, `AC15`, `AC16`.
- **Depends on:** Layer 2.
- **Files to edit / create / remove:**
  - **Edit** `apps/desktop-tauri/src/lib/server-profile.ts` & `server-registry.ts`:
    - Add optional `mode`, `logoUrl`, `authMethods`, `signup`, `identityFetchedAt`, `cachedWorkspaces` to `ServerProfile`.
    - Default seeded profile (`DEFAULT_SERVER_PROFILE_ID`) seeds `mode: "cloud"`, `label: "Rumik Cloud"` (updated once `rumik.json` responds). Backward-compatible read of existing `rumik.servers.v1` entries (`trial` -> `cloud`, others -> `self-hosted`).
  - **Edit** `apps/desktop-tauri/src/lib/deep-link.ts`:
    - Replace local `join` parsing with `parseJoinLink` from `@rumik/application/byoc` so `rumik://join#<slug-or-origin>/<token>` AND legacy `rumik://join?server=&token=` both parse into `{ kind: "join", serverOrigin, derivedConvexUrl, inviteToken }` (keep `auth-callback`, `auth-error`, and `notes` unchanged; remove fragment rejection on `join` links only).
  - **Edit** `apps/desktop-tauri/src/features/servers/server-session-provider.tsx` & `servers-context.tsx`:
    - Manage pre-session screen state (`"signin" | "choose" | "join" | "invite"`).
    - On startup: if `profiles.length > 1`, hydrate/check keychain `hasSession()` across profiles (no network calls); if none has a valid session, launch on **Chooser** (`WS-Choose`). If 0 or 1 profile (default Rumik Cloud), launch directly on **Sign-in** (`WS-SignIn`) with `hasWs = false` for uncustomized Cloud default.
    - On deep link `kind === "join"`: immediately enter **Invite** (`WS-Invite`) state, fetch `rumik.json` + `previewInvitation` (credential-less, no profile saved yet). Only when user clicks **`Continue with Google`**, **`Create account and join`**, or **`Sign in`** does the provider save/activate the profile in `ServerRegistry`, stage `pendingInvite`, and proceed with auth (enforcing AC9!).
    - Support background refresh of `rumik.json` for active profile (updating `authMethods`, `signup`, `name`, `logoUrl`, `mode`, `webUrl`), replacing `useGoogleEnabled` probing where `rumik.json` has answered (keeping `useGoogleEnabled` fallback only if a legacy server lacks `rumik.json`).
    - Update acquire-failure screen copy to `"Can't reach {workspace name}"`, mono host, and `"Switch workspace"`.
  - **Edit** `apps/desktop-tauri/src/features/account/sign-in-screen.tsx`:
    - Replace CSS-module card + `"Use the account you created on the web."` with shared `AuthScreenFrame` + `WorkspaceSignInCard` from `@rumik/web-ui`.
    - Support inline desktop email+password sign-up on `WS-Invite` (and on `WS-SignIn` when `signup === "open"` and `webUrl` is absent) via `authClient.signUp.email` + verification notice so self-hosted deployments with no web app work end-to-end.
  - **Edit** `apps/desktop-tauri/src/features/account/account-gate.tsx`:
    - Record `cachedWorkspaces` into `ServerRegistry` whenever `api.workspaces.listMyWorkspaces` resolves.
    - Pass workspace name + mono host (never raw `shortHost` as primary title) to `GateProblem` and `BootSplash` / `AppShellSkeleton`.
  - **Edit** `apps/desktop-tauri/src/features/account/gate-problem.tsx`:
    - Replace `"Can't reach <server>"` / `"Change server"` with `"Can't reach {workspaceName}"`, secondary mono host line, and `"Switch workspace"` button opening Chooser.
  - **Edit** `apps/desktop-tauri/src/app/app.tsx`: remove `<ServerSwitcherButton />` prop wiring; pass workspace display name and host.
  - **Remove / retire** `ServerSwitcherButton`, `ServerSwitcherDialog`, `AddServerPanel`, `HostTrustCard` (`apps/desktop-tauri/src/features/servers/server-switcher.tsx`, `add-server-panel.tsx`, `host-trust-card.tsx` — keep `ServerSwitcherMenuItem` only as a temporary alias until Layer 5 replaces it in `account-menu.tsx`, or rename its label immediately to `"Switch workspace"`).
  - **Edit** `docs/features/desktop-tauri.md`: rewrite the Host-Trust decision in place (Section 5.5 above) and update "Servers and browser sign-in" + "Accounts and sync" to match the new screens and vocabulary.
  - **Tests:** Update and expand `apps/desktop-tauri/src/features/servers/__tests__/serverSessionProvider.test.tsx`, `deepLink.test.ts`, `accountGate.test.tsx` to cover AC5–AC12.

### Layer 4 — Web: Parity Screens on `app.rumik.dev`, Static `/join` on `apps/web`, and v2 Invite Link Emission

- **Criteria:** `AC5`, `AC6`, `AC7`, `AC8`, `AC9`, `AC13`, `AC15`, `AC16`.
- **Depends on:** Layer 2.
- **Files to create / edit:**
  - **Create** `apps/web/src/pages/join.astro` (plus unit-tested pure client helper module in `apps/web/src/lib/join-handler.ts`, importing `parseJoinLink` and `fetchDeploymentIdentity` from `@rumik/application/byoc` — add `"@rumik/application": "workspace:*"` to `apps/web/package.json` and check `apps/web/vitest.config.ts`):
    - Static HTML page deployed to `https://rumik.dev/join` with `<meta name="referrer" content="no-referrer">`.
    - Client-side script reads `window.location.hash` (and legacy `window.location.search` fallback for v1 links, clearing the URL bar via `history.replaceState(null, "", "/join")`).
    - Makes **zero** HTTP requests to `rumik.dev` carrying the fragment or token.
    - Parses with `parseJoinLink`; fetches `GET https://<site>/.well-known/rumik.json` (`credentials: "omit"`) directly from the browser to the target deployment.
    - Routing (one rule; the page never navigates to a self-hosted address without a click):
      - Target is Rumik Cloud (`resolveDisplayMode(...) === "cloud"`, so the deployment origin is the build's own Cloud site origin): navigate straight to `${webUrl}/invite/${token}`, with a visible `"Continue to Rumik Cloud in browser"` link and `"Open in Rumik Desktop"`.
      - Any other target that publishes `webUrl`: render the identity card (`name`, `Self-hosted` pill, the deployment host AND the `webUrl` host in mono) with the button `"Continue to {name} in browser"` (`${webUrl}/invite/${token}`) and `"Open in Rumik Desktop"`. No automatic navigation: `rumik.dev/join` must not work as an open redirect to an address chosen by whoever wrote the link.
      - Target omits `webUrl` (desktop-only self-hosted): render the identity card (`name`, `Self-hosted`, mono host), the `"Open Rumik"` button and a `"Download Rumik"` fallback link (`https://github.com/niway-dev/rumik-workspace/releases` or `https://rumik.dev/#download`). The deep link fires on the button click, not on page load.
      - `rumik.json` fails or the link is invalid: render the exact `"No Rumik workspace answers there. Check the link with whoever invited you. The invite may also have expired."` state.
    - Every desktop deep link this page (and `/auth/join` below) emits uses the legacy form `rumik://join?server=<site-origin>&token=<token>`, built from the validated site origin. A custom-scheme URL goes to the OS and never to a Rumik server, so the token stays off Rumik's logs, and desktop builds that predate Layer 3 still accept it. This is why Layer 4 does not depend on Layer 3. The `rumik://join#<target>/<token>` form is accepted by the Layer 2 parser but is not emitted by anything in this spec.
  - **Edit** `apps/fullstack-fn-and-convex/src/routes/auth/login.tsx`, `signup.tsx`, `components/auth/auth-shell.tsx`, `components/sign-in-form.tsx`, `components/sign-up-form.tsx`:
    - Adopt shared `AuthScreenFrame` + `WorkspaceSignInCard` (and matching StyleX card styling for sign-up) so Cloud sign-in on `app.rumik.dev` matches Desktop (`"Sign in to Rumik"`, `"Welcome back."`, quiet `"Got an invite? Join a workspace"` and `"Your team hosts its own Rumik? Sign in to a self-hosted workspace"` links below the card; remove `"Auth runs inside your Convex deployment"`).
    - Add `/auth/join` route on `app.rumik.dev` rendering shared `WorkspaceJoinCard`:
      - Cloud invite link -> routes directly to `/invite/$token`.
      - Self-hosted deployment with `webUrl` -> shows the Found card with both hosts and the button `"Continue to {name} in browser"` (`${webUrl}/invite/${token}`, or `webUrl` when there is no token); it navigates on that click only.
      - Self-hosted deployment without `webUrl` -> shows Found card with `"Open in Rumik Desktop"` (legacy `rumik://join?server=&token=` form) and `"Download Rumik"` (enforcing Decision 6: `app.rumik.dev` never authenticates against arbitrary third-party deployments).
    - Keep `InviteOnlyNotice` and `VITE_WAITLIST_URL` on `/auth/signup` when `signup === "invite-only"`; hide `"New here? Create an account"` on `/auth/login` when `signup === "invite-only"` (fetching `rumik.json` from `ENV.VITE_CONVEX_SITE_URL` with `auth:getAuthProviders` fallback).
  - **Edit** `apps/fullstack-fn-and-convex/src/routes/invite/$token.tsx`:
    - Render shared `WorkspaceInviteCard` using `previewInvitation` (including `teamNames`) + deployment `rumik.json`, preserving signed-in email display, `Accept invitation`, `Sign out and switch account`, and wrong-account `FORBIDDEN` copy.
  - **Switch emitted invite links to v2 format** (safe now that `apps/web/src/pages/join.astro` ships in this same layer; deploy `apps/web` before/with product release):
    - `packages/convex-api/convex/lib/email.ts` (`buildInviteUrl`) & `packages/convex-api/convex/emailActions.ts` (pass `CONVEX_SITE_URL` so emailed links use `https://rumik.dev/join#<slug-or-origin>/<token>`).
    - `apps/fullstack-fn-and-convex/src/components/directory/members-settings-page.tsx`, `apps/fullstack-fn-and-convex/src/components/onboarding/onboarding-flow.tsx`, and `apps/desktop-tauri/src/features/directory/desktop-members-settings.tsx` use `buildJoinLink({ serverOrigin, token })`.
  - **Tests:** `apps/web` unit tests for `join-handler.ts` (verifying zero Rumik server requests carry token, `webUrl` redirect, `rumik://join` handoff, non-Rumik error); `apps/fullstack-fn-and-convex` tests for `/auth/login`, `/auth/join`, `/invite/$token`.

### Layer 5 — In-App Rail Switcher (Desktop & Web), Decision Absorption, and Spec Cleanup

- **Criteria:** `AC8`, `AC11`, `AC14`, `AC15`.
- **Depends on:** Layers 3 and 4 (`NavShell` / `Rail` are already on `main`).
- **Files to create / edit:**
  - **Create** `packages/web-ui/src/components/rumik/workspace-switcher.tsx` (exported from `packages/web-ui/src/index.ts`):
    - Shared rail trigger (`36px × 36px` button holding a `24px × 24px` `WorkspaceMark`) and `340px` popover positioned beside the rail (`side="right"`, `align="start"`, `sideOffset={8}`).
    - Accepts grouped entries by deployment:
      ```ts
      export interface SwitcherDeploymentGroup {
        readonly id: string;
        readonly name: string;
        readonly mode: "cloud" | "self-hosted";
        readonly hostLabel: string; // "Hosted by Rumik" or punycode host
        readonly logoUrl: string | null;
        readonly deploymentOrigin: string;
        readonly email: string | null;
        readonly hasSession: boolean;
        readonly workspaces: readonly {
          readonly id: string;
          readonly name: string;
          readonly current: boolean;
        }[];
      }
      ```
    - Renders `"Workspaces on this device"` caption, workspace rows (or deployment row when no workspaces are cached yet) with checkmark on current workspace and `"Sign in"` on signed-out entries, divider, `"+ Add a workspace"`, `"Workspace settings"`, and `"Sign out of {currentName}"`.
    - Accepts optional `copy` prop so desktop passes localized `@rumik/i18n` strings while web uses English defaults.
  - **Edit** `packages/web-ui/src/components/rumik/rail.tsx`:
    - Add optional `workspaceSwitcher?: ReactNode` prop rendered at the very top of `<nav>` above a `20px × 1px` `v5.line2` separator and the area icon group.
  - **Edit** `apps/desktop-tauri/src/features/issues/desktop-shell.tsx` & `apps/desktop-tauri/src/features/account/account-menu.tsx`:
    - Mount `<WorkspaceSwitcher />` in `NavShell`'s `rail.workspaceSwitcher` prop, fed from `ServerRegistry` profiles (including `cachedWorkspaces` + session status per profile).
    - Clicking a workspace on a deployment with a valid session switches instantly (same deployment: `writeLastWorkspace` + switch active replica; another deployment: `registry.setActive(profileId)` + `writeLastWorkspace(workspaceId, profileId)`). Clicking a signed-out deployment switches to it and opens its `WS-SignIn`.
    - Remove `ServerSwitcherMenuItem` and clean up `apps/desktop-tauri/src/features/servers/server-switcher.tsx`. Keep the panel header workspace name link to the Workspace overview page.
  - **Edit** `apps/fullstack-fn-and-convex/src/components/nav/workspace-shell.tsx`:
    - Mount `<WorkspaceSwitcher />` in `NavShell`'s `rail.workspaceSwitcher` prop with Rumik Cloud's single deployment group (`api.workspaces.listMyWorkspaces`), `"Add a workspace"` -> `/onboarding`, `"Workspace settings"` -> `/w/$slug/settings/general`, `"Sign out of {workspaceName}"` -> `onSignOut`.
    - Simplify the panel header to a clean Workspace overview link (no duplicate workspace dropdown).
  - **Documentation absorption & cleanup (final PR of the stack):**
    - Absorb all surviving decisions from this spec's `## Decisions` table into `docs/features/auth.md`, `docs/features/desktop-tauri.md`, `docs/features/workspace-and-teams.md`, `docs/features/web-ui-and-tokens.md`, and `docs/features/production-deploy.md`.
    - Delete `docs/specs/2026-12-20-workspaces-not-servers-design.md`.
  - **Tests:** `packages/web-ui` switcher unit tests (grouping, current checkmark, `"Sign in"` state, cross-origin logo blocked), desktop shell & web `WorkspaceShell` rail switcher tests, `bun run verify`.

---

## 7. Structural contract (per layer)

**Shared rule for every layer: the pure identity rules live in `@rumik/domain/deployment`.** `@rumik/web-ui` and the runtime code of `@rumik/convex-api` depend on `@rumik/domain`, not on `@rumik/application` (a dev dependency of the Convex package, and absent from `web-ui`). A rule used by more than one of them therefore has one copy in the domain package. `@rumik/application/byoc` re-exports it, so app imports read as section 5 describes.

### Layer 1

- **Exemplars:** `packages/convex-api/convex/lib/desktopRoutes.ts:15` and `:151` (route table plus registrar), `packages/convex-api/convex/lib/authEnv.ts:56` (pure env reader), `packages/convex-api/convex/model/invitations.ts:150` (loading invited teams), `scripts/env-sync-convex-prod.ts:290` (optional variable that keeps the deployed value).
- **Module map:**
  - `packages/domain/src/deployment/index.ts` (new; add the `./deployment` subpath to both export maps in `packages/domain/package.json` and to `tsdown.config.ts`, as `./shortcuts` does): `DeploymentIdentity` and its member types, `sanitizeLogoUrl`, `isSameOriginLogoUrl`.
  - `packages/convex-api/convex/lib/wellKnownRoutes.ts` (new): `PUBLIC_META_ROUTES`, `buildDeploymentIdentity(env)`, `publicMetaRoute(http, def)`.
  - `http.ts`, `model/invitations.ts`, `lib/publicAllowlist.ts`, `scripts/env-sync-convex-prod.ts`: edits only.
- **Seams:** `buildDeploymentIdentity(env: Record<string, string | undefined>): DeploymentIdentity`; `sanitizeLogoUrl(raw: string, deploymentOrigin: string): string | null`; `isSameOriginLogoUrl(url: string | null, deploymentOrigin: string): boolean`.
- **Helpers to reuse:** `isGoogleOAuthEnabled`, `isSignupInviteOnly`, `loadTeamById`.
- **Structural criteria:** **SC1** `buildDeploymentIdentity` does no I/O; only the `httpAction` reads `process.env`. **SC2** the types and the logo rule are defined once, in the domain package, and Convex does not mirror them. **SC3** the route reads neither the database nor `ctx.auth`.
- **Tests:** domain unit tests for the logo rule; `wellKnownRoutes.test.ts` through `t.fetch` for headers and body; `invitations.test.ts` for live and archived teams. Do not mock the env readers.

### Layer 2

- **Exemplars:** `packages/application/src/byoc/joinLink.ts:39` and `origin.ts:28` (parsing that rejects with a reason), `packages/application/src/byoc/convexManagement.ts:23` (injected `FetchPort`), `packages/web-ui/src/components/rumik/onboarding/onboarding-flow-view.tsx:52` (StyleX screen in a nested folder with `v5` tokens).
- **Module map:**
  - `packages/domain/src/deployment/`: add `resolveDisplayMode` and `formatJoinLink(serverOrigin, token)`, which owns the v2 link text.
  - `packages/application/src/byoc/joinLink.ts`: parsing, plus `buildJoinLink`, which validates and then calls `formatJoinLink` for the `https` scheme.
  - `packages/application/src/byoc/deploymentIdentity.ts` (new): validator, fetcher, cache.
  - `packages/web-ui/src/components/rumik/workspace-auth/*.tsx` (new): the seven components in section 6.
- **Seams:** cards are presentational. They receive the resolved display mode, the identity, the host text and callbacks as props, and return typed values through callbacks. `buildJoinLink` with scheme `rumik` keeps emitting the query form, because older desktop builds parse only that (section 6, Layer 4).
- **Helpers to reuse:** `checkServerOrigin`, `INVITE_TOKEN_PATTERN`, `FetchPort`. Move `deriveConvexCloudUrl` out of `apps/desktop-tauri/src/lib/deep-link.ts:154` into `@rumik/application/byoc`, and point its importers at the new home.
- **Structural criteria:** **SC4** no component in `workspace-auth/` fetches, reads storage or decides the display mode. **SC5** `@rumik/web-ui` gains no dependency on `@rumik/application`. **SC6** the fetcher returns a typed result for every failure and never throws to its caller.
- **Tests:** table tests for the parser and validator; the fetcher with an injected `fetchImpl` (timeout, redirect, oversized body, HTML); cards rendered with Testing Library, asserting copy, roles and the absence of `<img>`.

### Layer 3

- **Exemplars:** `apps/desktop-tauri/src/lib/server-registry.ts:104` (registry over injected storage), `apps/desktop-tauri/src/features/servers/server-session-provider.tsx:90` (runtime per profile), `apps/desktop-tauri/src/features/servers/__tests__/serverSessionProvider.test.tsx` (provider harness).
- **Module map:**
  - `apps/desktop-tauri/src/features/servers/pre-session-state.ts` (new): pure reducer for `signin | choose | join | invite` and the function that picks the launch screen from the profiles and their session status.
  - `apps/desktop-tauri/src/features/servers/pre-session-screens.tsx` (new): maps that state to the shared cards.
  - `server-session-provider.tsx`: owns effects only (identity fetch, keychain reads, activation).
  - `server-profile.ts` and `server-registry.ts`: the stored shape and its backward-compatible read.
- **Seams:** `initialScreen(profiles, hasSession): PreSessionScreen`; saving and activating a profile happens in one function, called only from a sign-in, sign-up or accept action.
- **Helpers to reuse:** `parseJoinLink`, `fetchDeploymentIdentity`, `createIdentityCache`, `resolveDisplayMode`, the existing `createServerRegistry`, `startGoogleSignIn` and `InviteAcceptor`.
- **Structural criteria:** **SC7** nothing is written to the registry or the keychain before the person presses a confirming button: `Continue to {name}` on the Join screen, or a Google, sign-in, sign-up or accept button on the Invite screen. Opening a deep link, pasting a link or pressing `Find` never writes. `Continue to {name}` saves the profile but sends no credentials. **SC8** the launch-screen choice is a pure function with its own tests. **SC9** the retired files are deleted, with no unused export left behind.
- **Tests:** reducer and launch-screen unit tests; provider tests that assert no credentialed request and no registry write before the button; reading a stored `rumik.servers.v1` value from before this change. Mock the network and the Tauri command boundary, not the registry.

### Layer 4

- **Exemplars:** `packages/convex-api/convex/lib/desktopRoutes.ts:111` (page that hands off to the app and clears the URL), `apps/fullstack-fn-and-convex/src/components/__tests__/invitePage.test.tsx:128` (invite page tests), `packages/convex-api/convex/lib/email.ts:546` (invite URL builder).
- **Module map:**
  - `apps/web/src/lib/join-handler.ts` (new): pure `decideJoin(link, identityResult, cloudOrigin)` that returns which state to show.
  - `apps/web/src/pages/join.astro` (new): reads the URL, clears it, fetches and renders the decision.
  - `apps/fullstack-fn-and-convex/src/routes/auth/join.tsx` (new): the same decision rendered with `WorkspaceJoinCard`.
  - Auth routes, the invite route and the link emitters: edits only.
- **Seams:** the decision is a discriminated union: `cloud | self-hosted-web | desktop-only | not-found`.
- **Helpers to reuse:** `formatJoinLink` from `@rumik/domain/deployment` in `packages/convex-api/convex/lib/email.ts` (runtime Convex code does not import `@rumik/application`); `buildJoinLink` in the apps. The invitation screens build `<webUrl>/invite/<token>` by hand today (`apps/desktop-tauri/src/features/directory/desktop-members-settings.tsx:91`).
- **Structural criteria:** **SC10** only the `cloud` decision navigates without a click. **SC11** the token never appears in a request to `rumik.dev`, in a log or in an analytics event. **SC12** the v2 link text is built in one function.
- **Tests:** `decideJoin` for all four outcomes; the page script with a fake `location` and `fetch`; route tests for `/auth/login`, `/auth/join` and `/invite/$token`.

### Layer 5

- **Exemplars:** `packages/web-ui/src/components/rumik/docs/doc-share-popover.tsx:86` (popover), `packages/web-ui/src/components/rumik/rail.tsx:201` (rail), `apps/desktop-tauri/src/features/issues/desktop-shell.tsx:505` and `apps/fullstack-fn-and-convex/src/components/nav/workspace-shell.tsx:514` (where each app mounts `NavShell`).
- **Module map:** `workspace-switcher.tsx` (new, presentational); one adapter per app that builds `SwitcherDeploymentGroup[]`, beside that app's shell; `rail.tsx` gains one slot.
- **Seams:** `SwitcherDeploymentGroup` (section 6) and the callbacks `onSelect`, `onAdd`, `onSettings`, `onSignOut`.
- **Helpers to reuse:** `WorkspaceMark`, `writeLastWorkspace`, `registry.setActive`.
- **Structural criteria:** **SC13** the switcher knows nothing about Convex, the registry or routing. **SC14** each app has one place to switch workspace: the old dropdown and `ServerSwitcherMenuItem` are gone.
- **Tests:** switcher rendering and callbacks; one test per adapter; a shell test per app that opens the switcher from the rail.
