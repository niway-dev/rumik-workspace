# 02 — Better Auth inside Convex, verified email only

Priority `P0` · Depends on `01` · Branch `feat/auth-in-convex` · Spec layer 0

## Problem

The spec puts Better Auth inside Convex (spec "Layers" table row 0, line 64, and §11 "Repository
state", lines 604-606) so a workspace needs no
Postgres and Convex functions see a verified identity. Today auth runs in the web Worker on
Postgres and hands Convex a custom JWT.

Verified on `92f921b`:

- `apps/fullstack-fn-and-convex/src/lib/auth/auth-server.ts:26-51` builds `betterAuth({...baseConfig})`
  with a `jwt` plugin (issuer `BETTER_AUTH_URL`, audience `convex`); `baseConfig` comes from
  `@rumik/infra-auth` (`packages/infra-auth/src/config/base-config.ts:7-10`, `drizzleAdapter`, `"pg"`).
- `packages/convex-api/convex/auth.config.ts:3-13` trusts that JWT as a `customJwt` provider;
  `convex.config.ts:3` is a bare `defineApp()`.
- `src/routes/__root.tsx:54-55` calls `getAuthSession()`; `:87-100` (`useEffect`) feeds
  `/api/auth/token` to `convexClient.setAuth`; `:103` wraps the tree in `ConvexProvider`; `:111-115`
  renders `Header` with `session?.user?.name` and `.email`.
- `src/routes/api/auth/$.ts:4-24` forwards every method to `auth.handler`.
- `src/lib/auth/auth-client.ts:1-9` uses `createAuthClient` with `jwtClient`.
- `src/server-functions/*.ts` and `src/hooks/use-todos.ts` read Todos from Postgres through
  `@rumik/infra-db`; they need the Postgres session, so they go with it.
- `.env.schema` keys: `DATABASE_URL` (:15), `BETTER_AUTH_SECRET` (:18), `BETTER_AUTH_URL` (:22),
  `VITE_CONVEX_URL` (:26, with `# @public @type=url` above it at :25), `JWT_PRIVATE_JWK` (:30),
  `JWT_KID` (:33). `src/env/client.ts:5` exposes only `VITE_CONVEX_URL`; `src/env/server.ts`
  re-exports `ENV`.
- `src/lib/auth/types.ts:3-6` defines `AuthSession` as `{ session: Session; user: User }`. It is
  imported by `src/components/header.tsx:6` (prop types at :51-52), `src/components/user-menu.tsx:14`
  (:17-18), `src/routes/__root.tsx:16` (:22) and `get-auth-session.ts:4`. `user-menu.tsx:13` imports
  `useSignOut` from `src/hooks/use-session.ts`, which calls `authClient.getSession()` (:19).
- `@convex-dev/better-auth@0.13.1` exports `.`, `./plugins`, `./client/plugins`, `./react`,
  `./react-start`, `./convex.config`, `./auth-config` and `./test`; its peer range for
  `better-auth` is `>=1.7.25 <1.8.0`, and the root catalog pins `1.7.29`.

## Scope

In scope:

- The Better Auth component in `packages/convex-api`, email and password, sign-in refused until
  the email is verified, the verification link printed to the Convex logs.
- The web app signs up, verifies, signs in and out through the component.
- Deleting the web app's Postgres Todo path (server functions, `use-todos`, its part of the
  todos page) and its `.env.schema` keys for Postgres and the old JWT.
- `convex-test` set up for `packages/convex-api`.
- `docs/features/auth.md`.

Out of scope:

- Deleting `packages/infra-auth` and `packages/infra-db` and the other references (issue 03).
- The Convex Todo functions (`todos.ts`, `categories.ts`) and their hooks: they stay until issue 07.
- A mail provider, social sign-in, password reset UI, the desktop (issue 19).

## Design

