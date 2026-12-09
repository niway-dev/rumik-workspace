# 19 — Desktop sign-in and sync

Priority `P0` · Depends on `18` · Branch `feat/desktop-sign-in-and-sync` · Spec layer 3b

## Problem

The desktop has no accounts: every row belongs to `LOCAL_USER_ID` and it never talks to Convex
(`docs/features/desktop-tauri.md:40`, decision "Local single user", reopened "when the app gains
accounts or sync"). Outcome O13 needs a member to sign in, pick a workspace, see their issues,
keep them across an offline restart, push an offline edit, and lose a removed team from list and
search.

Verified on `92f921b` plus issues 02, 08, 15, 18:

- `apps/desktop-tauri/src/main.tsx` boots settings, then renders `App`; `src/api/local-user.ts:11`
  `LOCAL_USER_ID`; no env file or typed env beyond `src/env.d.ts` (`vite/client`).
- `src-tauri/tauri.conf.json:5` `identifier` `dev.rumik.workspace`, `:8` `devUrl`
  `http://localhost:1420`, `:24` CSP `connect-src ipc: http://ipc.localhost` (Convex is blocked).
- `@convex-dev/better-auth@0.13.1`: server `crossDomain({ siteUrl })`
  (`dist/plugins/cross-domain/index.d.ts:2-3`), client `crossDomainClient({ storage?, storagePrefix? })`
  (`dist/plugins/cross-domain/client.d.ts:14-19`); `registerRoutes(http, createAuth, { cors?:
boolean | { allowedOrigins?, allowedHeaders? } })` (`dist/client/create-client.d.ts:191-194`).
- Read in the published `@convex-dev/better-auth@0.13.1` source: `crossDomainClient` stores the
  session cookie in `localStorage` when `window` exists, under `better-auth_cookie` and
  `better-auth_session_data` (default `storagePrefix` `better-auth`, `src/plugins/cross-domain/client.ts:75-89`),
  and sends it on every request in the `Better-Auth-Cookie` header with `credentials: "omit"`
  (`:257-260`). `registerRoutes` with `cors` set allows the auth config's `trustedOrigins` plus
  `allowedOrigins`, always allows `Content-Type`, `Better-Auth-Cookie` and `Authorization`, and
  exposes `Set-Better-Auth-Cookie` (`src/client/create-client.ts:591-619`), so no `allowedHeaders`
  is needed. Import paths: server `crossDomain` from `@convex-dev/better-auth/plugins`;
  `convexClient` and `crossDomainClient` from `@convex-dev/better-auth/client/plugins`;
  `ConvexBetterAuthProvider` from `@convex-dev/better-auth/react` with props `{ children, client,
authClient, initialToken? }` (`dist/react/index.d.ts`; a client-only app passes no `initialToken`).
- Better Auth `1.7.29` appends its default `basePath` `/api/auth` to a `baseURL` that has no path:
  `getBaseURL(url, path)` calls `withPath` (`dist/utils/url.mjs:68-69`, `:42-49`; the client calls
  it with `options.basePath`, `dist/client/config.mjs:25`). So `baseURL: VITE_CONVEX_SITE_URL` reaches
  `<site>/api/auth/*`, the routes `registerRoutes` serves. Stop if a Convex site URL carries a path.
- Better Auth `1.7.29` sign-in errors carry `error.code`: `INVALID_EMAIL_OR_PASSWORD`
  (`dist/api/routes/sign-in.mjs:325,332`) and `EMAIL_NOT_VERIFIED` (`:342,353`).
- Issue 02: `auth.ts` sets `trustedOrigins: [process.env.SITE_URL!]` and `http.ts` calls
  `registerRoutes(http, createAuth)`; `getCurrentUser` returns `safeGetAuthUser` (with `_id`).
  Issue 08: `listMyWorkspaces`. Issue 18: `TauriLocalStore.open`.
- `convex-test@0.0.76` exposes `t.fetch(pathQueryFragment, init)` for HTTP routes
  (`dist/index.d.ts:146`).

## Scope

In scope: `crossDomain` and CORS on the server; the desktop auth client and Convex client; sign-in
and workspace picker screens; starting the engine over `TauriLocalStore` with body prefetch; a
plain issue list with search (restyled in issue 20); the desktop feature doc.

Out of scope: sign-up and email verification on the desktop (done on the web; the screen links
there); OS keychain storage of the session; deep-link sign-in; the Todo screens (left reachable
from a "Local todos" entry until the starter is removed). Known item, documented in
`desktop-tauri.md` and not fixed here: `DESKTOP_ORIGINS` keeps `http://localhost:1420` and the CSP
keeps the `127.0.0.1` dev entries in release builds; tightening them per build is a later change.

## Design

| Action | Path                                                                      | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------ | ------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify | `packages/convex-api/convex/auth.ts`                                      | `plugins: [convex(...), crossDomain({ siteUrl: process.env.SITE_URL! })]` (`siteUrl` is the web app URL, the same `SITE_URL` as `trustedOrigins`); `trustedOrigins: [SITE_URL, ...DESKTOP_ORIGINS]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Create | `packages/convex-api/convex/lib/desktopOrigins.ts`                        | `export const DESKTOP_ORIGINS = ["tauri://localhost", "http://tauri.localhost", "http://localhost:1420"] as const;`. Run `convex dev --once` after it and `auth.ts`/`http.ts` change (Verification); with no deployment, stop per the overview's no-deployment rule                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Modify | `packages/convex-api/convex/http.ts`                                      | `registerRoutes(http, createAuth, { cors: true })`: the allowed origins come from `trustedOrigins` (above), the `Better-Auth-Cookie` header is allowed by default                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Modify | `apps/desktop-tauri/package.json`                                         | `@rumik/sync-react` `workspace:*` (issue 17), `convex` `catalog:`, `better-auth` `catalog:`, `@convex-dev/better-auth` `0.13.1` (exact, the version `convex-api` already pins since issue 02, which also added it and `better-auth` to `packages/convex-api/package.json`; this issue adds nothing there), `@rumik/convex-api` (type-only: `import { api } from "@rumik/convex-api/convex/_generated/api"` for `useQuery(api.workspaces.listMyWorkspaces)` and `getCurrentUser`, with `useQuery` from `convex/react` (the desktop has no TanStack Query), the subpath style of issue 10); `@rumik/infra-sync` is added by issue 18, do not add a second key; run `bun install` and commit `bun.lock` |
| Modify | `apps/desktop-tauri/vitest.config.ts`                                     | `test.env: { VITE_CONVEX_URL: "https://placeholder.convex.cloud", VITE_CONVEX_SITE_URL: "https://placeholder.convex.site" }`, so a test that imports `src/lib/convex.ts` does not throw; tests still inject fakes through `AccountGate`'s optional props                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Modify | `packages/convex-api/vitest.config.ts`                                    | `test.env: { SITE_URL: "http://localhost:3004" }` (keeps issue 02's other options), so `auth.ts` reads a `SITE_URL` in tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Create | `apps/desktop-tauri/.env.example`                                         | `VITE_CONVEX_URL=`, `VITE_CONVEX_SITE_URL=`, `VITE_WEB_URL=http://localhost:3004` (names only; values come from the owner). `scripts/env-check.ts` only visits `apps/<name>` folders that own a Varlock schema file (`findSchemaApps`, `scripts/env-check.ts:29-36`); the desktop has none, so `bun run env:check` never reads this file and stays green                                                                                                                                                                                                                                                                                                                                             |
| Modify | `apps/desktop-tauri/src/env.d.ts`                                         | `ImportMetaEnv` with those three as `string`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Create | `src/lib/use-online.ts`                                                   | `useOnline(client)`: a 1 s `setInterval` reading `client.connectionState().isWebSocketConnected` (the client has no change event)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Create | `src/lib/convex.ts`, `src/lib/auth-client.ts`                             | `new ConvexReactClient(VITE_CONVEX_URL)`; `createAuthClient({ baseURL: VITE_CONVEX_SITE_URL, plugins: [convexClient(), crossDomainClient()] })` with `createAuthClient` from `better-auth/react` (`better-auth@1.7.29` `dist/client/react/index.d.mts:40`, the import the web uses at `apps/fullstack-fn-and-convex/src/lib/auth/auth-client.ts:1`), default storage and prefix; the session comes from `authClient.useSession()` (`:24`). The client for `useConvex()` is this `ConvexReactClient`                                                                                                                                                                                                  |
| Create | `src/features/account/{sign-in-screen,workspace-picker,account-gate}.tsx` | Screens below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Create | `src/features/sync/{desktop-sync-provider,issue-list}.tsx`                | Engine lifetime; plain list                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| Modify | `src/main.tsx`, `src/app/app.tsx`                                         | `main.tsx` provider order: `SettingsProvider` > `ThemeEffect` > `I18nRoot` > `ConvexBetterAuthProvider` > `App`. `AccountGate` wraps only the workspace area inside `App`; the local Todo screens and settings stay reachable signed out (the "Local todos" entry)                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Modify | `src-tauri/tauri.conf.json:24`                                            | `connect-src ipc: http://ipc.localhost https://*.convex.cloud wss://*.convex.cloud https://*.convex.site http://127.0.0.1:3210 ws://127.0.0.1:3210 http://127.0.0.1:3211`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Modify | `docs/features/desktop-tauri.md:40` and a new "Accounts and sync" section | Rewrite the decision (below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |

Flow (`AccountGate`):

1. Session pending → splash. No session → `SignInScreen`: Email, Password, "Sign in"; errors from
   Better Auth shown as text ("Wrong email or password.", "Verify your email first. We sent you a
   link."); below the form, "New here? Create an account on the web:" with the URL
   `VITE_WEB_URL/auth/signup` as selectable text and a Copy button (no opener plugin is installed,
   so the app does not launch the browser).
2. Signed in → `WorkspacePicker` lists `listMyWorkspaces` (issue 08): one workspace is selected
   automatically; several show a list, a click selects, and the choice is stored in `localStorage`
   `rumik.lastWorkspace` (the id; when it is still in the list the picker selects it without a
   click); none → "You are not in a workspace yet. Create one on the web." with the web URL and a
   Copy button. No router: the gate holds the choice in React state.
3. When the workspace is chosen (picker click, or the single workspace opening directly) the app
   caches `localStorage` key `rumik.lastProfile` = `JSON.stringify({ userId, workspaceId })`
   (offline launch opens the replica from it; `userId` stays only the hash input). Both fields are written together at that moment, online, with `userId` = `currentUser._id`, and an offline launch trusts it (documented in `desktop-tauri.md`). Workspace chosen →
   `DesktopSyncProvider`: `TauriLocalStore.open({ deploymentUrl: VITE_CONVEX_URL, userId:
currentUser._id, workspaceId })`, `createSyncEngine({ store, transport:
createConvexSyncTransport(convexClient), now: Date.now, prefetchBodies: true })`, `start()`; when `TauriLocalStore.open` rejects (for example `NewerSchema`, issue 18) the gate shows an error state with the error message, the line "This local data was written by a newer version of Rumik. Update the app to open it.", and one button, "Sign out" (step 4, which removes `rumik.lastProfile` so the next launch does not reopen the failing file, without `engine.stop()` and without `store.clear()`: no engine or open store exists, and the file may hold unsynced outbox items, so it is never deleted here). On unmount `DesktopSyncProvider` calls `engine.stop()` and never `clear()`, as issue 17's `SyncProvider`. It
   renders `SyncContextProvider` from `@rumik/sync-react`, as issue 17's `SyncProvider` does (issue 17: `engine`, `signOutLocal`, and the
   reader the hooks use). `currentUser._id` is used only as an input to the replica's file-name hash
   (issue 18), never as a foreign key or stored in a row. Offline launch: when the client is not
   connected after 3 s (a one-shot timer set at startup; `useOnline()` is false) and
   `rumik.lastProfile` exists (it is removed on every sign-out, step 4, so after an explicit sign-out nobody sees the previous account offline; an expired session is not a sign-out, and the same user's cached replica still opens offline), the gate opens that profile's replica whatever `useSession` says
   (pending, signed out or signed in); with no cache it shows "Connect to the internet to sign in." Session expiry: a child of
   `DesktopSyncProvider` reads `useSyncStatus()`; `status.errorCode === "UNAUTHENTICATED"` (issue 15)
   calls the gate's `onSessionExpired`, which returns to `SignInScreen`. Sign-in calls `authClient.signIn.email({ email, password })` and returns `{ data, error }` with `error: { code?: string; message?: string }` (`better-auth` `dist/client/path-to-object.d.mts:99-100`); errors map from `error.code`: `INVALID_EMAIL_OR_PASSWORD` → "Wrong email or
   password.", `EMAIL_NOT_VERIFIED` → "Verify your email first. We sent you a link.", anything
   else → the server `message` or "Something went wrong". The Copy buttons use
   `navigator.clipboard.writeText` on the click (a user gesture, allowed in the Tauri webview).
   Test seams: `AccountGate` takes `authClient`, `convexClient` and `openStore` as optional props
   (defaults from `src/lib`); `DesktopSyncProvider` takes `openStore` and an optional `engine`.
4. Sign out (menu) → `engine.stop()`, `replica_close`, remove `localStorage` `rumik.lastProfile`, `authClient.signOut()`. "Sign out and remove
   local data" → `signOutLocal()` (`engine.stop()` then `store.clear()`, which drops the outbox), then
   `replica_close`, remove `rumik.lastProfile` and `authClient.signOut()`: when `getStatus().pending > 0` the menu confirms "N
   changes have not synced and will be lost." first.

`IssueList` (plain, current CSS Modules): search field calling `store.searchIssues`, otherwise
`listRows("issues")` grouped by team name, read from the `teams` rows the `ws` bootstrap stored
(`listRows("teams")`, joined on the issue's `teamId`); each row `key or DRAFT`, title, status name; the sync
state as text. Issue 20 replaces it.

Decision text for `desktop-tauri.md:40`: "**Accounts through Better Auth's cross-domain plugin:**
the desktop signs in against the Convex site URL with `crossDomainClient`, whose session lives in
the webview's `localStorage`; the Tauri origins are trusted on the server. _Rejected:_ a system
browser hand-off with a deep link (more moving parts before a second sign-in method exists).
_Reopen when:_ the app adds OAuth providers, or the session must move to the OS keychain."

| Edge case                                      | Expected behavior                                                                                                                                                                                                                                                  |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Launch offline with a replica                  | After the 3 s connection wait, opens the cached profile's replica; status "Offline"                                                                                                                                                                                |
| Launch offline without a replica               | "Connect to the internet to sign in."                                                                                                                                                                                                                              |
| Sign out, quit, relaunch offline               | `rumik.lastProfile` is gone, so no replica opens: "Connect to the internet to sign in." The previous account's issues are never shown (its file stays on disk, unopened)                                                                                           |
| Edit offline, quit, relaunch online            | Outbox is in SQLite, so the edit is pushed on start                                                                                                                                                                                                                |
| Removed from a team while the app is closed    | First sync reconciles: the team disappears from list and search before any push                                                                                                                                                                                    |
| `TauriLocalStore.open` rejects (`NewerSchema`) | The gate shows the error message, the update line and only "Sign out"; no engine starts and the replica file is not touched                                                                                                                                        |
| Session expired                                | The engine meets `UNAUTHENTICATED` (issue 15): it stops itself with `errorCode` set, outbox kept; `AccountGate` returns to sign-in; the replica stays on disk for the same profile, and the next sign-in as that profile restarts the engine and pushes the outbox |

## Acceptance criteria

- [ ] **AC1** (judgment) Outcome O13: in `bun run --cwd apps/desktop-tauri dev` against `convex dev`,
      sign in, see the team's issues, quit, go offline, relaunch and still see them, edit a title
      offline, reconnect and see it on the web, then remove the member from a team on the web and see
      the team vanish from list and search — screen recording or screenshot sequence in the PR.
- [ ] **AC2** (judgment) `AccountGate` routes pending, signed-out, no-workspace, one-workspace and
      offline-with-replica and store-open-error states (the error state shows the message, the update line and only "Sign out") — test `account gate routes each state` in
      `src/features/account/__tests__/accountGate.test.tsx` (mocked auth client and store): the mocked `useSession()` returns `{ data, isPending }` and the mocked client's `connectionState()` returns `{ isWebSocketConnected }`; it also checks that a status with `errorCode: "UNAUTHENTICATED"` returns to sign-in. Test `account gate forgets the profile on sign-out` (same file): after the menu's sign-out `localStorage` `rumik.lastProfile` is absent and an offline launch shows "Connect to the internet to sign in."; test `workspace picker selects one or lists several` stores `rumik.lastWorkspace` on a click.
- [ ] **AC3** (judgment) CORS accepts the desktop origins and no other — test `auth accepts the
desktop origins` in `packages/convex-api/tests/desktopAuth.test.ts` (it builds `convexTest(schema, modules)`, calls `register(t)` from `@convex-dev/better-auth/test`, default component name `"betterAuth"`, `src/test.ts` of the package, and relies on the `SITE_URL` from the vitest config): `t.fetch("/api/auth/get-session",
{ method: "OPTIONS", headers: { Origin: "tauri://localhost", "Access-Control-Request-Method": "GET",
"Access-Control-Request-Headers": "better-auth-cookie" } })` returns an
      `access-control-allow-origin` of `tauri://localhost` (`res.headers.get("access-control-allow-origin")`) and an allow-headers value containing
      `better-auth-cookie`, read as `res.headers.get("access-control-allow-headers")` lowercased (Fetch header names are case-insensitive; the cookie header's own name is compared in lowercase); the same preflight from `https://evil.example` has no allow-origin header.
      No user fixture: the session itself is proved by AC1.
- [ ] **AC4** (mechanical) CSP, `.env.example`, `env.d.ts` and the dependencies are as in the files
      table — `bun run --cwd apps/desktop-tauri check-types` passes, and from the repo root:
      `grep -c "wss://\*.convex.cloud" apps/desktop-tauri/src-tauri/tauri.conf.json` prints `1`;
      `grep -c "^VITE_" apps/desktop-tauri/.env.example` prints `3`;
      `grep -c "VITE_CONVEX" apps/desktop-tauri/src/env.d.ts` prints `2`;
      `grep -cE '"(convex|better-auth|@convex-dev/better-auth|@rumik/convex-api|@rumik/infra-sync|@rumik/sync-react)":' apps/desktop-tauri/package.json` prints `6` (`@rumik/infra-sync` is the key issue 18 added; this issue adds the other five).
- [ ] **AC5** (mechanical) `desktop-tauri.md:40` holds the new decision text and no longer says
      "Local single user" — `grep -c "Local single user" docs/features/desktop-tauri.md` prints 0.

## Verification

```sh
cd packages/convex-api && CONVEX_AGENT_MODE=anonymous bunx convex dev --once && cd -   # regenerates _generated for lib/desktopOrigins.ts
bun run --cwd packages/convex-api test -- desktopAuth
bun run --cwd apps/desktop-tauri test
bun run --cwd apps/desktop-tauri verify:rust
bun run format
bun run verify
```

## Stop and escalate if

- `authClient.convex.token()` (the JWT fetch of `ConvexBetterAuthProvider`) returns no token when
  the session travels only in the `Better-Auth-Cookie` header: report it, the desktop cannot
  authenticate Convex without it.
- The webview's real `Origin` (log it on the first dev run; macOS and Linux are expected to use
  `tauri://localhost`, Windows `http://tauri.localhost`, `tauri dev` `http://localhost:1420`; the
  Linux WebKitGTK value is not verified here) is not in `DESKTOP_ORIGINS`.
- `crossDomainClient` sign-in fails from `tauri://localhost` after CORS is set (for example the
  Convex site rejects the custom scheme); report the response, do not switch to a deep-link flow.
- `convex-test` cannot exercise the Better Auth HTTP routes: stop and report what failed. Do not
  weaken AC3 or swap it for a manual check; the owner decides.
