---
title: Auth
description: Better Auth runs inside Convex; sign-in needs a verified email and Convex functions read the identity through one helper
lastVerified: 2026-12-14
paths:
  - packages/convex-api/convex/convex.config.ts
  - packages/convex-api/convex/auth.config.ts
  - packages/convex-api/convex/auth.ts
  - packages/convex-api/convex/http.ts
  - packages/convex-api/convex/lib/authEnv.ts
  - packages/convex-api/convex/lib/errors.ts
  - packages/convex-api/convex/lib/identity.ts
  - apps/fullstack-fn-and-convex/src/lib/auth/auth-server.ts
  - apps/fullstack-fn-and-convex/src/lib/auth/auth-client.ts
  - apps/fullstack-fn-and-convex/src/lib/auth/get-auth-session.ts
  - apps/fullstack-fn-and-convex/src/components/auth/google-auth-button.tsx
  - apps/fullstack-fn-and-convex/src/routes/auth/callback.tsx
  - apps/fullstack-fn-and-convex/src/routes/api/auth/$.ts
  - apps/fullstack-fn-and-convex/src/routes/__root.tsx
  - apps/fullstack-fn-and-convex/src/router.tsx
---

# Auth

Users sign up and sign in with Google OAuth or with an email and a password. Better Auth runs as a Convex component inside the deployment, so the web Worker holds no auth database and Convex functions see the same identity the browser holds. Email/password sign-in is refused until the email is verified (the verification link is printed to the Convex logs while no mail provider is wired); Google OAuth provides a verified email directly so no verification email is needed.

The web app holds no `betterAuth` instance. It proxies `/api/auth/*` to the deployment's `.convex.site` host, so the browser only calls the web origin.

## What it does

