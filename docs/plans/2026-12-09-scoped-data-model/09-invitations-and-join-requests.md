# 09 — Invitations and join requests

Priority `P0` · Depends on `08` · Branch `feat/invitations-and-join-requests` · Spec layer 2

## Problem

A workspace can only grow through invitations, and a member can only reach a team they were not
added to through a join request (spec §2, §3.1). The spec ties both to AC5 (an invitation is
accepted only by the verified email it was issued to, never by a suspended member) and AC19 (a
join request is visible only to the requester, the team's lead and admins).

Verified on `92f921b` plus issues 07–08:

- Spec `docs/specs/2026-12-09-scoped-data-model-design.md:242-243` (`teamJoinRequests`,
  `invitations` fields, "never synced", "one pending request per member and team") and `:248-250`
  (two queries instead of the feed; refused when already in the team or suspended).
- Issue 07: both tables are `serverOnly`, reachable through `ctx.sys.db`; codes include
  `ALREADY_MEMBER`, `MEMBER_REVOKED`. Issue 08: `requireAdmin`, `requireTeamManager`,
  `bumpAccessVersion`, `appendOperationWith`.

## Scope

In scope:

- `convex/invitations.ts`, `convex/joinRequests.ts` and their logic in `convex/model/`.
- Allowlisting `invitations:previewInvitation` and `invitations:acceptInvitation`.

Out of scope:

- Sending the invitation by email (the admin copies the link; overview decision for issue 02).
- Screens (issue 10). A cooldown after a declined request (overview "Deferred").

## Design

| Action | Path                                                          | Change                                                                                                                                                                                                                                                                                                                                                                                           |
| ------ | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Create | `convex/lib/tokens.ts`                                        | `newInviteToken()` and `hashToken(token)`, written as below                                                                                                                                                                                                                                                                                                                                      |
| Create | `convex/model/invitations.ts`, `convex/model/joinRequests.ts` | Logic                                                                                                                                                                                                                                                                                                                                                                                            |
| Create | `convex/invitations.ts`, `convex/joinRequests.ts`             | Wrappers (contract)                                                                                                                                                                                                                                                                                                                                                                              |
| Modify | `convex/lib/publicAllowlist.ts`                               | Two entries with reasons: `previewInvitation` "called by a user who is not yet a member, so it cannot use the workspace guard; the token holder sees the workspace name, the role, the inviter's display name, an email hint and an expired flag, never the full email or any id"; `acceptInvitation` "creates the membership, so no member row exists yet; identity binds to the invited email" |
| Create | `tests/invitations.test.ts`, `tests/joinRequests.test.ts`     | Tests below                                                                                                                                                                                                                                                                                                                                                                                      |
| Modify | `docs/features/workspace-and-teams.md`                        | Sections "Invitations" (token hashed with SHA-256 and returned once, single use, bound to the verified email, 7-day expiry, the allowlist reason) and "Join requests" (pending → approved or declined; cancel deletes the row)                                                                                                                                                                   |

`convex/lib/tokens.ts`:

```ts
export function newInviteToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
```

Contract:

| Function               | Kind                              | Args                                                             | Returns                                                                                                                                                                                                                                                                                         | Who                                                                                                                                                                             |
| ---------------------- | --------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `createInvitation`     | guardedMutation                   | `{ email, role: "admin" \| "member", teamIds: string[] }` (≤ 20) | `{ invitationId, token }` (the only time the token is returned)                                                                                                                                                                                                                                 | Admin; `role: "admin"` needs an owner (`FORBIDDEN` for an admin, as in issue 08)                                                                                                |
| `listInvitations`      | guardedQuery                      | `{}`                                                             | pending `{ invitationId, email, role, teamIds, teams: { teamId, name, archived: boolean }[], expiresAt, expired: boolean, invitedBy: string }[]` (`invitedBy` is the inviter's `memberId`); pending = not accepted and not revoked, so an expired, unrevoked one is listed with `expired: true` | Admin                                                                                                                                                                           |
| `revokeInvitation`     | guardedMutation                   | `{ invitationId }`                                               | `null`                                                                                                                                                                                                                                                                                          | Admin                                                                                                                                                                           |
| `previewInvitation`    | public `query` (raw, allowlisted) | `{ token }`                                                      | `{ workspaceName, role, invitedByName, emailHint, expired }` or `null`                                                                                                                                                                                                                          | Anyone holding the token                                                                                                                                                        |
| `acceptInvitation`     | identityMutation (allowlisted)    | `{ token }`                                                      | `{ workspaceId, slug }`                                                                                                                                                                                                                                                                         | The verified identity whose email matches                                                                                                                                       |
| `requestToJoinTeam`    | guardedMutation                   | `{ teamId, message? }` (≤ 500 chars after trim)                  | `{ requestId }`                                                                                                                                                                                                                                                                                 | Active member not in the team                                                                                                                                                   |
| `cancelJoinRequest`    | guardedMutation                   | `{ requestId }`                                                  | `null`                                                                                                                                                                                                                                                                                          | The requester, while pending; deletes the row (no `canceled` status: the table is `serverOnly` and never synced, so the schema in issue 07 stays `pending\|approved\|declined`) |
| `listMyJoinRequests`   | guardedQuery                      | `{}`                                                             | `{ requestId, teamId, teamName, status, message, createdAt, decidedAt }[]` — never `decidedBy`                                                                                                                                                                                                  | Requester                                                                                                                                                                       |
| `listTeamJoinRequests` | guardedQuery                      | `{ teamId }`                                                     | pending `{ requestId, memberId, displayName, message, createdAt }[]`                                                                                                                                                                                                                            | Lead of that team or admin                                                                                                                                                      |
| `decideJoinRequest`    | guardedMutation                   | `{ requestId, approve: boolean }`                                | `null`                                                                                                                                                                                                                                                                                          | Lead of that team or admin                                                                                                                                                      |

Readers: `invitations` and `teamJoinRequests` are `serverOnly`, read and written through `ctx.sys.db`
(`previewInvitation` and `acceptInvitation` use their raw `ctx.db`, as stated below); in the other
functions `members`, `teams` and `teamMembers` go through the guarded `ctx.db`. `acceptInvitation` reads and writes
`invitations`, `members`, `teamMembers` and `operations` through its raw `ctx.db` (overview carve-out for
functions that run before the caller is a member). The wrong reader returns `null`/`[]`
silently, so tests assert a non-empty result.

Invitation rules:

- `email` is trimmed, lowercased and must match `/^[^@\s]+@[^@\s]+\.[^@\s]+$/` (`VALIDATION`);
  `expiresAt = createdAt + 7 days`; only `tokenHash` is stored. `invitedBy` is the inviter's
  `memberId`; `invitedByName` in the preview is that member's `displayName`.
- Creating an invitation revokes (sets `revokedAt`) every earlier invitation for the same email in the workspace that is neither accepted nor revoked, expired ones included; it reads them through `invitations.by_ws_email [workspaceId, email]`.
  The member-by-email lookup has no index: it reads `members` through `by_ws_status
[workspaceId, "active"]` and again with `"suspended"`, and keeps rows whose stored (lowercased)
  `email` equals the invited one (a workspace has few members). A match →
  `ALREADY_MEMBER`; only an email with no member row, or with removed rows only, can be invited.
  `teamIds` may be empty (the invitee joins no team) and is deduplicated before the count; more
  than 20 distinct ids → `VALIDATION`; an entry that is not a live team of the workspace (unknown,
  another workspace's, or with `archivedAt`) → `NOT_FOUND`. `listInvitations` also returns each
  team's `name` and `archived` flag (a team archived after the invite is shown by name; screens
  append "(archived)"), so `teams` is built from every id, live or not.
- `revokeInvitation`: unknown id, or another workspace's id → `NOT_FOUND`; already accepted → `CONFLICT`; already revoked →
  no-op. Revoking sets `revokedAt`.
- `previewInvitation` is a raw `query`: its `ctx.db` is Convex's unwrapped reader, so it reads `invitations` directly through `by_token_hash [tokenHash]` (issue 07's schema already lists that index at `07-schema-and-guard.md:63`, so no schema change here). The `serverOnly` restriction is enforced only by the guard's wrapped reader, which is why this function is allowlisted. It returns `null` for an unknown, revoked or accepted token; for an expired one it
  returns the object with `expired: true`. `emailHint` is the first character, `***`, then `@` and
  the domain (`a***@example.com`; a one-character local part keeps that character, `a@x.io` → `a***@x.io`).
- `acceptInvitation` finds the invitation through `by_token_hash` and the caller's member row through `members.by_ws_user [workspaceId, userId]` (`userId` = the identity's `tokenIdentifier`), keeping only rows with `status !== "removed"` (a removed row never blocks a new one). In order: unknown, revoked or accepted → `NOT_FOUND`; `expiresAt < now` →
  `FORBIDDEN` ("Invitation expired"); `identity.email !== invitation.email` (both lowercased) →
  `FORBIDDEN`; a kept member row that is `active` →
  `ALREADY_MEMBER` (the invitation stays pending: nothing is written), `suspended` →
  `MEMBER_REVOKED`, no kept row (none, or only `removed`) → a new member row (overview decision; this keeps at most one
  non-removed member row per user and workspace, issue 07's invariant). It inserts the member
  (`accessVersion: 1`, `role` from the invitation, `email` = the invitation's, `displayName` = the
  identity's `name`, or the part of the email before `@` when `name` is `null`, empty or whitespace-only, truncated to 80), a `teamMembers`
  row (role `member`) per team that is still live (not archived), and sets `acceptedAt`. The
  `member` `create` operation patch omits `email` and `userId` (issue 08, ruling R1).

Operations (issue 08's rule: one per changed synced root, `rootRev` = the root's `rev` after the
write): `acceptInvitation` is an identity-only mutation, so it has no `ctx.sys`; it writes `member`
`create` and one `teamMember` `create` per team through `appendOperationWith(ctx.db, workspaceId,
actor, op)` (issue 08), all with actor `{ kind: "member", id: <new memberId> }`; approving a request writes `teamMember`
`create` (or, on an archived row, an `update` `{ archivedAt: null, role }` whose row write is
`ctx.db.patch(id, { archivedAt: undefined, role })`, ruling R3: never store `null`) and `member`
`update` `{ accessVersion }`. Invitations and join requests are `serverOnly` and never synced, so creating,
revoking, cancelling and declining write none.

Join request rules:

- A suspended requester never reaches the rule: the guard refuses with `MEMBER_REVOKED`. A
  requester already in the team → `ALREADY_MEMBER`; a second pending request for the same team
  → `CONFLICT`; a `message` over 500 characters → `VALIDATION`; an unknown or archived `teamId` →
  `NOT_FOUND`. The `message` is trimmed, then its JS `.length` must be ≤ 500; an empty message after trim is omitted from the row (the field is not stored). A `removed` caller gets whatever `computeAuth` throws for a removed member (`MEMBER_REVOKED`, `07-schema-and-guard.md:152-156`). After a decline the member
  may ask again (only `pending` counts as a duplicate). A `teamMembers` row with `archivedAt` does
  not count as being in the team, so a former member can ask again; approving revives that row.
- Check order for these three follows the overview error precedence: `UNAUTHENTICATED` → `NOT_FOUND` → `FORBIDDEN` → `VALIDATION` → domain codes.
- `cancelJoinRequest` deletes the row; a request that is not the caller's → `NOT_FOUND` (it does
  not reveal other members' requests); one already approved or declined → `CONFLICT`. The delete goes through `ctx.sys.db`; convex-helpers' RLS writer gates `delete` with the `modify` rule (confirm in the installed `convex-helpers/dist/server/rowLevelSecurity.js` after install).
- `decideJoinRequest` checks in this order: unknown request (or another workspace's) → `NOT_FOUND`; caller neither the team's lead nor an admin → `FORBIDDEN`; not pending → `CONFLICT`; requester suspended (or removed) → `MEMBER_REVOKED`; requester already in the team → `ALREADY_MEMBER` (the request stays pending). This replaces the earlier `FORBIDDEN` for an inactive requester. Approving adds a `teamMembers` row (`member`; an archived row is revived instead), writes its operation
  and raises the requester's access version; both outcomes set `decidedBy` (`v.string()`: the decider's member id) and `decidedAt`.
- `listTeamJoinRequests`: unknown or archived `teamId` → `NOT_FOUND`; then a caller who is neither the team's lead nor an admin → `FORBIDDEN`.

| Edge case                                                                                                         | Expected behavior                                                                |
| ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Invitation for `Ana@Example.com`, identity `ana@example.com`                                                      | Accepted                                                                         |
| Identity `bob@example.com` uses Ana's token                                                                       | `FORBIDDEN`; the invitation stays pending                                        |
| Token used twice by Ana                                                                                           | Second call `NOT_FOUND`                                                          |
| Team archived (`archivedAt` set with `t.run`; no function archives a team in this plan) between invite and accept | Accepted; that team is skipped                                                   |
| Active member opens a pending invitation for their own email                                                      | `ALREADY_MEMBER`; the invitation stays pending                                   |
| Active member opens an expired invitation for their own email                                                     | `FORBIDDEN` (expiry is checked before `ALREADY_MEMBER`)                          |
| Identity `name` is `"  "`                                                                                         | `displayName` is the email prefix, truncated to 80                               |
| `teamIds` with 21 distinct entries, or an unknown team id                                                         | `VALIDATION`, `NOT_FOUND`                                                        |
| Admin invites with `role: "admin"`                                                                                | `FORBIDDEN`                                                                      |
| Revoke an accepted invitation                                                                                     | `CONFLICT`                                                                       |
| Approve a request whose requester joined the team another way                                                     | `ALREADY_MEMBER`                                                                 |
| Request declined, then asked again                                                                                | New request succeeds                                                             |
| Expired, unrevoked invitation (the test patches `expiresAt` into the past with `t.run`)                           | Listed with `expired: true`; preview shows `expired: true`; accept → `FORBIDDEN` |
| Admin re-invites the email of a `removed` member; the invitee accepts                                             | `createInvitation` succeeds (no `ALREADY_MEMBER`); accept makes a new `memberId` |
| Removed member accepts a new invitation                                                                           | New `memberId`; old row stays `removed`                                          |
| Member of team A asks to join A                                                                                   | `ALREADY_MEMBER`                                                                 |
| Lead of team A lists requests of team B                                                                           | `FORBIDDEN`                                                                      |
| Suspended member requests to join a team                                                                          | `MEMBER_REVOKED` (from the guard)                                                |
| Requester cancels a pending request, then asks again                                                              | Row deleted; the new request succeeds                                            |
| Member B cancels member A's request                                                                               | `NOT_FOUND`                                                                      |
| Admin invites an email of a suspended member                                                                      | `ALREADY_MEMBER`                                                                 |
| Invitation with `teamIds: []`, or `[A, A]`                                                                        | Accepted; no team row, or one row for A                                          |
| Message of 501 characters, or 500 plus surrounding spaces                                                         | `VALIDATION`; the second is accepted (trimmed)                                   |
| Former team member (row archived) asks to join, lead approves                                                     | Request accepted; the archived row is revived with role `member`                 |
| Revoke with an invitation id of another workspace                                                                 | `NOT_FOUND`                                                                      |
| Preview of a one-character local part (`a@x.io`)                                                                  | `emailHint` is `a***@x.io`                                                       |
| Pending invitation lists a team archived since the invite                                                         | Listed with that team's name and `archived: true`                                |

## Acceptance criteria

- [ ] **AC1** (judgment) Spec AC5, invitation part: acceptance only by the invited email
      (case-insensitive), never by a suspended member, re-invite after removal works, and every edge-case row about invitations holds
      — test `invitations bind to the verified email` in `tests/invitations.test.ts`.
- [ ] **AC2** (mechanical) The database holds no plaintext token: after `createInvitation`, no field
      of the stored row equals the returned token, and `tokenHash === await hashToken(token)` — test
      `invitations store only the token hash` in `tests/invitations.test.ts`.
- [ ] **AC3** (judgment) Spec AC19: a request is returned to the requester (without `decidedBy`),
      the team's lead and admins, and to nobody else; approving adds the member and raises their
      access version by 1 — test `joinRequests are private and approval adds the member` in
      `tests/joinRequests.test.ts`.
- [ ] **AC4** (judgment) The join-request rows of the edge-case table hold — test `joinRequests
refuse duplicates and outsiders` in `tests/joinRequests.test.ts`.
- [ ] **AC5** (mechanical) `guardCoverage` passes with the two allowlist entries and no other
      addition.

## Verification

```sh
cd packages/convex-api && CONVEX_AGENT_MODE=anonymous bunx convex dev --once && cd -
bun run --cwd packages/convex-api test -- invitations joinRequests
bun run format
bun run verify
```

Before the change neither test file exists.

## Stop and escalate if

- `crypto.subtle.digest`, `crypto.getRandomValues` or `btoa` is unavailable in the Convex runtime
  that runs mutations (check under `convex-test` and with `convex dev --once`).
- The installed RLS writer gates `delete` otherwise than with the `modify` rule (the fix belongs to issue 07).