| Action | Path                                                            | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------ | --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify | `packages/convex-api/package.json`                              | Add `@convex-dev/better-auth` `0.13.1` (exact) and `better-auth` `catalog:` to `dependencies`; add `convex-test` `0.0.76`, `@edge-runtime/vm` `5.0.0` to `devDependencies`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Modify | `packages/convex-api/convex/convex.config.ts`                   | `import betterAuth from "@convex-dev/better-auth/convex.config"`, and `app.use(betterAuth)` after `const app = defineApp()` (:3)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Modify | `packages/convex-api/convex/auth.config.ts`                     | `providers: [getAuthConfigProvider()]` from `@convex-dev/better-auth/auth-config`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Create | `packages/convex-api/convex/auth.ts`                            | `authComponent`, `createAuth`, `getCurrentUser` (contract below)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Create | `packages/convex-api/convex/http.ts`                            | `httpRouter()`, `authComponent.registerRoutes(http, createAuth)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Create | `packages/convex-api/convex/lib/errors.ts`                      | `appError(code, message)` returning `ConvexError({ code, message })`; code `UNAUTHENTICATED` only (issue 07 adds the rest)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Create | `packages/convex-api/convex/lib/identity.ts`                    | `verifiedIdentityFrom`, `requireVerifiedIdentity`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Modify | `packages/convex-api/vitest.config.ts`                          | `environment: "edge-runtime"`, `server: { deps: { inline: ["convex-test"] } }`. Nothing else: `@convex-dev/better-auth` joins `inline` only when a test imports `@convex-dev/better-auth/test`, which issue 19's `desktopAuth` test does, so issue 19 adds it (and `env.SITE_URL`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Create | `packages/convex-api/tests/identity.test.ts`                    | Tests below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Modify | `packages/convex-api/convex/_generated/*`                       | Regenerated (overview invariant "Generated Convex code is committed")                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Modify | `apps/fullstack-fn-and-convex/src/lib/auth/auth-server.ts`      | Replace the whole file (:1-51) with `export const { handler, getToken, fetchAuthQuery } = convexBetterAuthReactStart({ convexUrl: env.VITE_CONVEX_URL, convexSiteUrl: env.VITE_CONVEX_SITE_URL })`, `env` from `@/env/server`. Drop the `staticJwk` block, the `jwt` plugin, `tanstackStartCookies()` (`:3`, `:30`) and `@rumik/infra-auth`. Cookies: `convexBetterAuthReactStart` replaces `tanstackStartCookies`. The web app no longer holds a `betterAuth` instance, so nothing there sets cookies. `handler` proxies the request, with the browser's headers, to `convexSiteUrl` and returns Convex's response unchanged (`fetch(..., { redirect: "manual" })`, `Set-Cookie` included; package `src/react-start/index.ts` `handler`). `getToken` forwards the request's cookies (`getRequestHeaders()`) to `${convexSiteUrl}/api/auth/convex/token`                                          |
| Modify | `apps/fullstack-fn-and-convex/src/lib/auth/auth-client.ts`      | `createAuthClient({ plugins: [convexClient()] })` with `convexClient` from `@convex-dev/better-auth/client/plugins`; keep `fetchOptions: { credentials: "include" }`; drop `jwtClient`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Modify | `apps/fullstack-fn-and-convex/src/lib/auth/get-auth-session.ts` | A server function returning `{ token: string \| null }`: `(await getToken()) ?? null` (`getToken` returns `string \| undefined`). Delete `auth`, `AuthSession` and the session body                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Modify | `apps/fullstack-fn-and-convex/src/routes/api/auth/$.ts`         | Replace `auth.handler(request)` with `handler(request)` at :8,:11,:14,:17,:20; import `handler` instead of `auth` (:1)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Modify | `apps/fullstack-fn-and-convex/src/routes/__root.tsx`            | (1) `beforeLoad` (:54-60): `const { token } = await getAuthSession();` return `{ isAuthenticated: token !== null }` and, when `token` is set, `context.convexQueryClient.serverHttpClient?.setAuth(token)`. (2) Remove `session` from `RouterAppContext` (:22) and the import at :16. (3) Delete the `useEffect` (:87-100) and the unused `useEffect` import (:4). (4) Replace `ConvexProvider` (:5, :103, :126) with `ConvexBetterAuthProvider` from `@convex-dev/better-auth/react`, props `client={convexQueryClient.convexClient}`, `authClient={authClient}`, `initialToken={token}` (read `token` from `Route.useRouteContext()`, so `beforeLoad` also returns `token`). (5) In `RootDocument` call `const { session } = useSession()` (`@/hooks/use-session`) and keep `session?.user?.name ?? ""` / `.email` in the `Header` props at :113-114; the context no longer carries the session |
| Modify | `apps/fullstack-fn-and-convex/src/router.tsx`                   | :11 `new ConvexQueryClient(env.VITE_CONVEX_URL, { expectAuth: true })` (`expectAuth` is a `ConvexReactClientOptions` field, convex `browser/sync/client.d.ts:93`, and `ConvexQueryClientOptions` extends it); delete `session: null` at :24. `src/lib/query-client.ts` is unchanged: it receives the instance                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Modify | `apps/fullstack-fn-and-convex/src/lib/auth/types.ts`            | Keep the file so `header.tsx` and `user-menu.tsx` need no edit: `import type { authClient } from "./auth-client"; export type AuthSession = typeof authClient.$Infer.Session;` (still `{ session, user }`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Modify | `src/components/sign-up-form.tsx`                               | In the `onSuccess` callback (`:38-41`, now `toast.success("Sign up successful")` at `:40`) show "Check your email for a verification link" and stay on the page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Modify | `src/components/sign-in-form.tsx`                               | In the `onError` callback (`:40-42`, `toast.error(...)` at `:41`) show the server message when sign-in fails with status `403` (unverified email)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Delete | `src/server-functions/` (5 files), `src/hooks/use-todos.ts`     | Postgres path. `header.tsx`, `user-menu.tsx` and `use-session.ts` are not edited                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Modify | `src/routes/_authenticated/todos/index.tsx`                     | Delete: the `@/hooks/use-todos` import (:35-41); `DEFAULT_PAGE_SIZE` (:247; grep shows its only uses are the loader at :252 and the Postgres column at :274, none in `ConvexTodosColumn`, so delete it); the `loader` (:251-252, it prefetches the Postgres list); the `<PostgresTodosColumn />` usage (:266); the whole `function PostgresTodosColumn` (:273-573, its heading `PostgreSQL Todos` is at :376). Keep `ConvexTodosColumn` (:575) on purpose: the screen must stay green until issue 07 deletes it; `CategoriesSection`, `CategorySelect` and `NO_CATEGORY`; then delete whatever `bun run lint` reports unused (pagination state, `Pencil`, table imports)                                                                                                                                                                                                                          |
| Modify | `apps/fullstack-fn-and-convex/.env.schema`, `src/env/client.ts` | Keep `VITE_CONVEX_URL` (:24-26) and delete the other five keys with their comment blocks (:14-22, :28-33). Add, copying the `VITE_CONVEX_URL` pattern: `# URL of the Convex deployment's HTTP actions (the .convex.site host) that serves Better Auth.` / `# @public @type=url` / `VITE_CONVEX_SITE_URL`. In `client.ts:5` add `VITE_CONVEX_SITE_URL: ENV.VITE_CONVEX_SITE_URL` to the exported object. Run `bun run env:generate`                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Modify | `apps/fullstack-fn-and-convex/src/env.generated.ts`             | Regenerated by `bun run env:generate` after the `.env.schema` edit; committed, never hand-edited                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Modify | `apps/fullstack-fn-and-convex/package.json`                     | Add `@convex-dev/better-auth` `0.13.1`; remove `@rumik/infra-auth`, `@rumik/infra-db`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Create | `docs/features/auth.md`                                         | Outline below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Contract (`packages/convex-api/convex/auth.ts`):

```ts
// First statement of auth.ts, as at the old `auth.config.ts:1`: `convex/tsconfig.json` loads no Node types,
// so `process.env.SITE_URL` needs this module-scoped declaration.
declare const process: { env: Record<string, string | undefined> };

import { createClient, type GenericCtx } from "@convex-dev/better-auth"; // package root export
import { convex } from "@convex-dev/better-auth/plugins";                // the Convex plugin
import { betterAuth } from "better-auth";
import { components } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import { query } from "./_generated/server";
import authConfig from "./auth.config";

export const authComponent = createClient<DataModel>(components.betterAuth);
export const createAuth = (ctx: GenericCtx<DataModel>, { optionsOnly } = { optionsOnly: false }) =>
  betterAuth({
    logger: { disabled: optionsOnly },
    baseURL: process.env.SITE_URL,
    trustedOrigins: [process.env.SITE_URL!],
    database: authComponent.adapter(ctx),
    emailAndPassword: { enabled: true, requireEmailVerification: true },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }) => {
        console.log(`[auth] verification link for ${user.email}: ${url}`);
      },
    },
    plugins: [convex({ authConfig, jwt: { definePayload: ({ user }) => ({
      email: user.email, email_verified: user.emailVerified, name: user.name }) } })],
  });
export const getCurrentUser = query({ args: {}, handler: (ctx) => authComponent.safeGetAuthUser(ctx) });
```

```ts
// convex/lib/identity.ts
export type VerifiedIdentity = { tokenIdentifier: string; email: string; name: string | null };
/** Pure. Throws appError("UNAUTHENTICATED", "Sign in with a verified email") when identity is null
 *  or identity.emailVerified !== true or identity.email is absent; returns the email lowercased, name ?? null. */