- A user signs up or signs in with Google OAuth (when `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are set on Convex) or with an email and a password. Better Auth stores the user in the component's own tables, not in the app schema.
- Google OAuth redirects through `/api/auth/callback/google` on the web origin (`SITE_URL`), which proxies to Convex, and returns to `/auth/callback`, which lifts any retired local-replica marker and then navigates with `replace: true` to the `redirect` target (or `/`). The cross-domain `ott` query parameter stays behind on the callback route; it is not carried onto the workspace route.
- Sign-in requires a verified email (`requireEmailVerification`). The link is written to the Convex logs as `[auth] verification link for <email>: <url>`, and opening it signs the user in.
- Every Convex function that needs the caller reads the identity through `requireVerifiedIdentity`. An absent or unverified identity throws `UNAUTHENTICATED`.
- `getCurrentUser` is the only public function this adds. It returns the signed-in user or `undefined`, and reads no verified-email rule.

## How it works

- `convex.config.ts` installs the Better Auth component with `app.use(betterAuth)`. The component owns its tables, so none are added to `schema.ts`.
- `auth.config.ts` trusts the component's JWTs through `getAuthConfigProvider()`, which makes a `customJwt` provider. Convex passes the token's claims through verbatim as the identity's fields, with no renaming. It reads only `CONVEX_SITE_URL`, which Convex sets on every deployment.
- `auth.ts` builds `createAuth(ctx)`: the component's database adapter, email and password with `requireEmailVerification`, the verification mail that logs the link, and the `convex` plugin. The plugin's `definePayload` is `jwtPayloadFromUser` (in `lib/identity.ts`), which writes `email`, `emailVerified` and `name` into the JWT.
- `http.ts` serves the Better Auth routes with `authComponent.registerRoutes(http, createAuth)`; they live on the deployment's `.convex.site` host.
- `lib/identity.ts` has `jwtPayloadFromUser`, a pure function from the Better Auth user to the JWT claims, and `verifiedIdentityFrom`, a pure function over a Convex `UserIdentity`, and `requireVerifiedIdentity(ctx)`, which feeds it `ctx.auth.getUserIdentity()`. `verifiedIdentityFrom` is the only code that reads `emailVerified`, and only the camel-case name. It throws `UNAUTHENTICATED` for no identity, for `emailVerified` not `true` and for no `email`, and returns the email lowercased with `name ?? null`.
- `lib/errors.ts` has `appError(code, message)`, which returns a `ConvexError({ code, message })`. Only `UNAUTHENTICATED` is defined so far.
- `tests/identity.test.ts` covers `verifiedIdentityFrom` with plain Vitest and object literals, including a round trip from `jwtPayloadFromUser` to the identity; it loads no component and no `convexTest`.
- Web app, `lib/auth/auth-server.ts`: `convexBetterAuthReactStart({ convexUrl, convexSiteUrl })` from `@convex-dev/better-auth/react-start` exports `handler` and `getToken`. `handler` forwards each request with the browser's headers to `convexSiteUrl` and returns Convex's response unchanged, `Set-Cookie` included. `getToken` forwards the request cookies to `<convexSiteUrl>/api/auth/convex/token`.
- `routes/api/auth/$.ts` sends the five HTTP methods to `handler`.
- `lib/auth/get-auth-session.ts` is a server function returning `{ token }`, `null` when signed out. `routes/__root.tsx` calls it in `beforeLoad`, sets the token on the server Convex client, and returns `isAuthenticated`.
- `lib/auth/auth-client.ts` uses `convexClient()` from `@convex-dev/better-auth/client/plugins`. `RootDocument` wraps the app in `ConvexBetterAuthProvider` with `initialToken` from the route context, which gives the browser Convex client its auth token.
- `router.tsx` creates the `ConvexQueryClient` with `expectAuth: true`.
- `useSignOut` (`hooks/use-session.ts`) ends on `/auth/login`. The `_authenticated` route also redirects a signed-out visitor there, so both navigations agree.
- The sign-up form tells the user to check their email, and stays on the page. The sign-in form shows the server message on any failure, including the `403` for an unverified email.

## Setup

Set these once on the Convex deployment, from `packages/convex-api`. They live on the deployment, never in a dotenv file:

```sh
bunx convex env set SITE_URL http://localhost:3004
bunx convex env set BETTER_AUTH_SECRET "$(openssl rand -base64 32)"
# Optional — enables "Continue with Google" (stored in Infisical /auth with tag rumik-api):
bunx convex env set GOOGLE_CLIENT_ID "<client-id>.apps.googleusercontent.com"
bunx convex env set GOOGLE_CLIENT_SECRET "<client-secret>"
```

Authorized redirect URIs in Google Cloud Console (OAuth 2.0 Web application client):

- Dev: `http://localhost:3004/api/auth/callback/google`
- Prod: `https://rumik.dev/api/auth/callback/google`

`bunx convex dev --once` creates or reuses an anonymous local deployment and regenerates `convex/_generated/`; run `bun run dev:convex:setup` first on a machine that has none. The web app reads two variables from `apps/fullstack-fn-and-convex/.env.local` (git-ignored): `VITE_CONVEX_URL` (the `.convex.cloud` host) and `VITE_CONVEX_SITE_URL` (the `.convex.site` host). Copy both from the output of `bunx convex dev --once`. After editing the app's `.env.schema`, run `bun run env:generate` in that app and commit the result.

## Decisions

- **Google OAuth is optional per deployment and runs inside Convex Better Auth:** setting both `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` (folder `/auth`, tag `rumik-api`) enables Google sign-in with verified emails and zero mail-provider dependency; setting neither keeps local/self-hosted deployments working; setting only one fails closed in `requireAuthEnv`. _Rejected:_ requiring Google credentials on every fresh dev deployment (blocks offline/self-hosted setup); running OAuth in the web Worker (splits sessions away from Convex). _Reopen when:_ a second OAuth provider or Passkeys/FIDO2 are added alongside Google.
- **The verification link goes to the Convex logs:** no mail provider exists and the only users are the owner's team. _Rejected:_ a mail provider (cost and setup for no reader). _Reopen when:_ the first user outside the owner's team signs up.
- **Auth lives inside Convex, not in the web Worker:** one deployment holds the data and the sessions, with no Postgres and no hand-made JWT. _Rejected:_ Postgres plus a custom JWT (two stores and a token handoff). _Reopen when:_ a second service needs sessions.
- **`verifiedIdentityFrom` reads only `emailVerified`:** one reader means one place to change if the claim moves, and a missing claim fails closed. _Rejected:_ reading the claim in each function, or also accepting the snake-case `email_verified` (a second spelling would make a mistyped payload pass silently). _Reopen when:_ a second identity provider issues tokens without that claim.
- **Desktop cross-domain sessions are isolated per server profile in the OS keychain:** the Tauri client no longer stores `crossDomainClient` cookies in global `localStorage`; each `ServerProfile` owns an in-memory adapter hydrated from Rust keychain slot `rumik.auth.<profileId>` with `storagePrefix: "rumik-auth-" + profileId` and one-time legacy `localStorage` migration (see [desktop-tauri](desktop-tauri.md#decisions)). _Rejected:_ sharing Better Auth's default `localStorage` key across servers. The system-browser OAuth hand-off now stores into the same per-profile slot (see [desktop-tauri](desktop-tauri.md#servers-and-browser-sign-in)). _Reopen when:_ a sign-in method needs a session that is not one Better Auth cookie bundle per server.

- **The BYOC setup engine is a pure module with an injected `fetch`:** `@rumik/application/byoc` generates the `BETTER_AUTH_SECRET` (256-bit Web Crypto), validates server origins and join links (https only, `localhost` and `127.0.0.1` exempt, no credentials, path or fragment), builds the Convex env-var payload failing closed, and calls the Convex Management and Deployment APIs through a `fetch` port, so Desktop, Web and Bun scripts share one tested core and no secret reaches Niway. Every error names a field, never a value. The live Deployment API contract is still unproven until `scripts/spike-convex-byoc.ts` runs against a real deployment (Spike S1). _Rejected:_ the wizard logic living in Rust only (untestable from the web and the scripts). _Reopen when:_ Spike S1 shows the Management API cannot push env vars without the Convex CLI.

## Gotchas

- **A public query cannot use the router's Convex client while signed out:** `expectAuth: true` pauses the WebSocket until `setAuth` runs, and the Convex provider calls `setAuth` only for a signed-in user. A `useQuery(convexQuery(...))` on a page for visitors (`/invite/$token`) stays pending forever and sends nothing. Such a page reads through `ConvexHttpClient` in a `useQuery` with its own `queryFn`; it gives a snapshot, not a live query.

- **`SITE_URL` or `BETTER_AUTH_SECRET` unset on the deployment:** `createAuth` throws an error naming the missing variable on every real request, so sign-up and sign-in fail closed. Without a secret Better Auth would sign tokens with a public default; without `SITE_URL` it would build verification links on the `.convex.site` origin. The check lives in `requireAuthEnv` (`convex/lib/authEnv.ts`). It is skipped for the registration call in `http.ts` and for `optionsOnly`, so the first `convex dev --once` still pushes before the variables exist. A trailing slash on `SITE_URL` is stripped, not rejected.
- **Claims are verbatim, so `definePayload` must emit `emailVerified`:** `getAuthConfigProvider()` makes a `customJwt` provider, and Convex does not rename claims. A token with `email_verified` yields an identity with `email_verified` and no `emailVerified`, so `verifiedIdentityFrom` would refuse every user. `jwtPayloadFromUser` writes the camel-case name, and the round-trip test in `tests/identity.test.ts` fails if the two drift apart. Observed on a live deployment: the identity carries `emailVerified: true`.
- **Sign-out goes to `/auth/login`:** the starter's sign-out used `navigate("/")`, which is a public route. It now goes to the login page, which is where the sign-out acceptance criterion says the user lands.
