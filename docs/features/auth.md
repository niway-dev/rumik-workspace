---
title: Auth
description: Better Auth runs inside Convex; sign-in needs a verified email and Convex functions read the identity through one helper
lastVerified: 2026-12-09
paths:
  - packages/convex-api/convex/convex.config.ts
  - packages/convex-api/convex/auth.config.ts
  - packages/convex-api/convex/auth.ts
  - packages/convex-api/convex/http.ts
  - packages/convex-api/convex/lib/errors.ts
  - packages/convex-api/convex/lib/identity.ts
  - apps/fullstack-fn-and-convex/src/lib/auth/auth-server.ts
  - apps/fullstack-fn-and-convex/src/lib/auth/auth-client.ts
  - apps/fullstack-fn-and-convex/src/lib/auth/get-auth-session.ts
  - apps/fullstack-fn-and-convex/src/lib/auth/types.ts
  - apps/fullstack-fn-and-convex/src/routes/api/auth/$.ts
  - apps/fullstack-fn-and-convex/src/routes/__root.tsx
  - apps/fullstack-fn-and-convex/src/router.tsx
---

# Auth

Users sign up and sign in with an email and a password. Better Auth runs as a Convex component inside the deployment, so the web Worker holds no auth database and Convex functions see the same identity the browser holds. Sign-in is refused until the email is verified, and the verification link is printed to the Convex logs because no mail provider exists yet.

The web app holds no `betterAuth` instance. It proxies `/api/auth/*` to the deployment's `.convex.site` host, so the browser only calls the web origin.

## What it does

- A user signs up with an email and a password. Better Auth stores the user in the component's own tables, not in the app schema.
- Sign-in requires a verified email (`requireEmailVerification`). The link is written to the Convex logs as `[auth] verification link for <email>: <url>`, and opening it signs the user in.
- Every Convex function that needs the caller reads the identity through `requireVerifiedIdentity`. An absent or unverified identity throws `UNAUTHENTICATED`.
- `getCurrentUser` is the only public function this adds. It returns the signed-in user or `undefined`, and reads no verified-email rule.

## How it works

- `convex.config.ts` installs the Better Auth component with `app.use(betterAuth)`. The component owns its tables, so none are added to `schema.ts`.
- `auth.config.ts` trusts the component's JWTs through `getAuthConfigProvider()`. It reads no environment variable.
- `auth.ts` builds `createAuth(ctx)`: the component's database adapter, email and password with `requireEmailVerification`, the verification mail that logs the link, and the `convex` plugin. The plugin's `definePayload` writes `email`, `email_verified` and `name` into the JWT.
- `http.ts` serves the Better Auth routes with `authComponent.registerRoutes(http, createAuth)`; they live on the deployment's `.convex.site` host.
- `lib/identity.ts` has `verifiedIdentityFrom`, a pure function over a Convex `UserIdentity`, and `requireVerifiedIdentity(ctx)`, which feeds it `ctx.auth.getUserIdentity()`. `verifiedIdentityFrom` is the only code that reads `emailVerified`. It throws `UNAUTHENTICATED` for no identity, for `emailVerified` not `true` and for no `email`, and returns the email lowercased with `name ?? null`.
- `lib/errors.ts` has `appError(code, message)`, which returns a `ConvexError({ code, message })`. Only `UNAUTHENTICATED` is defined so far.
- `tests/identity.test.ts` covers `verifiedIdentityFrom` with plain Vitest and object literals; it loads no component and no `convexTest`.
- Web app, `lib/auth/auth-server.ts`: `convexBetterAuthReactStart({ convexUrl, convexSiteUrl })` from `@convex-dev/better-auth/react-start` exports `handler` and `getToken`. `handler` forwards each request with the browser's headers to `convexSiteUrl` and returns Convex's response unchanged, `Set-Cookie` included. `getToken` forwards the request cookies to `<convexSiteUrl>/api/auth/convex/token`.
- `routes/api/auth/$.ts` sends the five HTTP methods to `handler`.
- `lib/auth/get-auth-session.ts` is a server function returning `{ token }`, `null` when signed out. `routes/__root.tsx` calls it in `beforeLoad`, sets the token on the server Convex client, and returns `isAuthenticated`.
- `lib/auth/auth-client.ts` uses `convexClient()` from `@convex-dev/better-auth/client/plugins`. `RootDocument` wraps the app in `ConvexBetterAuthProvider` with `initialToken` from the route context, which gives the browser Convex client its auth token.
- `router.tsx` creates the `ConvexQueryClient` with `expectAuth: true`.
- The sign-up form tells the user to check their email, and stays on the page. The sign-in form shows the server message on any failure, including the `403` for an unverified email.

## Setup

Set these once on the Convex deployment, from `packages/convex-api`. They live on the deployment, never in a dotenv file:

```sh
bunx convex env set SITE_URL http://localhost:3004
bunx convex env set BETTER_AUTH_SECRET "$(openssl rand -base64 32)"
```

`bunx convex dev --once` creates or reuses an anonymous local deployment and regenerates `convex/_generated/`; run `bun run dev:convex:setup` first on a machine that has none. The web app reads two variables from `apps/fullstack-fn-and-convex/.env.local` (git-ignored): `VITE_CONVEX_URL` (the `.convex.cloud` host) and `VITE_CONVEX_SITE_URL` (the `.convex.site` host). Copy both from the output of `bunx convex dev --once`. After editing the app's `.env.schema`, run `bun run env:generate` in that app and commit the result.

## Decisions

- **The verification link goes to the Convex logs:** no mail provider exists and the only users are the owner's team. _Rejected:_ a mail provider (cost and setup for no reader). _Reopen when:_ the first user outside the owner's team signs up.
- **Auth lives inside Convex, not in the web Worker:** one deployment holds the data and the sessions, with no Postgres and no hand-made JWT. _Rejected:_ Postgres plus a custom JWT (two stores and a token handoff). _Reopen when:_ a second service needs sessions.
- **`verifiedIdentityFrom` reads only `emailVerified`:** one reader means one place to change if the claim moves, and a missing claim fails closed. _Rejected:_ reading the `email_verified` claim name in each function. _Reopen when:_ a second identity provider issues tokens without that claim.

## Gotchas

- **`SITE_URL` unset on the deployment:** sign-up fails with a Better Auth base URL error. Run the `convex env set SITE_URL` command above.
- **`email_verified` versus `emailVerified`:** the JWT claim is snake case (`email_verified`, written only in `definePayload`); Convex exposes it as `identity.emailVerified`. Code reads only the camel-case field, through `verifiedIdentityFrom`.
- **Not yet checked end to end:** that a token issued by the component carries `emailVerified` once a user signs in has not been observed on a live deployment. The guard depends on it.
