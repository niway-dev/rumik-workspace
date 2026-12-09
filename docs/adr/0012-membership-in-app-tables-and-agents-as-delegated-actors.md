# ADR-0012: Membership Lives in App Tables and Agents Are Delegated Actors

- **Status:** proposed (2026-12-09). Not implemented. Applies and details the [auth ADR](0005-decentralized-auth-better-auth-and-byoc.md). Today's code contradicts both: Better Auth stores users in Postgres (`packages/infra-auth`, `packages/infra-db`).
- **Decides:** Which store is the authority for workspace and team membership, and how much access an agent has.

## Context

The auth ADR says users, sessions and workspace memberships live in the tenant's own Convex tables,
and that an agent key is bound to `(workspaceId, delegatingUserId, actorId, scopes)`. It predates
teams, roles and invitations, and does not say how the key's binding turns into access.

Better Auth has an organization plugin with teams, roles and invitations
([its documentation](https://www.better-auth.com/docs/plugins/organization)). Inside the Convex
component, the plugin's tables live in the component's space and their ids do not match the app's
tables, according to [a maintainer's answer from 2025](https://github.com/get-convex/better-auth/issues/30),
which was not re-checked.

The [scope ADR](0009-one-scope-per-row-drives-permissions-and-sync.md) reads membership on every
request and syncs part of it to SQLite.

## Decision

1. **Identity and membership are separate.** Better Auth proves who the caller is. `members`,
   `teams`, `teamMembers` and `invitations` are app-owned Convex tables and the only authority on
   access. A member is keyed by the identity's issuer and subject, never by email.
2. **Roles.** Workspace: `owner`, `admin`, `member`. Team: `lead`, `member`. A workspace always has
   at least one owner.
3. **Invitations** are bound to an email, stored as a hashed token, consumed atomically, and
   accepted only by an identity whose verified email matches.
4. **One guard.** Every public function resolves the caller to a current, active member before it
   reads anything. A valid token without a current membership gets nothing.
5. **Agents are not members of teams.** An agent belongs to the member who delegates to it. On
   every call its access is that member's current access, cut down by the scopes of the key used.
   Nothing about the agent's access is stored, so nothing goes stale.
6. **Agents draft by default.** Agent writes land in changesets owned by the delegating member
   unless the key carries the publish scope.
7. **Admins do not read personal scopes.** `user:<id>` rows are readable by that member only.

## Alternatives Rejected

- **Better Auth's organization plugin as the membership authority.** Invitations and roles come
  ready, and they are security-sensitive code to write by hand. Rejected because membership would
  sit in a different table space than the data, could not be checked in the same transaction, and
  would need copying to sync to SQLite, which creates two authorities.
- **Agents as ordinary members with their own team memberships.** It matches how Linear lists
  agents as app users. Rejected because the agent would keep a team after its human was removed
  from it, and could hold more than its human does.
- **Admins read everything.** Common in trackers. Rejected for personal documents: a private
  notebook that an admin can open is not private.

## Consequences

- Invitations, role changes and last-owner protection are written and tested in this repository.
- Removing a person from a team removes their agents from it in the same instant.
- An agent that must outlive any one person has no home in this model.
- A personal document dies with access to its owner's account; workspace export cannot include it
  without the owner.
- Layer 2 of the spec cannot start until identity is available inside Convex, as the auth ADR
  already requires.

## Non-goals

- Service accounts that act without a delegating member.
- Guests, SCIM provisioning and custom roles.
- Single sign-on configuration, which stays in the auth ADR.

## Reopen Condition

Reopen when automation is needed that no single person should own (a nightly agent for the whole
team): add service accounts with their own explicit lifecycle. Reopen the plugin question if the
Convex component comes to expose organization tables as app tables with transactional access.
