# Plan: desktop Google sign-in reports failures and lets the user pick the account

Working document. The PR that ships it deletes this file.

## Problem (observed 2026-12-15)

1. **Failure never reaches the desktop.** `startGoogleSignIn` (`apps/desktop-tauri/src/lib/deep-link.ts`)
   passes only `callbackURL: rumik://auth/callback?profile&state`. With no `errorCallbackURL`,
   Better Auth 1.7.29 (`dist/api/routes/callback.mjs:35`) redirects a failed callback
   (for example `account_not_linked`, an email that already has an unverified password account)
   to `<convex site>/api/auth/error`. The browser tab ends there and the desktop keeps waiting,
   with no message.
2. **Wrong Google account, wrong browser profile.** The system browser opens in whatever profile is
   default. Google's chooser only appears when it wants to, and copying the mid-flow consent URL
   (`accounts.google.com/signin/oauth/v3/consent?part=...`) into another browser profile gives
   Google's `400 malformed request`: that URL is bound to the first profile's Google session. Not
   our bug, but we can avoid it.

## Changes

1. `packages/convex-api/convex/auth.ts`: Google provider gets `prompt: "select_account"`, so Google
   always shows its account chooser (web and desktop).
2. `apps/desktop-tauri/src/lib/deep-link.ts`:
   - `startGoogleSignIn` also passes `errorCallbackURL` = the same `buildAuthCallbackUrl(profile, state)`.
     Better Auth appends `error=<code>` (and may append `error_description`).
   - `parseDeepLink` accepts `rumik://auth/callback?profile&state&error=<code>` (no `ott`) as a new
     link kind `auth-callback-error` with `profileId`, `state`, `code`. `code` must match
     `^[a-z0-9_]{1,64}$`; anything else falls back to `unknown`. `error_description` is ignored
     (never shown: it is attacker-controllable text).
   - `startGoogleSignIn` returns the authorization URL it opened.
3. `apps/desktop-tauri/src/features/servers/server-session-provider.tsx`: on `auth-callback-error`,
   consume the pending nonce (`pending.consume`); if it does not match, ignore the link as today's
   state-mismatch path does; if it matches, show a plain sentence through the existing notice
   (`setNotice`). Sentences live in a new `apps/desktop-tauri/src/lib/oauth-error-message.ts`:
   - `account_not_linked`: "This email already has a Rumik account with a password, and it isn't linked to Google yet. Sign in with that password, or use Forgot password to set a new one."
   - `access_denied`: "Google sign-in was cancelled."
   - anything else: "Google sign-in didn't finish (<code>). Try again."
4. `apps/desktop-tauri/src/features/account/sign-in-screen.tsx`: while the browser is open
   (`browserOpened`), show "Finish signing in in your browser." and a **Copy sign-in link** button
   that copies the authorization URL (reuse `features/account/copy-link.tsx` if it fits), with the
   hint "Wrong browser profile? Paste this link into the right one." The start URL is portable
   between profiles because Better Auth keeps the OAuth state on the server.
5. Tests: `lib/__tests__/deepLink.test.ts` (error link parses; bad code becomes `unknown`; missing
   state rejected; `errorCallbackURL` passed), `signInScreen.test.tsx` (copy button appears after
   the browser opens), a unit test for `oauth-error-message.ts`.
6. Docs: one sentence in `docs/features/auth.md` (current behavior) about the desktop error
   callback and `select_account`.

## Done when

`bun run verify` passes at the repo root. No `vars` in wrangler, no `.dev.vars`, bindings untouched
(no Rust command changes).
