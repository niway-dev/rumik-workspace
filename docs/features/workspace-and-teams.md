---
title: Workspaces, members and teams
description: Workspace roles, member status and team membership, and who sees what
lastVerified: 2026-12-10
paths:
  - packages/convex-api/convex/model
  - packages/convex-api/convex/workspaces.ts
  - packages/convex-api/convex/members.ts
  - packages/convex-api/convex/teams.ts
---

## What it does

A workspace holds members, each with a workspace role (`owner`, `admin` or `member`) and a status (`active`, `suspended` or `removed`). Teams group members with a team role (`lead` or `member`). Admins read every team; anyone else reads only the teams they belong to, and only leads or admins change a team.

## How it works

- `createWorkspace` (`model/workspaces.ts`) inserts the workspace, its issue counter, the creator as an active `owner` with `accessVersion` 1, and a first team with the creator as its `lead`.
- Admin means `owner` or `admin` (`lib/guard.ts`). Only an owner changes a role. Admins suspend, reactivate or remove members, but only an owner may act on an owner (`model/members.ts`, `requireMayActOn`).
- `assertKeepsAnOwner` (`model/access.ts`) throws `LAST_OWNER` when a change would leave no active owner. Suspended owners do not count.
- Team membership lives in `teamMembers` rows with a `lead` or `member` role. Creating a team needs an admin. Managing a team (`updateTeam`, `addTeamMember`, `setTeamMemberRole`) needs an admin or a lead of that team (`requireTeamManager`). A member may remove themselves.
- Adding a suspended member is refused. Adding a member whose team row was archived revives that row.
- Every role, status or team change bumps the member's `accessVersion` through `ctx.sys.bumpAccessVersion`, and appends one `update` operation that carries the new version. The patch never includes `email` or `userId`.
- Each mutation appends one operation per root row it writes (`member` or `teamMember`), with that row's new `rev`. A no-op, such as a role change to the current role, writes nothing.
- Removal archives: `removeMember` sets `status: "removed"` on the `members` row and sets `archivedAt` on that member's `teamMembers` rows. `removeTeamMember` sets `archivedAt` on its `teamMembers` row. No mutation deletes a row.

## Decisions

- **An admin cannot act on an owner**: only an owner may suspend or remove an owner, so an admin cannot lock out the owner. _Rejected:_ spec §2 wording, where an owner or admin acts on any member. _Reopen when:_ the owner overrules it.
- **A team may have no lead**: removing the last lead is allowed, and the team has no lead until someone adds one; admins can still manage it. _Rejected:_ blocking the last lead's removal. _Reopen when:_ a team needs an owner of record for notifications.
- **`createWorkspace` creates the first team**: the creator names it and becomes its lead, so the new workspace can be written to at once. _Rejected:_ a workspace without a team until an admin creates one. _Reopen when:_ a workspace without any team is wanted (for example an admin-only setup flow).
- **An admin writes in a team only after adding themselves**: writes need team membership, while managing the team needs no membership. _Rejected:_ admins write everywhere. _Reopen when:_ the owner chooses admins writing in every team (the rejected alternative in the plan's overview).
- **Removal archives, never deletes**: the archived row keeps the membership history, and the operations feed keeps pointing at it. _Rejected:_ deleting `teamMembers` rows. _Reopen when:_ log retention compaction exists.