export function verifiedIdentityFrom(identity: UserIdentity | null): VerifiedIdentity;
/** verifiedIdentityFrom(await ctx.auth.getUserIdentity()) */
import type { Auth, UserIdentity } from "convex/server"; // Convex's own ctx.auth type (convex src/server/index.ts:55); issue 07's guard object is `Access`
export async function requireVerifiedIdentity(ctx: { auth: Auth }): Promise<VerifiedIdentity>;
```

The claim and the field are the same value under two names: `definePayload` writes the JWT claim
`email_verified` (snake case), and Convex exposes it as `identity.emailVerified` (camel case), per the
`UserIdentity` doc in convex `src/server/authentication.ts:164-167` ("JWT claim: `email_verified`").
Code reads only `identity.emailVerified`; the JWT claim name appears only in `definePayload`.
`email` is returned lowercased. The new `auth.config.ts` reads no `process.env`, so it drops its
`declare const process` line; `auth.ts` declares its own (a `declare const` in a module is
module-scoped). `getCurrentUser` is the only new public function; it is
identity-only and goes on the allowlist in issue 07b.

Deployment variables on the Convex deployment (set once, never in a dotenv file, run in
`packages/convex-api`): `bunx convex env set SITE_URL http://localhost:3004` and
`bunx convex env set BETTER_AUTH_SECRET "$(openssl rand -base64 32)"`. App variables in
`apps/fullstack-fn-and-convex/.env.local` (git-ignored): `VITE_CONVEX_URL` and
`VITE_CONVEX_SITE_URL` (issue 03 adds it to `pr-validation.yml`; `pr-validation.yml` and `pr-integration.yml` are `workflow_dispatch` only, and `deploy-production.yml` runs only on a push to the `production` branch, which no PR in this stack makes, so no CI run breaks between the two PRs), both read from the deployment (`bunx convex dev --once` prints them); the builder
copies the printed values into `.env.local` and never pastes them into commits, the PR, logs or reports.
`env:generate` and `env:check` read only `.env.schema` and need no value. AC2 and AC3 need no deployment; the generated code step, AC4 and the
Stop rule about `emailVerified` do. If no deployment is reachable, the builder stops and reports
`blocked` (overview invariant) after finishing every edit that needs none.

