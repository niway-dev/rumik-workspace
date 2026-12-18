---
title: Workspaces, members and teams
description: Workspace roles, member status and team membership, and who sees what
lastVerified: 2026-12-17
paths:
  - packages/convex-api/convex/model
  - packages/convex-api/convex/workspaces.ts
  - packages/convex-api/convex/members.ts
  - packages/convex-api/convex/teams.ts
  - packages/convex-api/convex/invitations.ts
  - packages/convex-api/convex/joinRequests.ts
  - apps/fullstack-fn-and-convex/src/routes/_authenticated/w
  - apps/fullstack-fn-and-convex/src/routes/_authenticated/onboarding.tsx
  - apps/fullstack-fn-and-convex/src/routes/invite
  - apps/fullstack-fn-and-convex/src/components/directory
  - apps/fullstack-fn-and-convex/src/components/workspace-settings
  - apps/desktop-tauri/src/features/directory
  - packages/domain/src/access
  - packages/sync-react/src/roster.ts
  - packages/sync-react/src/workspace-directory.ts
  - packages/sync-react/src/team-overview.ts
  - packages/web-ui/src/components/rumik/directory
---

## What it does

A workspace holds members, each with a workspace role (`owner`, `admin` or `member`) and a status (`active`, `suspended` or `removed`). Teams group members with a team role (`lead` or `member`). Admins read every team; anyone else reads only the teams they belong to, and only leads or admins change a team.

## How it works

- `createWorkspace` (`model/workspaces.ts`) inserts the workspace, its issue counter, the creator as an active `owner` with `accessVersion` 1, and a first team with the creator as its `lead`. Every new team, this one included, also gets its seven default statuses (`issues.md`).
- Admin means `owner` or `admin` (`lib/guard.ts`). Only an owner changes a role. Admins suspend, reactivate or remove members, but only an owner may act on an owner (`model/members.ts`, `requireMayActOn`).
- `assertKeepsAnOwner` (`model/access.ts`) throws `LAST_OWNER` when a change would leave no active owner. Suspended owners do not count.
- Team membership lives in `teamMembers` rows with a `lead` or `member` role. Creating a team needs an admin. Managing a team (`updateTeam`, `addTeamMember`, `setTeamMemberRole`) needs an admin or a lead of that team (`requireTeamManager`). A member may remove themselves. Every `teamMembers` row lives in the `ws` scope, so any member reads every roster (`teams:listTeamMembers` returns display name, role and status, never email); the team's issues, docs, statuses and labels stay in `team:<id>`. Existing rows move with `teamRosterMigration:moveTeamMembersToWs`, which an operator runs once after the deploy.
- `teams` and `workspaces` carry an optional plain-text `description` of at most 500 characters (trimmed; empty clears). A team lead or admin sets a team's, an admin the workspace's; an agent never.
- Adding a suspended member is refused. Adding a member whose team row was archived revives that row.
- Every role, status or team change bumps the member's `accessVersion` through `ctx.sys.bumpAccessVersion`, and appends one `update` operation that carries the new version. The patch never includes `email` or `userId`.
- Each mutation appends one operation per root row it writes (`member` or `teamMember`), with that row's new `rev`. A no-op, such as a role change to the current role, writes nothing.
- Suspending or removing a member also revokes every agent key of every agent they delegate, in the same mutation (`ctx.sys.revokeAgentKeysOfMember`); reactivating the member does not restore them, and archiving an agent revokes its keys (see [agents](agents.md)).
- Removal archives: `removeMember` sets `status: "removed"` on the `members` row and sets `archivedAt` on that member's `teamMembers` rows. `removeTeamMember` sets `archivedAt` on its `teamMembers` row. No member or team mutation deletes a row (cancelling a join request does, see below).

## Invitations

A workspace grows only through invitations (`invitations.ts`, `model/invitations.ts`). An admin creates one for an email, a role (`member`, or `admin` when the admin is an owner) and up to 20 live teams. The admin builds the link from the returned token and shares it; nothing is emailed.

