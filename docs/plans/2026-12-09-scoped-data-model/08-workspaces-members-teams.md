# 08 — Workspaces, members and teams

Priority `P0` · Depends on `07b` (the chain is 07 → 07b → 08: this issue adds allowlist entries and AC6 runs `guardCoverage`) · Branch `feat/workspaces-members-teams` · Spec layer 2

## Problem

The guard from issue 07 has nothing to guard: no function creates a workspace, lists members or
manages teams. The spec's access rules (§2), AC3 (team visibility) and AC5 (last owner) are proven here.

Verified on `92f921b` plus issues 07 and 07b:

- Spec `docs/specs/2026-12-09-scoped-data-model-design.md:179-201` (who reads and writes; `:195` is
  "Invite, suspend or remove workspace members: Owner or admin"), `:236-246` (table fields).
- Issue 07 defines the tables, `computeAuth`, wrappers, `ctx.sys` and the policy; 07b the
  `PUBLIC_ALLOWLIST` and `guardCoverage`.

## Scope

In scope: `convex/workspaces.ts`, `members.ts`, `teams.ts` (public functions) and their logic in
`convex/model/`; access-version raises on every change to role, status or team membership (spec §4
point 5); one operation per changed synced root, per mutation (table below).

Out of scope:

- Invitations and join requests (issue 09). Screens (issue 10).
- Deleting a workspace, renaming the issue prefix, transferring ownership as one action.
- Agents and agent keys (spec layer 8).

## Design