`docs/features/auth.md` outline (cs-document-feature format, `docs/features/ci-and-release.md` is the
model): `# Auth`; `## What it does` (verified-email sign-in, who can see the user); `## How it works`
(the component in `convex.config.ts`, `createAuth`, the HTTP routes in `http.ts`, the web
`handler`/`getToken`/`ConvexBetterAuthProvider` chain, `verifiedIdentityFrom` as the only reader of
`emailVerified`); `## Setup` (the four variables above and `bun run env:generate`); `## Decisions`
(one bullet each: verification link to the logs, with _Rejected:_ a mail provider and _Reopen when:_
the first user outside the owner's team; auth inside Convex rather than the web Worker, _Rejected:_
Postgres plus JWT, _Reopen when:_ a second service needs sessions; `verifiedIdentityFrom` reads only
`emailVerified`); `## Gotchas` (the `SITE_URL` error; `email_verified` claim vs `emailVerified`).

Tests: `verifiedIdentityFrom` is pure, so `tests/identity.test.ts` uses plain Vitest and loads no
component and no `convexTest`. The Better Auth package does ship a test helper: `register(t, name =
"betterAuth")` from `@convex-dev/better-auth/test` (its `src/test.ts:21`; it calls
`t.registerComponent`), used as `const t = convexTest(schema, modules); register(t);`. Issue 07's
tests call it only if a function under test reaches `components.betterAuth`; with
`t.withIdentity({ ... })` they otherwise skip the component. Issue 19 is the first to import
`@convex-dev/better-auth/test`, and adds the matching `inline` entry.