- The token is 32 random bytes (`lib/tokens.ts`). It is returned once, by `createInvitation`. Only its SHA-256 hex is stored in `invitations.tokenHash`, so the database never holds a usable token (the one exception is the scheduled email job on a deployment with a real mail provider; see the gotcha in `auth.md`).
- An invitation is single use, bound to the lowercased verified email it was issued to, and expires after 7 days. Creating a new invitation for the same email revokes every earlier unaccepted one.
- `previewInvitation` is a public query for a caller who is not a member yet: with the token it returns the workspace name, the role, the inviter's display name, an email hint (`a***@example.com`) and an `expired` flag, and `null` for an unknown, revoked or accepted token. `acceptInvitation` needs a verified identity whose email equals the invited one. Both are in `lib/publicAllowlist.ts` with their reason.
- Accepting inserts a new member row (`accessVersion` 1) and a `teamMembers` row for each invited team that is still live, writing their `create` operations. A suspended member gets `MEMBER_REVOKED`, an active one `ALREADY_MEMBER` (the invitation stays pending). A `removed` row never blocks: the person gets a new member id.

## Join requests

A member asks to join a team they are not in (`joinRequests.ts`, `model/joinRequests.ts`), with an optional message of at most 500 characters. A request goes `pending`, then `approved` or `declined`; only a pending one blocks asking again.

- Only the requester, the team's lead and admins can read a request. The table is `serverOnly` and never synced; `listMyJoinRequests` never returns `decidedBy`.
- The requester cancels a pending request, which deletes the row. A lead or an admin decides it. Approving inserts the `teamMembers` row (or revives an archived one) and raises the requester's access version by 1; it is refused for a requester who is no longer active or already in the team. Declining skips those two checks, so a request left by a removed member can still be cleared.

## Web screens

