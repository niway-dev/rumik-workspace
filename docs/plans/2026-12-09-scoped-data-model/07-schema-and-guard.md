# 07 — Convex schema and the guard

Priority `P0` · Depends on `01`, `02` (stacked on 06) · Branch `feat/schema-and-guard` · Spec layer 2

## Problem

Every later function must reach data only through a guard that computes the caller's readable scopes (spec §2, AC2); today every public
function reads tables directly. The coverage test and the allowlist are issue 07b.

Verified on `92f921b`:

- `packages/convex-api/convex/schema.ts:4-14` defines only `categories` and `todos`.
- Public functions without any check: `categories.ts` `list:11`, `create:27`, `update:46`, `remove:70`; `todos.ts` `list:12`,
  `create:27`, `update:45`, `remove:72` (outcome O1 baseline 8).
- `packages/convex-api/package.json`: no `check-types` script; the only dependency is `convex` (issue 02 adds the auth ones).
  `convex/tsconfig.json` includes `./**/*`, excludes `./_generated`.
- `convex-helpers@0.1.139` exports `customQuery`, `customMutation`, `customCtx` (`server/customFunctions`) and `wrapDatabaseReader`,
  `wrapDatabaseWriter` (`server/rowLevelSecurity`, config `{ defaultPolicy: "deny" }`). Registered functions carry `isQuery`,
  `isMutation`, `isAction`, `isPublic`, `isInternal`.
- Web: `src/hooks/use-convex-todos.ts`, `src/hooks/use-categories.ts`, the route `src/routes/_authenticated/todos/index.tsx` (their
  only importer), links to `/todos` at `src/routes/index.tsx:145,263`, and `src/routeTree.gen.ts` (`/todos` at `:16`, `:61`, `:76`,
  `:127` among others). Issue 04 already deleted `header.tsx` and `user-menu.tsx` (the header link is gone).

## Scope

In scope:

- Every layer 2 table with its indexes; the policy; the guard and identity wrappers; the error codes; `check-types` for
  `packages/convex-api`.
- Deleting the Todo starter from Convex and the web app (replacing the schema breaks `todos.ts`); issue 03 rewrites
  `features/convex/index.mdx`.

Out of scope: coverage test, allowlist, architecture bullets (07b); guarded functions (08–09); issue and sync tables (11, 14).

## Design

