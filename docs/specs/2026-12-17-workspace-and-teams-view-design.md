# Workspace and Team pages: who is where, and what each scope holds

- **Status:** proposed (2026-12-17). Tracker: [NIW2-987](https://linear.app/niway/issue/NIW2-987/rumik-workspace-and-team-pages-that-explain-who-is-where-and-what-each).
- **Design source:** the v7 canvas, page "Workspace & Teams"
  ([Rumik Workspace v7](https://claude.ai/artifact/9J9M8BwfS9bUzXNwo4HxmT)); a copy of its five
  boards is in `docs/design/v6/canvas/project/WorkspaceTeams-*.dc.html` (the folder says v6, it
  holds the v7 boards, as for NIW2-983).

## Summary (one minute)

While testing the v7 docs screen the owner could not tell the "Workspace" section from a team
section (CORE): Rumik never explains what a workspace or a team is, who belongs to each, or what a
role allows. This design adds a Workspace page and a Team overview page that every member can open,
explains the four places a doc can live (Workspace, a team, Private, shared with a team), shows "Who
can see this" on every doc, and lists each member's agents under them. To show who is in each team,
team rosters become readable by the whole workspace; the work inside a team stays private to it.
Management stays in Settings, restyled to v7, and everything ships on web and desktop.

<!-- visual: workspace-and-teams-v7 -->

## What changes

| Thing                                              | Today                                                                           | After                                                                                                                       |
| -------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| What a workspace, a team, Private and a grant mean | Never explained                                                                 | "Where things live" on the Workspace page, `(?)` beside each docs explorer section, "Who can see this" in the share popover |
| Who is in a team                                   | Visible only to its members and admins (`teamMembers` rows live in `team:<id>`) | Every active member sees every roster and lead (`teamMembers` rows live in `ws`)                                            |
| Team and workspace description                     | No field                                                                        | Optional plain text, at most 500 characters                                                                                 |
| Agents                                             | Only the delegating member sees them                                            | Every member sees each agent's name, status and teams, under its delegator; key details stay private                        |
| Pages                                              | Web: "All teams", Members settings, Team settings. Desktop: none                | Web and desktop: Workspace page, Team overview, Members settings in v7                                                      |
| What each role can do                              | Only in code and the scoped data model spec, section 2                          | One capability table in code, shown on the Workspace page and in the Invite dialog                                          |

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                   | Why                                                                                                                                                                                                                                                                                                                                                                                                                                         | Reopen when                                                                                                        | Lands in                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| 1   | Two read pages (Workspace, Team overview) that every member opens, separate from Settings, where admins and leads edit                                                                                                                                                                                                                     | The explanation must reach members who are not admins; this matches GitHub's team page and team settings. Rejected: adding descriptions to the settings screens (members never see them); a member × team matrix (audits access, explains nothing)                                                                                                                                                                                          | Members ask to edit from the read pages often enough that the split costs more than it helps                       | `workspace-and-teams.md`                   |
| 2   | A team's roster and lead are readable by every active member: `teamMembers` rows move from `team:<id>` to the `ws` scope; the team's issues, docs, statuses and labels stay in `team:<id>`                                                                                                                                                 | Linear, Notion (open and closed teamspaces) and GitHub (visible teams) all show who is in a team; a roster is not the team's work. In `ws` the replica holds it, so the desktop shows it offline. Rejected: a guarded live query (online only, a second read path); member counts only (does not answer "who"). This rewrites one sentence of the scoped data model spec, section 2 ("they do not see its content" now excludes the roster) | The workspace needs secret teams whose very membership is private (a `visibility` field)                           | `workspace-and-teams.md`, `scoped-sync.md` |
| 3   | Agents are listed under the member who delegates them, never as members, and carry no role. Every active member reads each live agent's name, status, delegator and the teams of its live keys through one guarded query, `agents:listWorkspaceAgents`; key ids, prefixes, scopes and last use stay with the delegator                     | An agent acts with its delegator's access cut down by its key and never governs, so it is not a peer of a person (Linear's app-user model would contradict that invariant). An admin needs to see what acts in a team, since suspension is the incident switch. A query and not a feed row, because the teams come from `agentKeys` (server only) and the list is small. Rejected: agents as members with a role; not showing them          | Agents get their own identity or membership (automation that outlives a person)                                    | `agents.md`                                |
| 4   | One source of copy for scopes: `scopeCopy` in `@rumik/web-ui` names and explains `ws`, `team:<id>`, `user:<id>` and a grant; the "Where things live" cards, the explorer `(?)`, the scope tooltips (NIW2-984) and "Who can see this" all read it. "Who can see this" is computed from the doc's scope, its live grants and the team roster | One wording everywhere, so the explanation cannot drift between screens. Rejected: tooltips only (NIW2-984 alone), which do not say who belongs where                                                                                                                                                                                                                                                                                       | A scope kind is added (secret teams, guests)                                                                       | `docs-bank.md`                             |
| 5   | `teams.description` and `workspaces.description`: optional plain text, trimmed, at most 500 characters, rendered as text (never Markdown or HTML). A team lead or an admin edits a team's (`updateTeam`); an admin edits the workspace's (`updateWorkspace`); empty clears it                                                              | Enough to say what a team is for; plain text needs no sanitizer. Rejected: an "About" doc linked to the team (depends on that doc's scope and needs to exist before the page helps; it can come later on top)                                                                                                                                                                                                                               | Teams ask for formatted or long descriptions                                                                       | `workspace-and-teams.md`                   |
| 6   | "What each role can do" is one table in code, `ROLE_CAPABILITIES` in `@rumik/domain/access` (actions × owner, admin, member, team lead, agent, with `yes`, `afterJoining` and `no`), shown on the Workspace page and summarized in the Invite dialog; a test checks each cell against the server's guard and policy                        | A table written by hand in the UI would drift from the rules the server enforces. Rejected: copy kept only in the UI                                                                                                                                                                                                                                                                                                                        | The rules change faster than the test can follow                                                                   | `workspace-and-teams.md`                   |
| 7   | Counts on the pages (open issues, docs, shared docs) come from the local replica and only for scopes the viewer reads. For a team the viewer is not in, the page shows the roster and "Join to see its work", never counts                                                                                                                 | No new server query, works offline, and leaks nothing about a team's work. Rejected: server-side counts for every team (would tell a non-member how much work a team has)                                                                                                                                                                                                                                                                   | Admins need counts for teams they are not in and the replica does not hold (it does today: admins read every team) | `workspace-and-teams.md`                   |
| 8   | The pages, the capability table and Members settings are shared `@rumik/web-ui` components used by both apps, as the Home and docs screens are (NIW2-983)                                                                                                                                                                                  | One implementation, the same look on web and desktop. Rejected: a web-only first version                                                                                                                                                                                                                                                                                                                                                    | A screen needs a platform-only capability                                                                          | `workspace-and-teams.md`                   |
| 9   | Navigation: clicking the workspace name in the sidebar opens the Workspace page (web `/w/$slug/workspace`, desktop tab `{kind: "workspace"}`); clicking a team opens its overview (web `/w/$slug/team/$teamKey`, desktop tab `{kind: "team", teamId}`). "All teams" is replaced by the Teams section of the Workspace page                 | One way to reach each page on both apps                                                                                                                                                                                                                                                                                                                                                                                                     | The sidebar is redesigned                                                                                          | `workspace-and-teams.md`                   |

## Layers

| #   | Goal                                                                                                                                                                                                                                                                                                 | Criteria                           | Risk      | Depends on     |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- | --------- | -------------- |
| 1   | Server: description fields, rosters in the `ws` scope (new rows and a migration of existing ones), `listTeamMembers` open to every active member, `agents:listWorkspaceAgents`, and section 2 of the scoped data model spec rewritten                                                                | AC1, AC2, AC3, AC4, AC5, AC6, AC17 | 🔴 High   | this design PR |
| 2   | Shared building blocks: `ROLE_CAPABILITIES` with its guard test, `scopeCopy`, the replica hooks (`useWorkspaceDirectory`, `useTeamOverview`, `useDocAudience`) and the presentational components (Workspace page, Team overview, "Where things live", role table, Members settings) with their tests | AC7, AC8, AC9, AC10, AC11          | 🟡 Medium | 1              |
| 3   | Web: the two routes, sidebar navigation, the `(?)` in the docs explorer, "Who can see this" in the share popover, Members settings and Invite dialog in v7, "All teams" removed                                                                                                                      | AC12, AC13, AC14, AC15             | 🟡 Medium | 2              |
| 4   | Desktop: `workspace` and `team` tab kinds, sidebar navigation, Members settings with invite, role change, suspend and remove; then the decisions go into the feature docs and this spec is deleted                                                                                                   | AC16, AC18                         | 🟡 Medium | 3              |

## Open questions

- None blocking. NIW2-984 (scope tooltips, "Drafts" renamed to "Private") is in review: if it merges
  first, layer 2 moves its tooltip strings into `scopeCopy`; if not, NIW2-984 reads `scopeCopy` when
  it rebases.

## Out of scope

- Secret or private teams, guests, sub-teams (`teams.parentTeamId` stays reserved).
- New roles or any change to what a role may do.
- Emailing invitations, an audit log of membership changes.
- An "About" doc per team.

## Failures this must protect against

- A non-member reads a team's issues, docs, statuses or labels because the roster moved to `ws`
  (the guard must still derive team access from active `teamMembers` rows of that member only).
- The migration leaves a roster row in both scopes, or none, in a replica: a member who held it in
  `team:<id>` must end with exactly one copy in `ws` and no orphan.
- An archived `teamMembers` row (a removed member) is revived or shown as a current member.
- `listWorkspaceAgents` leaks a key id, prefix, scope or last-use time, lists an archived agent, or
  lists the agents of a suspended or removed delegator; an agent key calls it.
- A suspended or removed member still appears in a roster as active.
- A description renders HTML or Markdown from a member's input.
- The Team overview shows counts or doc titles of a team the viewer cannot read.
- An admin outside a team is told they can write there (the table must say "after joining").
- The role table says one thing and the server enforces another (the guard test catches it).
- The page waits forever offline for `listWorkspaceAgents`: the agents block says it needs a
  connection and the rest renders from the replica.

## Acceptance criteria

- [ ] **AC1** `teams.description` and `workspaces.description` are optional strings; a value is trimmed, an empty one clears the field, and one over 500 characters is `VALIDATION`. A team lead or an admin sets a team's through `updateTeam`, an admin sets the workspace's through `updateWorkspace`; anyone else gets `FORBIDDEN` and an agent is refused as governance.
- [ ] **AC2** Every `teamMembers` row written after layer 1 has `scopeKey: "ws"`, and every active member's bootstrap and feed deliver every team's roster rows.
- [ ] **AC3** A migration rewrites every existing `teamMembers` row from `team:<id>` to `ws`, appending the operations that make a replica that held it in `team:<id>` end with one copy in `ws` (tested on the sync engine with a replica bootstrapped before the migration). Running it twice changes nothing; archived rows stay archived.
- [ ] **AC4** The guard's readable and writable scopes are unchanged by the move: a member not in a team still gets no issue, doc, status, label or project of that team (existing access tests plus one that runs after the migration).
- [ ] **AC5** `teams:listTeamMembers` answers for any active member, for any team, with display name, team role and member status, and never the member's email.
- [ ] **AC6** `agents:listWorkspaceAgents` returns, for each agent that is not archived and whose delegator is active: `id`, `name`, `status`, `delegatingMemberId` and `teamIds` (the union of its live keys' `teamIds`), and nothing else. An agent key gets `FORBIDDEN`. It is classified in `FUNCTION_CLASSES`.
- [ ] **AC7** `ROLE_CAPABILITIES` in `@rumik/domain/access` lists at least: read a team's work, write in a team, change a team's statuses and labels, add or remove team members, invite, suspend or remove members, change roles or connect GitHub, read someone's Private; a test drives the guard and policy for each cell and fails when one disagrees.
- [ ] **AC8** `scopeCopy` holds the name, one-line meaning and "who sees it" of `ws`, a team, Private and a grant; no other component hard-codes that copy.
- [ ] **AC9** `useDocAudience(doc)` returns the audience line for a doc ("Everyone in Niway", "Members of CORE (4) · admins can read · shared with WEB (view)", "Only you"), from the replica, and a test covers each scope with and without grants.
- [ ] **AC10** The Workspace page component renders, from fixtures: description (Edit only for admins), the four "Where things live" cards with counts the viewer can read, members with role and team chips and their agents nested under them (no role on an agent), the teams with "You're a member", "Join" (admin) or "Request to join", and the role table.
- [ ] **AC11** The Team overview component renders a member view (lead, description, members with team role, agents whose `teamIds` include the team, open issues and docs counts, docs shared in and out, Leave, Settings for leads and admins) and a non-member view (roster, lead, description, "Join to see its work" with Join or Request to join, no counts and no doc titles).
- [ ] **AC12** Web: `/w/$slug/workspace` and `/w/$slug/team/$teamKey` render those components with live data; the sidebar's workspace name and team entries lead to them; `/w/$slug/teams` redirects to the Workspace page's Teams section.
- [ ] **AC13** Web: each docs explorer section header (Workspace, a team, Shared with a team, Private) has a `(?)` that opens the Workspace page at "Where things live".
- [ ] **AC14** Web: the doc share popover shows "Who can see this" with the line from AC9.
- [ ] **AC15** Web: Members settings and the Invite dialog match the v7 "Members settings" board (role select, suspend and remove menu, pending invitations with Copy link and Revoke, team checkboxes, role summary) with today's behavior unchanged.
- [ ] **AC16** Desktop: tab kinds `workspace` and `team` open the same components; the sidebar's workspace name and team entries open them; Settings has Members with invite, role change, suspend, reactivate and remove, using the same shared component as the web.
- [ ] **AC17** Section 2 of `docs/specs/2026-12-09-scoped-data-model-design.md` says the roster is readable by every member, and the `teams` row of its section 3.1 table lists `description`.
- [ ] **AC18** The last layer moves the surviving decisions into `docs/features/workspace-and-teams.md`, `agents.md`, `docs-bank.md` and `scoped-sync.md` (`## Decisions`) and deletes this spec.

---

## Detail

### Current state (read 2026-12-17 on `main` at `517f5442`)

- `teams` (`name`, `key`, `timezone?`, `parentTeamId?`, `defaultStatusId?`) and `workspaces`
  (`name`, `slug`, `issuePrefix`, `previousPrefixes`, `timezone`, `branchNameTemplate?`) have no
  description (`packages/convex-api/convex/schema.ts`).
- `teamMembers` rows are written with `scopeKey.team(teamId)` (`convex/model/teams.ts`); the policy
  reads them with `canRead(a, row.scopeKey)` and `listTeamMembers` refuses a non-member who is not an
  admin (`model/teams.ts`, `listTeamMembers`). `members` reads as `() => true`, `teams` too.
- `agents` read and write only for the delegating member (`lib/policy.ts`, `agents`); `agentKeys`
  is server only and holds `teamIds`.
- Web screens: `routes/_authenticated/w/$slug/teams.tsx` (All teams, Join or Request to join),
  `settings/members.tsx` (roles, suspend, remove, invitations), `team/$teamKey/settings.tsx`
  (members, requests, add member, labels). Desktop tab kinds: `home`, `my-day`, `docs`,
  `team-issues`, `settings`; no members or teams screen.

### Moving rosters to `ws` (layer 1)

The guard builds a member's access from their `teamMembers` rows by index (`by_ws_member`), not by
the rows' scope, so moving the rows does not change who reads a team's work (AC4 proves it). The
move is a scope change of a root row, the same shape as `moveDoc` between `ws` and a team: the
feed of the old scope gets an `exit` and the feed of `ws` an `enter` (or the equivalent the sync
engine already uses for scope moves). The migration is an internal mutation run in batches, idempotent
by checking the current `scopeKey`. Purging a team scope on the client (a member leaves a team) must
no longer delete roster rows, which now belong to `ws`.

### Agents directory (layer 1)

`listWorkspaceAgents` reads `agents` by workspace, drops archived ones and those whose delegator is
not `active`, and for each reads its live `agentKeys` to build `teamIds`. It is a live query, so a
revoke or a suspension updates the page.

### State of the art consulted

- Linear: workspace roles Owner, Admin, Member, Guest and a team owner role; private teams hide
  their content from non-members. [Members and roles](https://linear.app/docs/members-roles),
  [Private teams](https://linear.app/docs/private-teams), [Teams](https://linear.app/docs/teams).
- Linear agents appear as app users beside people; delegating keeps the human as assignee.
  [Agents in Linear](https://linear.app/docs/agents-in-linear),
  [Assign and delegate](https://linear.app/docs/assigning-issues).
- Notion teamspaces are Open, Closed (listed, join by invitation) or Private; pages inherit the
  teamspace's access. [Intro to teamspaces](https://www.notion.com/help/intro-to-teamspaces),
  [Manage teamspaces](https://www.notion.com/help/manage-teamspaces).
- GitHub teams are visible (every org member sees members) or secret; the team page shows members,
  child teams and repositories, and settings hold the edits.
  [About teams](https://docs.github.com/en/organizations/organizing-members-into-teams/about-teams),
  [Team visibility](https://docs.github.com/en/organizations/organizing-members-into-teams/changing-team-visibility).