The web app (`apps/fullstack-fn-and-convex`) shows this model in these routes: `/onboarding` (four stone steps: you, workspace, first team, time zone, with a live preview of what will be created; the last step creates the workspace and its first team; every step shows "Signed in as <email>" with Sign out, and a person who already has a workspace sees the title "New workspace" and a link back to their workspaces; a taken slug or team key (`CONFLICT` with a `field`) returns to the step that owns the field and says so under it, any other error is a toast), `/w/$slug` (layout with the v5 sidebar, plus the Home dashboard below), `/w/$slug/workspace` and `/w/$slug/team/$teamKey` (the pages below; `/w/$slug/teams` redirects to the Workspace page's Teams section), `/w/$slug/team/$teamKey/settings`, `/w/$slug/settings/general` (admin form over `updateWorkspace` for workspace name, time zone and `branchNameTemplate` with live branch preview; read-only summary for members), `/w/$slug/settings/members` (members table and invitations with honest email-delivery copy plus copyable invite link; `createInvitation` currently returns only `{ invitationId, token }` with no email-dispatch boolean, so the UI notes that email is sent when email delivery is enabled on the deployment) and the public `/invite/$token` (shows the currently signed-in email and a "Sign out & switch account" button that keeps the visitor on `/invite/$token` when signed into the wrong account). Public legal pages live at `/privacy` and `/terms` on `app.rumik.dev` and are linked from the `rumik.dev` landing footer (`apps/web`). `/` redirects unauthenticated visitors to `/auth/login`, and forwards a signed-in user to the first workspace by name, to `/onboarding` when there is none, or shows a retry / sign-out recovery screen if `listMyWorkspaces` fails.

- `useWorkspaceBySlug` and `useTeamByKey` (`hooks/use-workspace.ts`) resolve the URL against the live `listMyWorkspaces` and `listTeams` queries, so a role, team or access change shows without a reload.
- The layout sends the user to `/` when `listTeams` or `getWorkspace` throws `MEMBER_REVOKED`, or when a workspace it already showed leaves `listMyWorkspaces`.
- Mutations use `useMutation` from `convex/react` and report failures with `errorMessage` (`lib/convex-errors.ts`), which maps each `ErrorCode` to English copy.
- Sign-in and sign-up accept `?redirect=`; `safeRedirect` (`lib/redirect.ts`) keeps only a same-origin path, so `//host` and `/\host` are dropped.
- The invitation preview is one HTTP call (`ConvexHttpClient`), not a live query: see the `expectAuth` gotcha in `auth.md`.

## Home (`/w/$slug`)

The workspace Home is a "My work" dashboard, read entirely from the local replica (`useHome` in `packages/sync-react/src/home.ts`); it adds no Convex query and no server index. Top to bottom: a greeting with a one-line summary, the quick actions (New issue `C`, New doc, Search `⌘K`), then two columns.

- **Assigned to me:** the viewer's open issues across every warm team, grouped by status (started, review, unstarted, backlog), as `IssueRow`s; a row opens the peek. A link goes to My day.
- **Recently updated in my teams:** the 10 newest issues by `updatedAt`, with the assignee avatar and a relative time.
- **Agent leases:** issues with a live lease (cyan chip, agent name, minutes left). Hidden when there is none; an expired lease drops out through the clock.
- **Recent docs:** the 5 newest live docs across workspace, team and private scopes. Hidden when there is none.
- **Your teams:** the teams the viewer belongs to, with their open-issue count.

Every block has an empty state that names the next step, and the screen shows skeletons until the `ws` and `user:` scopes have a cursor.

## Workspace and Team pages

Two read pages that every active member opens, separate from Settings (where admins and leads edit). They are shared `@rumik/web-ui` components (`components/rumik/directory`) that take data and callbacks only and never call Convex; each app feeds them from the replica through `@rumik/sync-react` (`useWorkspaceDirectory`, `useTeamOverview`) and adds the few live reads and writes the replica cannot hold. `undefined` from a live read means offline or loading: the page then says what needs a connection and renders the rest.

- **Workspace page** (web `/w/$slug/workspace`, desktop tab `{ kind: "workspace" }`): the description (Edit for admins), "Where things live" (four cards from `scopeCopy`: Workspace, a team, Private, shared with a team, with the counts the viewer may read), the members with role, team chips and their agents nested under them, the teams with "You're a member", Join (admin) or Request to join, and "What each role can do".
- **Team overview** (web `/w/$slug/team/$teamKey`, desktop tab `{ kind: "team", teamId }`): a member sees the lead, description, roster, agents acting in the team, open issue and doc counts, docs shared in (from the replica's grant shells) and out (from `docGrants:listDocGrants`, one query per doc, online only), Leave, and Settings for leads and admins. A non-member sees the roster and "Join to see its work" with no counts or doc titles. An admin outside the team sees "Join to load its work here" and Join, plus (on the web only) a link to its issues: the desktop reads issues only from warm scopes, so it omits the link.
- **Members settings** is the same shared component on both apps: invite, role select, suspend, restore, remove, pending invitations and the role summary. The web mounts it at `/w/$slug/settings/members`, the desktop inside the Settings tab. `onInvite` may return a promise; resolving `false` keeps the dialog open with what was typed.
- **Role table.** `ROLE_CAPABILITIES` in `@rumik/domain/access` is the one table of actions × owner, admin, member, team lead and agent (each cell `yes`, `no` or `yes` with a condition). A test runs one scenario per row through the model entry points, so the copy cannot drift silently from the rules the server enforces.
- **Counts** come from the replica and only for warm scopes (`ws`, `user:` and the teams the viewer is in); a team the viewer is not in shows no counts.
- **Navigation.** The sidebar's workspace name opens the Workspace page and each team's `Overview` row its overview, on both apps (`nameLink` and `options.directory` in `workspace-nav.ts`; the desktop resolves the `workspace` and `team` targets to tab kinds). The desktop's Overview tab is a different place from the team's issues (`overview:<teamId>` in `dedupKey`). The desktop has no team settings screen: Settings on a team's overview opens the web's.
- The desktop's writes (join, leave, request, description, members) are live mutations over the sync provider's client, never outbox items; offline they refuse with "This needs a connection." instead of waiting for a reconnect.

## Decisions

- **`/onboarding` stays reachable for people who already have a workspace, and always shows the account:** the sidebar's "Create workspace" opens it, and a wrong Google account (no workspace, slug already used by the other account) is the usual way to land there by surprise. So it shows the email and a Sign out on every step. An error that names a `field` (today the `CONFLICT` for a slug or team key, and the slug `VALIDATION`) carries it in `ErrorData.field` (with field-specific copy in `convex/lib/errors.ts` shared by web and desktop), so the wizard jumps back to the step that owns the field instead of toasting on the last step. Sign out from here empties no replica, because none is open on this route. _Rejected:_ redirecting away from onboarding when a workspace exists (breaks Create workspace); keeping the generic "That name or key is already taken." toast. _Reopen when:_ the wizard gains a field the server can reject with a `field` the map in `onboarding-wizard.tsx` does not know, or onboarding moves out of the authenticated area.
- **An admin cannot act on an owner**: only an owner may suspend or remove an owner, so an admin cannot lock out the owner. _Rejected:_ spec §2 wording, where an owner or admin acts on any member. _Reopen when:_ the owner overrules it.
- **A team may have no lead**: removing the last lead is allowed, and the team has no lead until someone adds one; admins can still manage it. _Rejected:_ blocking the last lead's removal. _Reopen when:_ a team needs an owner of record for notifications.
- **`createWorkspace` creates the first team**: the creator names it and becomes its lead, so the new workspace can be written to at once. _Rejected:_ a workspace without a team until an admin creates one. _Reopen when:_ a workspace without any team is wanted (for example an admin-only setup flow).
- **An admin writes in a team only after adding themselves**: writes need team membership, while managing the team needs no membership. _Rejected:_ admins write everywhere. _Reopen when:_ the owner chooses admins writing in every team (the rejected alternative in the plan's overview).
- **Removal archives, never deletes**: the archived row keeps the membership history, and the operations feed keeps pointing at it. _Rejected:_ deleting `teamMembers` rows. _Reopen when:_ log retention compaction exists.
- **Trial caps exist only when `TRIAL_SANDBOX_MODE` is exactly `"true"`**: `convex/lib/trialQuotas.ts` caps workspaces per person (1), active members plus pending invitations per workspace (3), issues (500), docs (50) and refuses agents and agent keys, with `TRIAL_LIMIT_REACHED`; a BYOC or self-hosted deployment leaves the variable unset and has no cap. The cap is read from the workspace counters and counts archived rows too, so archiving does not free quota; a malformed `TRIAL_MAX_*` override keeps the default cap, never lifts it. _Rejected:_ a per-plan billing table (the sandbox is one fixed policy). _Reopen when:_ the managed cloud needs paid tiers.
- **Cancelling a join request deletes the row**: the table is never synced, so no history is lost, and the schema keeps three statuses. _Rejected:_ a `canceled` status. _Reopen when:_ requests need an audit trail.
- **Suspending or removing a member revokes their agents' keys, and reactivation brings none back**: suspension is the incident switch, so keys minted before it must not return silently. _Rejected:_ relying on the member-status check at call time (the keys would work again on reactivation). _Reopen when:_ admins need to suspend without revoking (a short leave).
- **Invitations are shared by link, not emailed**: the admin copies the link, so no email service is required. _Rejected:_ sending the invitation from Convex. _Reopen when:_ the product wires an email provider.
- **Home reads the replica and keeps only bounded slices:** the dashboard reuses the data every screen already syncs, and `readHomeSnapshot` keeps the viewer's open issues, the 10 newest issues, leased issues and the 5 newest docs, so a large workspace does not grow the screen's memory. _Rejected:_ a `getHome` Convex query or a server index (a second source of truth that would not work offline and would need its own access tests). _Reopen when:_ a block needs data the replica does not carry (for example notifications once an inbox ships).
- **Two read pages, separate from Settings:** the explanation must reach members who are not admins, as GitHub's team page and team settings do. _Rejected:_ descriptions inside the settings screens (members never see them); a member × team matrix (audits access, explains nothing). _Reopen when:_ members ask to edit from the read pages often enough that the split costs more than it helps.
- **A team's roster and lead are readable by every active member, so `teamMembers` rows live in `ws`:** Linear, Notion (open and closed teamspaces) and GitHub (visible teams) all show who is in a team, and a roster is not the team's work. In `ws` the replica holds it, so the desktop shows it offline. Every writer (create, revive, role change, archive, through `addTeamMember`, `setTeamMemberRole`, `removeTeamMember`, `removeMember`, `acceptInvitation`, join approval) writes in `ws`, and `teamRosterMigration:moveTeamMembersToWs` moved the existing rows. The guard still derives team access from the member's own active rows, so a non-member reads none of the team's issues, docs, statuses or labels. _Rejected:_ a guarded live query (online only, a second read path); member counts only (does not answer "who"). _Reopen when:_ the workspace needs secret teams whose very membership is private (a `visibility` field).
- **`description` on `teams` and `workspaces` is optional plain text, trimmed, at most 500 characters, rendered as text:** enough to say what a team is for, and plain text needs no sanitizer. A lead or admin edits a team's (`updateTeam`), an admin the workspace's (`updateWorkspace`); empty clears it. _Rejected:_ an "About" doc linked to the team (depends on that doc's scope and must exist before the page helps). _Reopen when:_ teams ask for formatted or long descriptions.
- **"What each role can do" is one table in code (`ROLE_CAPABILITIES`), shown on the Workspace page and summarized in the Invite dialog:** the conditions say what three plain values could not (leaving a team vs removing someone, admins and owners, agents and Private). _Rejected:_ copy kept only in the UI; an exhaustive guard-equivalence test (the rules live in the model too, not only in the guard and policy). _Reopen when:_ the rules change faster than the scenarios can follow.
- **Counts on the pages come from the local replica and only for warm scopes:** no new server query, works offline, and tells a non-member nothing about a team's work. For a team the viewer is not in the page shows the roster and "Join to see its work"; for an admin outside it, "Join to load its work here" and, on the web, a link to the team's issues (read through the live queries; the desktop reads issues only from warm scopes, so it has no link). _Rejected:_ server-side counts for every team (would tell a non-member how much work a team has). _Reopen when:_ admins need counts for teams they have not joined.
- **The pages, the capability table and Members settings are shared `@rumik/web-ui` components used by both apps:** one implementation and the same look on web and desktop. _Rejected:_ a web-only first version. _Reopen when:_ a screen needs a platform-only capability.
- **Navigation is the workspace name and the team rows of the sidebar, on both apps:** web `/w/$slug/workspace` and `/w/$slug/team/$teamKey`, desktop tabs `workspace` and `team`; "All teams" became the Teams section of the Workspace page. _Rejected:_ a second entry point per page. _Reopen when:_ the sidebar is redesigned.
- **Wrong-account invite errors match `FORBIDDEN` + `"another email"` on `/invite/$token` until `acceptInvitation` emits a structured reason code:** `packages/convex-api/convex/model/invitations.ts` throws `FORBIDDEN` with the English message `"This invitation was issued to another email"` without a distinct error code or `reason` field, so `acceptErrorCopy` in `routes/invite/$token.tsx` matches that substring to show account-switching guidance. _Rejected:_ changing the Convex error contract in a web-only UX PR, or showing a generic forbidden message that hides why acceptance failed. _Reopen when:_ `acceptInvitation` returns a structured `reason` or dedicated error code (or localized server errors are introduced, which would break the substring match).
- **General settings diffs against the opening/last-saved baseline instead of the live `workspace` prop:** `GeneralSettingsForm` tracks a `baseline` snapshot of `name`, `timezone`, and `branchNameTemplate` and sends only fields changed relative to `baseline`, so a concurrent edit by another admin arriving through the live Convex query never turns an untouched field into a dirty diff that silently overwrites their change. _Rejected:_ diffing against the live `workspace` prop (an untouched field would diverge from the prop on another admin's update and overwrite it on submit), or resetting the whole form on every prop update (wipes in-progress typing). _Reopen when:_ workspace settings adopt explicit optimistic-concurrency revision checks on `updateWorkspace`.