| Action  | Path                                                                                                   | Change                                                                                                                                                                                                                                                                                                                                                                                      |
| ------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify  | `packages/convex-api/package.json`                                                                     | Add `convex-helpers` `0.1.139`, `@rumik/domain` `workspace:*`; script `"check-types": "tsc --noEmit -p convex"`                                                                                                                                                                                                                                                                             |
| Replace | `packages/convex-api/convex/schema.ts`                                                                 | Tables below                                                                                                                                                                                                                                                                                                                                                                                |
| Create  | `convex/lib/validators.ts`                                                                             | Shapes below                                                                                                                                                                                                                                                                                                                                                                                |
| Modify  | `convex/lib/errors.ts`                                                                                 | All codes (contract)                                                                                                                                                                                                                                                                                                                                                                        |
| Create  | `convex/lib/policy.ts`, `convex/lib/guard.ts`                                                          | Contract                                                                                                                                                                                                                                                                                                                                                                                    |
| Delete  | `convex/todos.ts`, `convex/categories.ts`                                                              | Todo starter                                                                                                                                                                                                                                                                                                                                                                                |
| Modify  | `convex/_generated/*`                                                                                  | Regenerated (overview invariant)                                                                                                                                                                                                                                                                                                                                                            |
| Create  | `tests/guard.test.ts`, `tests/helpers.ts`                                                              | Tests below                                                                                                                                                                                                                                                                                                                                                                                 |
| Delete  | web `src/hooks/use-convex-todos.ts`, `src/hooks/use-categories.ts`, `src/routes/_authenticated/todos/` | Todo starter                                                                                                                                                                                                                                                                                                                                                                                |
| Modify  | web `src/routeTree.gen.ts`                                                                             | Regenerate and commit: run `VITE_CONVEX_URL=https://placeholder.convex.cloud VITE_CONVEX_SITE_URL=https://placeholder.convex.site bun run --cwd apps/fullstack-fn-and-convex build` (the overview's build without a deployment; the `tanstackStart()` plugin rewrites it; `tsc -b` in `verify` fails on a stale one). After it, `grep -n todos src/routeTree.gen.ts` prints nothing         |
| Modify  | web `src/routes/index.tsx:145,263`                                                                     | Links go to `/` (signed in; the link at `:145` is `<Link to="/todos">` today) or `/auth/signup`; replace the copy at `:260` ("Head to the dashboard to manage your todos.") with "Head to your workspace." and the signed-out copy at `:261` ("Sign up and explore the Todo CRUD example to see server functions in action.") with "Sign up to start a workspace or accept an invitation."  |
| Modify  | web `src/routes/__root.tsx:49`                                                                         | The stale comment says the login page redirects "to /todos"; change it to "to /"                                                                                                                                                                                                                                                                                                            |
| Modify  | web `src/routes/auth/login.tsx:59`, `src/routes/auth/signup.tsx:37`                                    | `redirect({ to: "/todos" })` becomes `redirect({ to: "/" })`; replace the `CardDescription` at `login.tsx:38` ("Sign in to manage your todos.") with "Sign in to your workspace." and the one at `signup.tsx:48` ("Start tracking your todos in a minute.") with "Create an account to start or join a workspace.". Issue 10 changes the target to `/w/$slug`; this issue owns the `/` edit |

Schema (every table has `workspaceId: v.string()`; in `workspaces` it equals the row's own `id`; `rootFields` = `id`, `workspaceId`,
`scopeKey`, `rev: v.number()`, `createdAt`, `updatedAt`, `archivedAt?`, `createdBy: actorValidator`):

| Table                | Fields beyond `workspaceId`                                                                                                                                                                               | Indexes                                                                                                             |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `workspaces`         | root (`scopeKey` `ws`, `workspaceId` = `id`), `name`, `slug`, `issuePrefix`, `previousPrefixes: string[]`, `timezone`                                                                                     | `by_logical_id [id]`, `by_slug [slug]`                                                                              |
| `issueCounters`      | `next: number`                                                                                                                                                                                            | `by_ws [workspaceId]`                                                                                               |
| `scopeSequences`     | `scopeKey`, `lastSeq: number` (the last `seq` issued in that scope; the first operation gets `1`)                                                                                                         | `by_ws_scope [workspaceId, scopeKey]`                                                                               |
| `members`            | root (`scopeKey` `ws`), `userId`, `email`, `role: owner\|admin\|member`, `status: active\|suspended\|removed`, `accessVersion: number`, `displayName`                                                     | `by_logical_id [id]`, `by_ws_user [workspaceId, userId]`, `by_user [userId]`, `by_ws_status [workspaceId, status]`  |
| `teams`              | root (`ws`), `name`, `key`, `timezone?`, `parentTeamId?`, `defaultStatusId?`                                                                                                                              | `by_logical_id [id]`, `by_ws_key [workspaceId, key]`                                                                |
| `teamMembers`        | root (`team:<teamId>`), `teamId`, `memberId`, `role: lead\|member`; `archivedAt?` (from `rootFields`) is how a member leaves a team                                                                       | `by_logical_id [id]`, `by_ws_team_member [workspaceId, teamId, memberId]`, `by_ws_member [workspaceId, memberId]`   |
| `teamJoinRequests`   | `id`, `teamId`, `memberId`, `message?`, `status: pending\|approved\|declined`, `decidedBy?`, `createdAt`, `decidedAt?`                                                                                    | `by_logical_id [id]`, `by_ws_team_status [workspaceId, teamId, status]`, `by_ws_member [workspaceId, memberId]`     |
| `invitations`        | `id`, `email`, `role`, `teamIds: string[]`, `tokenHash`, `invitedBy`, `expiresAt`, `acceptedAt?`, `revokedAt?`, `createdAt`                                                                               | `by_logical_id [id]`, `by_token_hash [tokenHash]`, `by_ws_email [workspaceId, email]`                               |
| `externalIdentities` | root (`ws`), `memberId`, `provider`, `externalUserId`, `login`                                                                                                                                            | `by_logical_id [id]`, `by_ws_member [workspaceId, memberId]`, `by_provider_external [provider, externalUserId]`     |
| `operations`         | `operationId`, `scopeKey`, `seq`, `kind`, `fromScopeKey?`, `rootKind`, `rootId`, `rootRev?: number`, `entityKind`, `entityId`, `patch: v.any()`, `actor`, `onBehalfOf?`, `source`, `ruleId?`, `createdAt` | `by_operation_id [operationId]`, `by_ws_scope_seq [workspaceId, scopeKey, seq]`, `by_ws_root [workspaceId, rootId]` |

Operations everywhere: a synced root row is never deleted; archiving sets `archivedAt` and clients filter it. A mutation that inserts,
patches or archives a root writes exactly one operation for it through `appendOperation`: insert `create` (patch = the full logical
row), patch `update` (changed fields), archive `archive` (patch `{ archivedAt }`), scope move `exit` plus `enter` (issue 14); kinds are
`OPERATION_KINDS` (issue 01). `workspaces` is a root like the others, except (overview, "Synced-root exception") its insert writes no
`create` operation: no cursor exists before the row, so clients get it from the `ws` bootstrap; later patches write `update`
operations; issue 08's `createWorkspace` inserts it through its raw `ctx.db` (the guarded insert always throws). Clearing an optional field (unarchiving, dropping `decidedAt`) is `ctx.db.patch(id, { archivedAt: undefined })`, which
removes the field; never patch `null`, `v.optional(v.number())` rejects it.

`userId` is the identity's `tokenIdentifier`. Invariant: a (workspace, user) pair has at most one member row whose `status` is not
`removed` (issue 09 enforces it on re-invite). Logical ids come from `newLogicalId()`; `_id` is never stored in another row.

Contract:

```ts
// Imports. errors.ts: `ConvexError`, `Value` from "convex/values". guard.ts, policy.ts: `QueryCtx`,
// `MutationCtx`, `DatabaseReader`, `DatabaseWriter` from "../_generated/server"; `Doc`, `DataModel`,
// `TableNames` from "../_generated/dataModel"; `Actor`, `OperationSource`, `OperationKind`,
// `newLogicalId`, `parseScopeKey` from "@rumik/domain/scope"; `VerifiedIdentity`,
// `requireVerifiedIdentity` from "./identity" (issue 02); convex-helpers as named below.
// lib/validators.ts (mirrors issue 01; Convex cannot express the `team:${string}` template type)
export const actorValidator = v.union(
  v.object({ kind: v.literal("member"), id: v.string() }),
  v.object({ kind: v.literal("agent"), id: v.string() }),
  v.object({ kind: v.literal("integration"), id: v.literal("github") }),
  v.object({ kind: v.literal("system"), id: v.literal("system") }),
);
export const scopeKeyValidator = v.string(); // `appendOperation` and the insert paths check it with parseScopeKey
// roleValidator, memberStatusValidator: v.union of the literals in the members row below
export const rootFields = { id: v.string(), workspaceId: v.string(), scopeKey: scopeKeyValidator, rev: v.number(),
  createdAt: v.number(), updatedAt: v.number(), archivedAt: v.optional(v.number()), createdBy: actorValidator };
type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never; type Assert<T extends true> = T;
export type ActorMatchesDomain = Assert<Equal<Actor, Infer<typeof actorValidator>>>; // drift fails `check-types`; exported, so no unused-variable lint

// lib/errors.ts
export const ERROR_CODES = ["UNAUTHENTICATED", "MEMBER_REVOKED", "FORBIDDEN", "NOT_FOUND", "CONFLICT",
  "ACCESS_LOST", "VALIDATION", "LAST_OWNER", "ALREADY_MEMBER", "INTERNAL"] as const; // INTERNAL: a broken invariant
export type ErrorCode = (typeof ERROR_CODES)[number];
export function appError(code: ErrorCode, message: string, extra?: Record<string, Value>): ConvexError<…>; // `appError` from issue 02

// lib/guard.ts
// `ctx.access` is this object (model code names it `access`); `ctx.auth` stays Convex's own
export type Access = { workspaceId: string; member: Doc<"members">; actor: Actor; // { kind: "member", id: member.id }
  accessVersion: number;
  readableScopes: ReadonlySet<string>;  // ws, user:<memberId>, team:<id> for own teams, every team if admin
  writableScopes: ReadonlySet<string>;  // ws, user:<memberId>, team:<id> for own teams only
  teamIds: ReadonlySet<string>; leadTeamIds: ReadonlySet<string>; // memberships only: an admin's or owner's `teamIds` hold just the teams they belong to, while `readableScopes` holds every team scope of the workspace
  isOwner: boolean; isAdmin: boolean };  // isAdmin is true for owners too
export async function computeAuth(db: DatabaseReader, identity: VerifiedIdentity, workspaceId: string): Promise<Access>;
/** Builds `{ access, db, sys }` for one call: `computeAuth`, then the wrapped `db` and `sys.db`. Called by
 *  `guardedQuery`/`guardedMutation` and by issue 14's AC5 test inside `t.run(async (ctx) => { const g =
 *  await buildGuardedCtx(ctx, identity, wsId); ... })`. A mutation ctx gives the wrapped writer and the
 *  full `Sys`; a query ctx gives the wrapped reader and `{ db }`. The mode is `"insert" in ctx.db`. */
export async function buildGuardedCtx(ctx: MutationCtx, identity: VerifiedIdentity, workspaceId: string):
  Promise<{ access: Access; db: GenericDatabaseWriter<DataModel>; sys: Sys }>;
export async function buildGuardedCtx(ctx: QueryCtx, identity: VerifiedIdentity, workspaceId: string):
  Promise<{ access: Access; db: GenericDatabaseReader<DataModel>; sys: { db: GenericDatabaseReader<DataModel> } }>;
// Wrappers (convex-helpers 0.1.139, `server/customFunctions.d.ts:53-72`: a `Customization` is `{ args,
// input(ctx, args, extra) => { ctx, args } }`). Each marks its function `__rumikGuard` (checked by 07b).
const forWs = { args: { workspaceId: v.string() } };  // added to every guarded function's client args
const rawGuardedQuery = customQuery(query, { ...forWs, input: async (ctx, { workspaceId }) => ({
  ctx: await buildGuardedCtx(ctx, await requireVerifiedIdentity(ctx), workspaceId), args: {} }) });
const rawGuardedMutation = customMutation(mutation, { ...forWs, input: async (ctx, { workspaceId }) => ({
  ctx: await buildGuardedCtx(ctx, await requireVerifiedIdentity(ctx), workspaceId), args: {} }) });
const rawIdentityQuery = customQuery(query, { args: {}, input: async (ctx) => ({
  ctx: { ...ctx, identity: await requireVerifiedIdentity(ctx) }, args: {} }) });
const rawIdentityMutation = customMutation(mutation, { args: {}, input: async (ctx) => ({
  ctx: { ...ctx, identity: await requireVerifiedIdentity(ctx) }, args: {} }) });
const mark = <F extends (...a: any[]) => object>(raw: F, kind: "workspace" | "identity"): F =>
  ((...a: Parameters<F>) => Object.assign(raw(...a), { __rumikGuard: kind })) as F;
export const guardedQuery = mark(rawGuardedQuery, "workspace");       // ctx { access, db (wrapped reader), sys: { db } }
export const guardedMutation = mark(rawGuardedMutation, "workspace"); // ctx { access, db (wrapped writer), sys: Sys }
export const identityQuery = mark(rawIdentityQuery, "identity");      // ctx { identity: VerifiedIdentity, db (raw) }; must be allowlisted (issue 07b)
export const identityMutation = mark(rawIdentityMutation, "identity");
export function canRead(a: Access, scopeKey: string): boolean;  // a.readableScopes.has(scopeKey) (lib/policy.ts)
export function canWrite(a: Access, scopeKey: string): boolean; // a.writableScopes.has(scopeKey) (lib/policy.ts)

type Sys = {
  db: GenericDatabaseWriter<DataModel>; // wrapped: only serverOnly tables allowed, everything else denied
  appendOperation(op: Omit<OperationEnvelope, "actor" | "operationId" | "source"> &
    { operationId?: string; source?: OperationSource; rootRev?: number }): Promise<{ seq: number }>;
  allocateIssueNumber(): Promise<number>;   // reads `next` of the workspace's issueCounters row, writes next + 1, returns the old `next`; with no `issueCounters` row it throws `appError("INTERNAL", "Issue counter missing")`
  bumpAccessVersion(memberId: string): Promise<number>; // patches `members` via the raw ctx.db, NOT ctx.sys.db (a rule table the caller may not be allowed to write); patches `accessVersion + 1`, `rev + 1` and `updatedAt` (a synced root changed) and returns the new `accessVersion`; it writes no operation itself: every caller writes the `member update { accessVersion }` op in the same mutation (issue 08)
};
```

`computeAuth` order: workspace by `by_logical_id` (missing → `NOT_FOUND`); member by `by_ws_user` with `.filter((q) =>
q.neq(q.field("status"), "removed")).take(2)`: two rows break the invariant above and throw `appError("INTERNAL", "Two active member
rows")`; one row is the member, and `suspended` → `MEMBER_REVOKED`. With no such row, one more `by_ws_user` read with `.first()`: no
row at all → `FORBIDDEN`; only removed rows → `MEMBER_REVOKED`. Then `teamMembers` by `by_ws_member`, ignoring rows with `archivedAt`
set; for admins and owners, `readableScopes` also gets every team scope of the workspace, and `teamIds` stays memberships only.

`appendOperation` takes the next `seq` of `scopeSequences (workspaceId, scopeKey)`: it reads `lastSeq` (no row means `0`), writes
`lastSeq + 1` (creating the row with `lastSeq: 1`) and uses that number, sets `actor` from `access`, defaults `operationId` to
`newLogicalId()` and `source` to `"app"`; for kind `pointer` it also sets `patch.headRev = seq` after allocating (callers pass `patch:
{ child }` only; issue 16); stores the optional `rootRev` (the root's `rev` after the write; issue 11's idempotent `updateIssue` replay
returns it, issue 14 audits that every caller passes it), and throws `CONFLICT` if the `operationId` already exists. One call per
changed root (overview invariant). The `issueCounters` row is created by issue 08's `createWorkspace` with `next: 1`. `accessVersion`
(on `Access` and the member row) is returned by issue 14's `syncPull`/`syncHeads`, and clients compare it; `bumpAccessVersion`
increments it.

Handlers read `ctx.access.workspaceId`. In `buildGuardedCtx` (`const deny = { defaultPolicy: "deny" } as const`), after `const access =
await computeAuth(ctx.db, identity, workspaceId)`: a query ctx gets `db: wrapDatabaseReader(access, ctx.db, toRules(policy), deny)` and
`sys: { db: wrapDatabaseReader(access, ctx.db, serverOnlyRules(policy), deny) }`; a mutation ctx gets `db: wrapDatabaseWriter(access,
ctx.db, toRules(policy), deny)` and the full `Sys` over `wrapDatabaseWriter(access, ctx.db, serverOnlyRules(policy), deny)`.

The first argument of `wrapDatabase*` is the rules' `ctx`, so the rules receive `access`. `toRules(policy)` builds the `Rules` inside each guarded call, so a later mode can close over that call's raw `ctx.db` (issue 16 adds a `child` mode). A rule is `(ctx, doc) => Promise<boolean>` (`rowLevelSecurity.d.ts:1-9`):

`serverOnlyRules(policy)` is the inverse for `ctx.sys.db`: `{ read, insert, modify }` all return `true` for each `serverOnly` table and
no entry exists for any other table, so every other table is denied. The helpers, in `lib/policy.ts` (`Rules` from
`convex-helpers/server/rowLevelSecurity`, ctx type `Access`):

```ts
export function requireSameWorkspace(a: Access, row: { workspaceId: string }): void {
  if (row.workspaceId !== a.workspaceId) throw appError("FORBIDDEN", "Row belongs to another workspace");
}
export async function requireWrite(a: Access, row: { workspaceId: string; scopeKey: string }): Promise<true> {
  requireSameWorkspace(a, row);
  if (!canWrite(a, row.scopeKey)) throw appError("FORBIDDEN", "No write access to this scope");
  return true;
}
export function toRules(policy: Record<string, TablePolicy>): Rules<Access, DataModel> {
  const rules: Record<string, object> = {};
  for (const [table, p] of Object.entries(policy)) {
    if (p.mode === "serverOnly") continue;          // no entry: defaultPolicy "deny" applies
    rules[table] = p.mode === "scoped"
      ? { read: async (a, row) => row.workspaceId === a.workspaceId && canRead(a, row.scopeKey),
          insert: async (a, row) => requireWrite(a, row), modify: async (a, row) => requireWrite(a, row) }
      : { read: async (a, row) => row.workspaceId === a.workspaceId && p.read(a, row),
          insert: async (a, row) => (requireSameWorkspace(a, row), p.insert(a, row)),  // throws FORBIDDEN or returns true
          modify: async (a, row) => (requireSameWorkspace(a, row), p.modify(a, row)) };
  }
  return rules as Rules<Access, DataModel>;
}
```

A `workspaces` row has `workspaceId` equal to its `id`, so `requireSameWorkspace` covers it. Policy (`lib/policy.ts`, typed
`Record<TableNames, TablePolicy>` so a new table without a policy does not compile; unknown tables are denied by `defaultPolicy:
"deny"`):

```ts
type TablePolicy =
  | { mode: "scoped" }   // read: canRead(a, row.scopeKey); insert and modify: canWrite(a, row.scopeKey); all also need the same workspace. First used by `changesets` (issue 12)
  | { mode: "rule"; read(a: Access, row): boolean; insert(a: Access, row): true; modify(a: Access, row): true }
  | { mode: "serverOnly" };                             // no rule through ctx.db; reachable via ctx.sys.db
```

Denials (convex-helpers `dist/server/rowLevelSecurity.js:197-229`): a read rule returning `false` hides the row (`get` gives `null`, a
query drops it). An insert or modify rule returning `false` makes convex-helpers throw a bare `Error("insert access not allowed")` /
`Error("write access not allowed")`, which a client cannot tell from a bug. So those rules return `true` or throw
`appError("FORBIDDEN", …)` (`scoped` mode and `requireWrite` do the same). A table that reads by scope but has custom writes (issues
11, 14, 16) uses `rule` mode with `read: (a, row) => canRead(a, row.scopeKey)`. A `ctx.db` write to a `serverOnly` table throws the
bare `Error`: a programming error, not a business rule. Every rule also requires `row.workspaceId === a.workspaceId` (for `workspaces`,
`row.id`); `toRules` adds it.

| Table                                                                              | Mode       | read                                | insert                                                      | modify                                                                                                                                     |
| ---------------------------------------------------------------------------------- | ---------- | ----------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `workspaces`                                                                       | rule       | `row.id === a.workspaceId`          | always throws `FORBIDDEN`                                   | `a.isAdmin`, else throws                                                                                                                   |
| `members`                                                                          | rule       | `row.workspaceId === a.workspaceId` | `a.isAdmin`, else throws                                    | `a.isAdmin`, else throws                                                                                                                   |
| `teams`                                                                            | rule       | same workspace                      | `a.isAdmin`, else throws                                    | `a.isAdmin \|\| a.leadTeamIds.has(row.id)`, else throws                                                                                    |
| `teamMembers`                                                                      | rule       | `canRead(a, row.scopeKey)`          | `a.isAdmin \|\| a.leadTeamIds.has(row.teamId)`, else throws | `a.isAdmin \|\| a.leadTeamIds.has(row.teamId) \|\| row.memberId === a.member.id`, else throws (the last clause lets a member leave a team) |
| `externalIdentities`                                                               | rule       | same workspace                      | `row.memberId === a.member.id`, else throws                 | same as insert                                                                                                                             |
| `issueCounters`, `scopeSequences`, `teamJoinRequests`, `invitations`, `operations` | serverOnly | —                                   | —                                                           | —                                                                                                                                          |

The own-row clause of the `teamMembers` modify rule cannot see which fields change; only issue 08's leave-team mutation uses it, and it patches only `archivedAt`, `updatedAt` and `rev` (never `role`).

Member privacy: every guarded query that returns member rows maps them to an explicit shape without `email` and `userId`, except `listMembers` (admins). `members.email` and `members.userId` are readable through live guarded queries (the admin member list stays on
`listMembers`) but never leave the server through the bootstrap or the feed: issue 14 strips them, and issue 08's `create` and `update`
patches for `members` omit them. `externalIdentities` stay readable by the whole workspace: a provider login is not a secret.

Tests assert an error code: `await expect(promise).rejects.toMatchObject({ data: { code: "FORBIDDEN" } })`. `tests/helpers.ts`: `export
const modules = import.meta.glob("../convex/**/*.ts"); export const newTest = () => convexTest(schema, modules);` (convex-test 0.0.76
`dist/index.d.ts:267`; the glob includes `_generated/`, which convex-test uses to find the functions root). A test that reaches
`components.betterAuth` also calls `register(t)` from `@convex-dev/better-auth/test` (issue 02); these tests do not.

`tests/helpers.ts` also exports raw builders `insertWorkspace`, `insertMember`, `insertTeam`, `insertTeamMember` (`(t, overrides?) =>
Promise<row>`, inserting inside `t.run`). Each fills every required field; overrides win. Defaults (field → value; ids are UUIDv7
literals `01900000-0000-7000-8000-00000000000N`, `N` = 1 workspace, 2 member, 3 team, 4 teamMember):

| Field                                        | Default                                                                                                                             |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `workspaceId`, `scopeKey`                    | workspace id (`N` 1), `ws` (`team:<teamId>` for `teamMembers`)                                                                      |
| `rev`, `createdAt`, `updatedAt`, `createdBy` | `1`, `0`, `0`, `{ kind: "system", id: "system" }`                                                                                   |
| workspace                                    | `name` "W", `slug` "w", `issuePrefix` "RMK", `previousPrefixes` `[]`, `timezone` "UTC"                                              |
| member                                       | `userId` = the test's `tokenIdentifier`, `email` "a@x.io", `role` "member", `status` "active", `accessVersion` 1, `displayName` "A" |
| team, teamMember                             | `name` "T", `key` "TEAM"; `teamId` id 3, `memberId` id 2, `role` "member"                                                           |

Each test uses issue 02's `VerifiedIdentity` literal `{ tokenIdentifier: "https://x.convex.site|u1", email: "a@x.io", name: null }`,
varying only `tokenIdentifier` (`...|u2` for a second user).

Imports (module in parentheses; confirm each name in the installed package, overview "Library APIs"):

- `lib/guard.ts`: `v`, `Infer` (`convex/values`); `GenericDatabaseReader`, `GenericDatabaseWriter` (`convex/server`); `customQuery`,
  `customMutation` (`convex-helpers/server/customFunctions`); `wrapDatabaseReader`, `wrapDatabaseWriter`
  (`convex-helpers/server/rowLevelSecurity`); `query`, `mutation` (`../_generated/server`); `appError` (`./errors`); `toRules`,
  `serverOnlyRules`, `policy` (`./policy`).
- `lib/policy.ts`: `Rules` (`convex-helpers/server/rowLevelSecurity`); `appError` (`./errors`); `Access` (`./guard`, type only).
- `tests/helpers.ts`: `convexTest` (`convex-test`); `import schema from "../convex/schema"`.

`@rumik/domain/scope` needs only `zod` and `uuidv7` (web crypto). Bundling it in Convex was not run at `92f921b`; the first `convex dev --once` after the import is the check (Stop rule).

| Edge case                                                          | Expected behavior                                                                                                |
| ------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------- |
| Identity valid, no member row in that workspace                    | `FORBIDDEN`                                                                                                      |
| Member `suspended` or `removed`                                    | `MEMBER_REVOKED`                                                                                                 |
| Removed row and a newer active row for the same user               | `computeAuth` picks the active row                                                                               |
| `allocateIssueNumber` and the workspace has no `issueCounters` row | Throws `INTERNAL` "Issue counter missing" (test in AC4)                                                          |
| Admin not in team B                                                | B is in `readableScopes`, not in `writableScopes` (overview decision for open question 3)                        |
| `workspaceId` of a workspace that does not exist                   | `NOT_FOUND`                                                                                                      |
| A guarded function reads `invitations` through `ctx.db`            | Sees nothing: `get` returns `null`, a query returns `[]`; an insert there throws the bare convex-helpers `Error` |
| An archived `teamMembers` row (`archivedAt` set)                   | Not counted in `teamIds`, `leadTeamIds`, `readableScopes` or `writableScopes`                                    |
| A table added to `schema.ts` without a policy entry                | `check-types` fails                                                                                              |

## Acceptance criteria

Red step for AC2–AC5: write `tests/helpers.ts` and `tests/guard.test.ts` first; they fail because `lib/guard.ts` and `lib/policy.ts` do not exist.

- [ ] **AC1** (mechanical) The Todo starter is gone: `grep -rhoE '^export const [A-Za-z]+ = (query|mutation|action)\('
packages/convex-api/convex | wc -l` prints `1` (`getCurrentUser`, which issue 07b allowlists), and `grep -n todos
apps/fullstack-fn-and-convex/src/routeTree.gen.ts` prints nothing.
- [ ] **AC2** (judgment) `computeAuth` returns the scope sets of the contract for a member, a lead, an admin outside a team and an
      owner, and throws each edge-case code — tests `computeAuth builds readable and writable scopes` and `computeAuth refuses non-members
and revoked members` in `tests/guard.test.ts` (rows inserted with `t.run`; `computeAuth` called inside `t.run`).
- [ ] **AC3** (judgment) Reads through the wrapped reader drop rows of an unreadable `teamMembers` scope and see nothing in a
      serverOnly table, and a denied insert throws `FORBIDDEN` — test `policy denies unreadable scopes and server-only tables` in
      `tests/guard.test.ts`.
- [ ] **AC4** (judgment) `appendOperation` gives consecutive `seq` per scope starting at 1, independent across scopes, and refuses a
      duplicate `operationId` with `CONFLICT` — test `appendOperation sequences per scope`; and `allocateIssueNumber` with no
      `issueCounters` row throws `INTERNAL` — test `allocateIssueNumber throws INTERNAL without a counter row`; the test inserts the
      `issueCounters` row by hand with `t.run` when it needs one (issue 08 creates it in production).
- [ ] **AC5** (mechanical) The registered functions keep `isPublic` and carry the marker: `guardedQuery`, `guardedMutation` give
      `__rumikGuard === "workspace"`, `identityQuery`, `identityMutation` give `"identity"` — test `wrappers mark the registered function`.
- [ ] **AC6** (mechanical) `bun run --cwd packages/convex-api check-types` runs and passes.

## Verification

```sh
bun install
cd packages/convex-api && CONVEX_AGENT_MODE=anonymous bunx convex dev --once && cd -
bun run --cwd packages/convex-api test
bun run --cwd packages/convex-api check-types
VITE_CONVEX_URL=https://placeholder.convex.cloud VITE_CONVEX_SITE_URL=https://placeholder.convex.site \
  bun run --cwd apps/fullstack-fn-and-convex build   # regenerates routeTree.gen.ts
bun run format
bun run verify
```

## Stop and escalate if

- `convex dev --once` cannot bundle `@rumik/domain/scope` (zod or `uuidv7` in the Convex runtime); do not replace it with local copies, report it.
- A query ctx's `db` has an `insert` member (then `"insert" in ctx.db` cannot choose the reader or writer in `buildGuardedCtx`); report
  it.
- A registered function from `convex-helpers`' `customQuery` does not keep `isPublic`, or a property set on it (`__rumikGuard`) is lost
  on import.
- `wrapDatabaseWriter` cannot express "serverOnly tables only" for `ctx.sys.db` as the `serverOnlyRules` above.