Minimal `UserIdentity` literal for the tests: `{ tokenIdentifier: "t|u1", subject: "u1", issuer:
"https://x.convex.site", email: "A@X.io", emailVerified: true, name: "Ann" }`.

| Edge case                                          | Expected behavior                                                                          |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Sign-in before verifying                           | Better Auth answers `403`; the form shows the message; no token                            |
| Verification link opened twice                     | Second open is a no-op redirect; still one verified user                                   |
| Identity present, `emailVerified` false or missing | `verifiedIdentityFrom` throws `UNAUTHENTICATED`                                            |
| Identity with `emailVerified: true` but no `email` | `verifiedIdentityFrom` throws `UNAUTHENTICATED`                                            |
| Email with uppercase letters                       | Stored as typed by Better Auth; `verifiedIdentityFrom` returns it lowercased               |
| `SITE_URL` unset on the deployment                 | Sign-up fails with a Better Auth base URL error; `docs/features/auth.md` names the command |

Decisions: verification link to the logs, no provider (overview decision); the web Postgres
Todo path is deleted, not ported (it depended on the Postgres session).

## Acceptance criteria

- [ ] **AC1** (mechanical) No file under `apps/fullstack-fn-and-convex/src` imports `@rumik/infra-auth`,
      `@rumik/infra-db` or `better-auth/plugins` — `grep -rn "infra-auth\|infra-db\|better-auth/plugins" apps/fullstack-fn-and-convex/src` prints nothing.
- [ ] **AC2** (mechanical) `.env.schema` declares exactly `VITE_CONVEX_URL` and `VITE_CONVEX_SITE_URL`
      and `bun run env:check` passes.
- [ ] **AC3** (judgment) `verifiedIdentityFrom` throws a `ConvexError` whose `data.code` is
      `UNAUTHENTICATED` for `null`, for `emailVerified: false`, for a missing `emailVerified` and for a missing `email` (even with
      `emailVerified: true`), and
      returns the lowercased email when verified — tests `verifiedIdentityFrom refuses missing and
unverified identities` and `verifiedIdentityFrom lowercases the email` in
      `packages/convex-api/tests/identity.test.ts` (plain Vitest; identities are object literals).
- [ ] **AC4** (judgment) Outcome O3: sign up at `localhost:3004/auth/signup`, sign-in is refused, the
      link from the Convex logs verifies the email, and the header then shows the email; sign-out
      returns to `/auth/login`. Recorded with `cs-capture-evidence` in the PR.

## Verification

```sh
bun install
bun run --cwd packages/convex-api test -- identity   # needs no deployment; must pass first
cd packages/convex-api && CONVEX_AGENT_MODE=anonymous bunx convex dev --once && cd -
bun run --cwd packages/convex-api test
bun run --cwd apps/fullstack-fn-and-convex env:generate
bun run format
bun run verify
```

The identity test needs no deployment and must pass before a deployment block is reported.

Commit `bun.lock` with the new dependencies.

Before the change `tests/identity.test.ts` fails to import `../convex/lib/identity`; the AC1 grep
prints the five server functions and `auth-server.ts`.

## Stop and escalate if

- The identity from a component-issued token has no `emailVerified` field after sign-in (log
  `await ctx.auth.getUserIdentity()` in `getCurrentUser` once to check). The plan's guard depends on it.
- `convex dev --once` fails (overview invariant: report blocked).
- `convexBetterAuthReactStart` in `0.13.1` does not accept `{ convexUrl, convexSiteUrl }`.
- The browser does not store the auth cookie set through the `localhost:3004` proxy (sign-in succeeds
  but the next request is unauthenticated).
- A Better Auth table must be added to the app schema by hand (the component owns its tables).