| Action | Path                                                                                                         | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------ | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create | `convex/model/access.ts`                                                                                     | `requireAdmin`, `requireOwner`, `requireTeamManager(access, teamId)`, `assertKeepsAnOwner`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Create | `convex/model/workspaces.ts`, `model/members.ts`, `model/teams.ts`                                           | Logic as `(ctx, access, input)`; identity-only logic as `(ctx, identity, input)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| Export | `convex/model/teams.ts`                                                                                      | `createTeamRows(writers: { rows: GenericDatabaseWriter<DataModel>; ops: GenericDatabaseWriter<DataModel> }, workspaceId, actor, { name, key, leadMemberId }): Promise<{ teamId }>` inserts the team and the lead's `teamMembers` row (role `lead`) through `writers.rows` and their two `create` operations through `appendOperationWith(writers.ops, …)`; `GenericDatabaseWriter` comes from `convex/server`, `DataModel` from `../_generated/dataModel`. `createWorkspace` passes its raw `ctx.db` as both (raw, so the `serverOnly` restriction of the guarded `ctx.db` does not apply; `operations` is writable there); `createTeam` passes `ctx.db` and `ctx.sys.db`. Issue 11 extends it |
| Create | `convex/workspaces.ts`, `convex/members.ts`, `convex/teams.ts`                                               | Thin wrappers (contract)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| Modify | `convex/lib/guard.ts`                                                                                        | Export `appendOperationWith(db, workspaceId, actor, op): Promise<{ seq: number }>` (`op` is issue 07's `OperationEnvelope` minus `actor` only; `operationId` and `source` are optional in `op`. When absent, `operationId` defaults to a fresh `newLogicalId()` per call (so a mutation that writes several operations never repeats one, and issue 07's duplicate-`operationId` CONFLICT never fires on it) and `source` to `"app"`, as issue 07's `appendOperation` does; the mutations of this issue take no `operationId` argument; issue 12 passes both explicitly), which `ctx.sys.appendOperation` now calls                                                                            |
| Modify | `convex/lib/publicAllowlist.ts`                                                                              | Add `workspaces:createWorkspace` → "identity-only: creates a workspace the caller does not belong to yet" and `workspaces:listMyWorkspaces` → "identity-only: lists the caller's own memberships across workspaces" (verbatim)                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Modify | `tests/helpers.ts`                                                                                           | `identityFor(email)`, `seedWorkspace(t)` (see "Fixtures")                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Create | `tests/teamVisibility.test.ts`, `tests/lastOwner.test.ts`, `tests/teams.test.ts`, `tests/workspaces.test.ts` | Tests below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Create | `docs/features/workspace-and-teams.md`                                                                       | Outline under "Feature doc"                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Contract (every guarded function also takes `workspaceId: string`, added by the guard; names
match the files):

| Function                            | Kind             | Args                                                                           | Returns                                                                                                                                                             | Who                                                                                                                                                                                                                              |
| ----------------------------------- | ---------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createWorkspace`                   | identityMutation | `{ name, slug, issuePrefix, timezone, displayName, firstTeam: { name, key } }` | `{ workspaceId, slug }`                                                                                                                                             | Any verified identity                                                                                                                                                                                                            |
| `listMyWorkspaces`                  | identityQuery    | `{}`                                                                           | `{ workspaceId, name, slug, role }[]` (active memberships, by `name.localeCompare`, then `id`)                                                                      | Any verified identity                                                                                                                                                                                                            |
| `getWorkspace`                      | guardedQuery     | `{}`                                                                           | `{ workspaceId, name, slug, issuePrefix, timezone, me: { memberId, role, accessVersion, displayName } }`                                                            | Member                                                                                                                                                                                                                           |
| `updateWorkspace`                   | guardedMutation  | `{ name?, timezone? }`                                                         | `null`                                                                                                                                                              | Admin                                                                                                                                                                                                                            |
| `listMembers`                       | guardedQuery     | `{}`                                                                           | `{ memberId, displayName, email: string \| null, role, status }[]`, excluding `removed`, by `displayName.localeCompare` then `id`; `email` is `null` for non-admins | Member                                                                                                                                                                                                                           |
| `updateMemberRole`                  | guardedMutation  | `{ memberId, role }`                                                           | `null`                                                                                                                                                              | Owner                                                                                                                                                                                                                            |
| `suspendMember`, `reactivateMember` | guardedMutation  | `{ memberId }`                                                                 | `null`                                                                                                                                                              | Admin; acting on an owner needs an owner (deviation below)                                                                                                                                                                       |
| `removeMember`                      | guardedMutation  | `{ memberId }`                                                                 | `null`                                                                                                                                                              | Admin; acting on an owner needs an owner (deviation below)                                                                                                                                                                       |
| `listTeams`                         | guardedQuery     | `{}`                                                                           | `{ teamId, name, key, isMember, myRole: "lead" \| "member" \| null }[]` (every team, by `name.localeCompare` then `id`)                                             | Member                                                                                                                                                                                                                           |
| `createTeam`                        | guardedMutation  | `{ name, key }`                                                                | `{ teamId }`; the creator becomes its lead                                                                                                                          | Admin                                                                                                                                                                                                                            |
| `updateTeam`                        | guardedMutation  | `{ teamId, name?, key? }`                                                      | `null`                                                                                                                                                              | Lead or admin                                                                                                                                                                                                                    |
| `listTeamMembers`                   | guardedQuery     | `{ teamId }`                                                                   | `{ memberId, displayName, role }[]` (rows with `archivedAt` excluded)                                                                                               | Readers of the team; first an explicit check: a non-admin caller without `canRead(access, scopeKey.team(teamId))` (`scopeKey` from `@rumik/domain/scope`, issue 01) gets `FORBIDDEN` (the RLS reader would return `[]` silently) |
| `addTeamMember`                     | guardedMutation  | `{ teamId, memberId, role?: "member" \| "lead" }` (default `member`)           | `null`                                                                                                                                                              | Lead or admin                                                                                                                                                                                                                    |
| `removeTeamMember`                  | guardedMutation  | `{ teamId, memberId }`                                                         | `null`                                                                                                                                                              | Lead, admin, or the member themselves                                                                                                                                                                                            |
| `setTeamMemberRole`                 | guardedMutation  | `{ teamId, memberId, role: "member" \| "lead" }`                               | `null`                                                                                                                                                              | Lead or admin                                                                                                                                                                                                                    |

**Deviation from spec §2, confirm with owner.** The spec (`:195`) lets "owner or admin" suspend or
remove members. This plan forbids an admin from acting on an owner (`suspendMember`,
`reactivateMember`, `removeMember`), so an admin cannot lock out the owners. The plan keeps its
rule; the owner may overrule it in a PR comment, and the change is then one condition in
`model/members.ts`. This row is the only accepted difference from spec §2, so the Stop rule below
does not trip on it.

Roles in the "Who" column: **Admin** means role `admin` or `owner`; **Owner** means `owner`;
`requireAdmin(access)` and `requireOwner(access)` follow that; `requireTeamManager(access, teamId)`
passes for a lead of `teamId` or an admin. Any "Who" refusal throws `FORBIDDEN`. `members.by_ws_user`
is `[workspaceId, userId]`, and `userId` is the identity's `tokenIdentifier` in production and in
tests alike.

Validation (`VALIDATION` on failure): workspace `name` (also in `updateWorkspace`), team `name` and member `displayName` 1–80 characters after trim; `issuePrefix` has no uniqueness rule (two workspaces may share it); `slug`
`/^[a-z0-9-]{3,32}$/`; `issuePrefix` and team `key` `/^[A-Z]{2,5}$/`; `timezone`: construct
`new Intl.DateTimeFormat("en-US", { timeZone })` and catch the `RangeError` it throws for an
unknown zone, mapping it to `VALIDATION`. A taken `slug` (global) or team `key` (per workspace) is
`CONFLICT`. Member `email` is stored lowercased (the identity's email is already lowercased by
issue 02's `verifiedIdentityFrom`; `createWorkspace` lowercases again).

`createWorkspace` mints the owner member's id first and uses it as the actor of its operations (`{ kind: "member", id }`), then inserts, in one mutation: the workspace (`previousPrefixes: []`, `scopeKey:
"ws"`, `rev: 1`, `workspaceId` equal to its own `id`, issue 07), its `issueCounters` row
(`next: 1`), the owner member (`accessVersion: 1`, `email` from the identity), the first team, and
the owner's `teamMembers` row as `lead`.

Rules by function (codes in the edge-case table):

- Role change to the member's current role, suspending a suspended member, reactivating an active
  one: no-op, no write, no operation, no access-version raise.
- `suspendMember`, `updateMemberRole` (suspended members may be changed; `removed` ones may not) and `removeMember` on a `removed` member, and any function
  naming a member id of another workspace or no member: `NOT_FOUND`. `reactivateMember` on a
  `removed` member is also `NOT_FOUND` (re-joining is a new invitation, issue 09).
- Check precedence in every mutation: `NOT_FOUND` (member, team or row missing, wrong workspace),
  then `FORBIDDEN` ("Who" and state rules), then `LAST_OWNER`. `removeTeamMember` and
  `setTeamMemberRole` on a member who is not in the team (no active row) are `NOT_FOUND`.
- A team may have no lead: removing or demoting the last lead is allowed, because an admin can
  always manage the team (decision below).
- Unspecified until now: an admin or owner may suspend or remove themselves, unless they are the
  last active owner (`LAST_OWNER`). `updateMemberRole` is owner-only, which includes promoting
  someone to `owner`. `removeMember` on a `suspended` member is allowed; `suspendMember` on a
  `removed` member is `NOT_FOUND`. `listMembers` returns `email: null` to every non-admin and the
  address to admins only; the member feed (issue 14) never carries it (see "Operations").

`assertKeepsAnOwner(ctx, workspaceId, targetMemberId, change: OwnerChange)` (`ctx` is the guarded ctx) with `type OwnerChange
= "demote" | "suspend" | "remove"` throws `LAST_OWNER` when the target is an `active` owner and no
other active owner exists. It counts owners by reading `members` through `by_ws_status
[workspaceId, "active"]` and filtering `role === "owner"` in memory (a workspace has few members).
A target who is not an active owner passes. It runs before any write.

**Readers.** `workspaces`, `members`, `teams`, `teamMembers` are read and written through the guarded
`ctx.db`. `issueCounters` is `serverOnly`: only `createWorkspace` touches it, through its raw `ctx.db`.
`operations` is written only through `appendOperation` (`ctx.sys`) or `appendOperationWith`.

### Operations per mutation

Every mutation writes exactly one operation per changed root, through `appendOperation`, with
`rootRev` = the root's `rev` after the write. Member privacy (overview ruling R1): the `patch` of
every `member` `create` or `update` operation omits `email` and `userId`, because the feed
(issue 14) delivers operation patches to every reader of `ws`; admins read emails through the live
`listMembers`. `externalIdentities` stay readable by the whole workspace (a provider login is not
secret). Archive never deletes a synced row: `removeMember` and
`removeTeamMember` set `archivedAt` on the `teamMembers` row (issue 07 adds `archivedAt?` to
`teamMembers`; `members` use `status`), and adding the member back clears it with an `update`. Clearing an optional field is
`ctx.db.patch(id, { archivedAt: undefined, role })`, which removes the field (never `null` in the
row; overview ruling R3); the operation `patch` records `{ archivedAt: null, role }`, where `null`
on the wire means "field cleared". Every access read of `teamMembers`
(this issue's queries and issue 07's `computeAuth`) ignores rows with `archivedAt`. The sync feed is not an access read: issue 14's `bootstrapScope` ships archived rows, as the feed ships `archive` operations.

`bumpAccessVersion` changes a `members` row, so each mutation calling it also writes a `member`
`update` in `ws` with patch `{ accessVersion }` (merged into the role or status patch when the same
member changes: one operation). A role change patches `role` without touching `rev`, then calls `bumpAccessVersion`, which raises `rev` once
(issue 07); the `member update` op's `rootRev` is the `rev` after the bump, so one op carries both fields.

| Mutation            | Operations (root kind, scope, kind, patch)                                                                                                                                                                                                                                                                                                                                       |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createWorkspace`   | `member` `ws` `create`; `team` `ws` `create`; `teamMember` `team:<id>` `create` (3; issue 11 adds 7 `status` creates). The `workspaces` row writes none (overview exception S7 to "one operation per root": no cursor exists before the workspace, and clients get the row from the `ws` bootstrap; later patches write `update`). Member `create` patch omits `email`, `userId` |
| `updateWorkspace`   | `workspace` `ws` `update` `{ name?, timezone? }` (none if nothing changed)                                                                                                                                                                                                                                                                                                       |
| `updateMemberRole`  | `member` `update` `{ role, accessVersion }`                                                                                                                                                                                                                                                                                                                                      |
| `suspendMember`     | `member` `update` `{ status: "suspended", accessVersion }`                                                                                                                                                                                                                                                                                                                       |
| `reactivateMember`  | `member` `update` `{ status: "active", accessVersion }`                                                                                                                                                                                                                                                                                                                          |
| `removeMember`      | `member` `update` `{ status: "removed", accessVersion }`; one `teamMember` `archive` `{ archivedAt }` per active row of the member                                                                                                                                                                                                                                               |
| `createTeam`        | `team` `create`; `teamMember` `create` (lead); `member` `update` `{ accessVersion }` for the creator (issue 11 adds the status creates)                                                                                                                                                                                                                                          |
| `updateTeam`        | `team` `update` `{ name?, key? }`                                                                                                                                                                                                                                                                                                                                                |
| `addTeamMember`     | `teamMember` `create`, or `update` `{ archivedAt: null, role }` when an archived row exists; `member` `update` `{ accessVersion }`                                                                                                                                                                                                                                               |
| `setTeamMemberRole` | `teamMember` `update` `{ role }`; `member` `update` `{ accessVersion }`                                                                                                                                                                                                                                                                                                          |
| `removeTeamMember`  | `teamMember` `archive` `{ archivedAt }`; `member` `update` `{ accessVersion }`                                                                                                                                                                                                                                                                                                   |

Access version: `updateMemberRole`, `suspendMember`, `reactivateMember`, `removeMember`,
`createTeam` (for the creator), `addTeamMember`, `removeTeamMember`, `setTeamMemberRole` call
`ctx.sys.bumpAccessVersion(target)`, once each.

### Fixtures

`identityFor(email)` returns the object `t.withIdentity` takes: `{ tokenIdentifier:
"test|<email>", subject: "test|<email>", issuer: "test", email, emailVerified: true, name: <part
before "@"> }`; `tokenIdentifier` is passed explicitly because convex-test keeps a given value.

`seedWorkspace(t)` returns `{ workspaceId, slug, teamA, teamB, olivia, alice, bob, carol }`: each
person is `{ memberId, identity }`, `teamA` and `teamB` are team ids. The workspace is "Rumik Studio";
the display names are Olivia, Alice, Bob and Carol (emails `<lowercase name>@example.com`).
It runs, in order: Olivia calls `createWorkspace` (name "Rumik Studio", slug `rumik`, prefix `RMK`,
timezone `UTC`, `displayName` "Olivia", first team "Team A" key `TMA`), so she is owner and lead of A,
then `createTeam` ("Team B", `TMB`); one `t.run` then reads Olivia's, the teams' and the workspace's ids
(the workspace by `slug`; the member through `by_ws_user [workspaceId, tokenIdentifier]`; team A through
`teams` index `by_ws_key [workspaceId, "TMA"]` and B through `[workspaceId, "TMB"]`, from 07's schema) and inserts Alice (`member`), Bob (`member`) and Carol (`admin`) with raw
`ctx.db.insert`. Each raw row sets every root field, since nothing else fills them: `id: newLogicalId()`,
`workspaceId`, `scopeKey: "ws"`, `rev: 1`, `createdAt` and `updatedAt: Date.now()`, `createdBy:
{ kind: "system", id: "system" }`, plus `userId: "test|<email>"` (the `tokenIdentifier` of
`identityFor`), lowercased `email`, `role`, `status: "active"`, `accessVersion: 1`, `displayName`
("Alice", "Bob", "Carol"). No operation is written for them, because `t.run` bypasses the model; Olivia
then calls `addTeamMember` for Alice in A and for Bob in A and in B. Result: Olivia owner (lead of A and
B), Alice in A only, Bob in A and B, Carol an admin in no team. Tests of the feed (issue 14) that need
operations for Alice's, Bob's and Carol's rows add them through the public functions instead.

### Feature doc

`docs/features/workspace-and-teams.md` (cs-document-feature format; frontmatter keys copied from `docs/features/desktop-tauri.md:1-10`: `title: Workspaces, members and teams`,
`description: Workspace roles, member status and team membership, and who sees what`, `lastVerified: <date of the PR>`, and
`paths:` as a YAML list of `packages/convex-api/convex/model`, `packages/convex-api/convex/workspaces.ts`,
`packages/convex-api/convex/members.ts`, `packages/convex-api/convex/teams.ts`).
Sections: `## What it does` (2–4 sentences: workspaces, roles, teams, who sees what);
`## How it works` (about 10 lines: `createWorkspace`, the role and status model, team membership,
access-version raise, one operation per root); `## Decisions` with these bullets, each as
**decision**: reason. _Rejected:_ alternative. _Reopen when:_ signal:

- an admin cannot act on an owner (_Rejected:_ spec §2 wording; _Reopen when:_ the owner overrules it);
- a team may have no lead (_Rejected:_ blocking the last lead's removal; _Reopen when:_ a team
  needs an owner of record for notifications);
- `createWorkspace` creates the first team (the overview decision);
- an admin writes in a team only after adding themselves (the overview decision);
- removal archives, never deletes (_Rejected:_ deleting `teamMembers` rows; _Reopen when:_ log
  retention compaction exists);

and `## Gotchas` (omit the section while empty).

| Edge case                                                             | Expected behavior                                     |
| --------------------------------------------------------------------- | ----------------------------------------------------- |
| Owner demotes themselves while another active owner exists            | Allowed                                               |
| Second owner is `suspended`, the active owner demotes themselves      | `LAST_OWNER` (only active owners count)               |
| Admin suspends an owner                                               | `FORBIDDEN`                                           |
| `addTeamMember` for a member already in the team                      | `ALREADY_MEMBER`                                      |
| `addTeamMember` for a suspended member                                | `FORBIDDEN`                                           |
| `addTeamMember` for a removed member or a member of another workspace | `NOT_FOUND`                                           |
| `addTeamMember` for a member whose row is archived                    | Row revived: `archivedAt` cleared, `update` operation |
| `reactivateMember` on a `removed` member                              | `NOT_FOUND`                                           |
| `updateMemberRole` to the current role                                | No-op: no write, no operation                         |
| Last lead of a team removed                                           | Allowed; the team has no lead until someone adds one  |
| `timezone: "Mars/Base"`                                               | `VALIDATION` (the `RangeError` is caught)             |
| Admin not in team B calls `listTeamMembers(B)`                        | Rows returned (admins read every team)                |
| Member not in team B calls `listTeamMembers(B)`                       | `FORBIDDEN`                                           |
| Admin not in team B writes in B (issues, layer 3a)                    | Refused until they add themselves (overview decision) |

## Acceptance criteria

- [ ] **AC1** (judgment) Spec AC3, layer 2 part: Olivia (owner), Alice (team A), Bob (A and B), Carol
      (admin, no team) from `seedWorkspace`. Alice gets no `teamMembers` row of B from any query and
      `FORBIDDEN` from `listTeamMembers(B)`; `listTeams` shows B to her with `isMember: false`; Olivia,
      Carol and Bob get B's rows — test `teamVisibility hides team B from non-members` in `tests/teamVisibility.test.ts`.
- [ ] **AC2** (judgment) Spec AC5, owner part: the last active owner cannot be demoted, suspended or
      removed, and each edge-case row about owners holds — test `lastOwner protects the last active
owner` in `tests/lastOwner.test.ts`.
- [ ] **AC3** (judgment) Every function in the access-version list raises the target's
      `accessVersion` by exactly 1, and a no-op call raises nothing — test `team and role changes raise
the access version` in `tests/teams.test.ts`.
- [ ] **AC4** (judgment) `createWorkspace` creates the five rows (workspace, counter, member, team,
      `teamMembers`) and three operations, refuses a taken slug with `CONFLICT` and each invalid field
      (including an unknown timezone) with `VALIDATION` — test `createWorkspace creates the owner and
the first team` in `tests/workspaces.test.ts`. Issue 11 changes the operation count to 10.
- [ ] **AC5** (judgment) Each mutation writes the operations of the table "Operations per
      mutation" with the stated kinds and `rootRev`, and `removeMember` leaves its `teamMembers` rows
      with `archivedAt` set — test `mutations write the operations of the table` in
      `tests/teams.test.ts`.
- [ ] **AC6** (mechanical) `guardCoverage` still passes with the new functions.

## Verification

```sh
cd packages/convex-api && CONVEX_AGENT_MODE=anonymous bunx convex dev --once && cd -
bun run --cwd packages/convex-api test -- teamVisibility lastOwner teams workspaces
bun run format
bun run verify
```

## Stop and escalate if

- An access rule in spec §2 contradicts the "Who" column above, other than the owner-only
  deviation recorded in "Deviation from spec §2".
- `convex-test` cannot run a guarded function with `t.withIdentity(identityFor(...))`.
- Issue 07's `computeAuth` (`Access` builder) counts `teamMembers` rows that have `archivedAt`.
