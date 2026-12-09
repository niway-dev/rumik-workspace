- **Status:** proposed (2026-12-09). Tracker: [NIW2-956](https://linear.app/niway/issue/NIW2-956/rumik-design-the-scoped-data-model-teams-issues-sprints-docs-bank).
- **ADRs:**
  - [One scope per row drives permissions and sync](../adr/0009-one-scope-per-row-drives-permissions-and-sync.md)
  - [Issue keys are workspace-wide and survive team moves](../adr/0010-issue-keys-are-workspace-wide-and-survive-team-moves.md)
  - [Convex holds a document's truth and the desktop mirrors it to files](../adr/0011-convex-holds-document-truth-with-a-file-mirror.md)
  - [Membership lives in app tables and agents are delegated actors](../adr/0012-membership-in-app-tables-and-agents-as-delegated-actors.md)
  - [GitHub events fire team rules through a per-deployment app](../adr/0013-github-events-fire-team-rules-through-a-per-deployment-app.md)

## Summary (one minute)

The approved [v5 design](../design/v5/README.md) shows teams, issues, saved views, drafts and a docs tree, and the repository has no data model for any of it. This spec defines that model for Convex and its SQLite replica. Every row belongs to one scope: the workspace, a team, or a user. That scope decides who reads the row and which devices hold a copy. Issues keep one workspace-wide key when they move between teams. Documents live in Convex and are mirrored to Markdown files that agents edit; a file edit becomes a private draft. GitHub pull requests and issues move Rumik issues through rules each team configures.

```mermaid
---
title: Which scope does each thing belong to? (proposal)
---
erDiagram
  WORKSPACE ||--o{ TEAM : has
  WORKSPACE ||--o{ MEMBER : has
  MEMBER }o--o{ TEAM : "joins"
  TEAM ||--o{ ISSUE : "team scope"
  TEAM ||--o{ SPRINT : "team scope"
  SPRINT |o--o{ ISSUE : "holds"
  ISSUE ||--o{ EXTERNAL_LINK : "GitHub PR or issue"
  DOC {
    string scopeKey "ws, team or user"
  }
  VIEW {
    string scopeKey "ws, team or user"
  }
```

## What changes

| Thing             | Today                                                | After                                                                         |
| ----------------- | ---------------------------------------------------- | ----------------------------------------------------------------------------- |
| Tenancy           | `workspaceId` is the only boundary in the ADRs       | `workspaceId` stays the tenant; a `scopeKey` per row adds team and user scope |
| Sync feed         | One workspace-wide feed, no filter per reader        | Feed filtered by scope, with a cursor per scope and exit and enter events     |
| Teams and members | Not defined anywhere                                 | Workspace, members, teams, roles and invitations in Convex tables             |
| Issue key         | "Mutable alias per workspace/project", no team story | One workspace counter; the key never changes on a team move                   |
| Documents         | Markdown is an export format                         | Convex is the truth; the desktop keeps a `.md` mirror that feeds drafts       |
| Agents            | A key bound to a delegating user                     | Access is the delegator's current access intersected with the key's scopes    |
| GitHub            | Named as an external tool, no model                  | Links, a webhook inbox and per-team rules that move issues                    |

## Decisions

| #   | Decision                                                                                             | Why                                                                                                     | ADR                      |
| --- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------ |
| 1   | Every root row carries one `scopeKey`: `ws`, `team:<id>` or `user:<id>`                              | One rule covers team content, the three document levels, view visibility and private drafts             | 0009 (new)               |
| 2   | Children inherit the scope of their root; a scope change writes an exit event and an enter event     | A move costs a constant number of writes, and old readers learn they must delete                        | 0009 (new)               |
| 3   | Each member has an access version; a client reconciles its scopes before it syncs anything           | Membership changes while a device is offline                                                            | 0009 (new)               |
| 4   | Issue keys are workspace-wide and survive a team move                                                | Spec files and `[[RMK-N]]` links are named after the key                                                | 0010 (new)               |
| 5   | Convex holds a document's truth; the desktop mirrors it to `.md`; a file edit is a private changeset | The web has no disk, and a file writer must not borrow publish rights                                   | 0011 (new)               |
| 6   | Members, teams, roles and invitations are app-owned Convex tables                                    | Access is checked in the same transaction as the data and syncs to SQLite                               | 0012 (new), applies 0005 |
| 7   | An agent is a delegated actor, never a team member                                                   | Revoking the human revokes the agent at once                                                            | 0012 (new)               |
| 8   | A sprint belongs to one team; an issue is in at most one sprint; a team move drops it                | The team owns its cadence                                                                               | —                        |
| 9   | Calendar is a view layout over dates, with no calendar entity                                        | Dates keep one source: the issue, the sprint and the project                                            | —                        |
| 10  | Each deployment registers its own GitHub App; no central relay                                       | The architecture forbids mandatory calls to a Niway service                                             | 0013 (new)               |
| 11  | GitHub events create links and fire per-team rules; fields are not synced                            | "Close it, or whatever the user wants" is a rule, and field sync is where loops and conflicts come from | 0013 (new)               |
| 12  | Rules run on the server against current state, and the integration writes live as its own actor      | GitHub does not order deliveries and does not retry failed ones                                         | 0013 (new)               |

## Layers

| #   | What it builds                                                                                         | Criteria               | Risk      | Depends on |
| --- | ------------------------------------------------------------------------------------------------------ | ---------------------- | --------- | ---------- |
| 1   | Spike: Markdown round trip for the editor schema, and file edit to private changeset                   | AC1, AC11              | 🔴 High   | —          |
| 2   | Contract: schema, scope helpers, the membership guard, the operation shape; workspaces, members, teams | AC2, AC3, AC5          | 🟡 Medium | —          |
| 3   | Issues core: statuses, labels, projects, issues, keys, private drafts, scoped sync to SQLite           | AC4, AC6               | 🔴 High   | 2          |
| 4   | Moving an issue between teams                                                                          | AC7, AC8               | 🟡 Medium | 3          |
| 5   | Saved views, pins, default view, calendar layout                                                       | AC9                    | 🟢 Low    | 3          |
| 6   | Sprints and rollover                                                                                   | AC14                   | 🟢 Low    | 3          |
| 7   | Docs bank and the file mirror                                                                          | AC10, AC11             | 🔴 High   | 1, 3       |
| 8   | Agents: delegated keys and leases                                                                      | AC12, AC13             | 🟡 Medium | 3          |
| 9   | GitHub integration: app setup, webhook inbox, links, rules, outbound actions                           | AC15, AC16, AC17, AC18 | 🟡 Medium | 3          |

## Open questions

Each has a default that applies unless the owner changes it.

1. **What "calendar" means.** Default: a layout of a saved view that places issues by due date and sprints as ranges. No meetings, no Google Calendar sync. An ICS feed is a later addition.
2. **The name.** Default: `sprint` everywhere, in code and in the interface. Linear says "cycle" and GitHub says "iteration".
3. **Default GitHub rules for a linked GitHub issue.** Default: both directions on. Closing it on GitHub completes or cancels the Rumik issue; completing the Rumik issue closes it on GitHub. Each rule can be changed or turned off per team.
4. **Writing in a public team you have not joined.** Default: any workspace member can create and edit issues there; only a lead or an admin changes the team's settings.
5. **Reviewers on a private changeset.** The [drafts ADR](../adr/0003-confluence-style-private-drafts-and-changesets.md) allows optional `reviewerIds`. Default: left out, because sharing one object with named people needs the grants table this spec defers.
6. **What the mirror folder holds.** Default: personal documents, workspace documents and the documents of joined teams, with a switch per scope.
7. **Managed cloud.** Default: the operator of a shared deployment registers one GitHub App for it, and each workspace installs that app.

## Out of scope

- Guests and sharing one issue or document with a named person (a future `grants` table).
- Behavior for sub-teams. `teams.parentTeamId` is reserved and unused.
- Syncing title, description, comments, labels or assignees with GitHub.
- GitLab and other providers. The link and rule tables are provider-neutral so one can be added.
- External calendar sync, ICS feeds, meetings.
- Sprint analytics (burndown, velocity), milestones, initiatives, roadmaps.
- Notifications and the Inbox model.
- Workspace-level views and views shared by link.
- Moving Better Auth from Postgres into Convex and replacing `rusqlite`. Both are drift from accepted or proposed ADRs; layer 2 depends on the first and says so.

## Failures this must protect against

None of these has been observed: the product is not built. They are risks, most found by an adversarial review of the first four decisions.

1. A file edited by a draft-only agent becomes live because the desktop publishes it with the human's session.
2. An agent keeps reading a team after its delegating member was removed from it.
3. A reader who can see team A but not team B keeps an issue in SQLite forever after it moved to B.
4. A move rewrites thousands of comments in one transaction and fails, or leaves the issue half moved.
5. A stale file save silently reverts an edit someone made on the web in between.
6. Converting a document to Markdown and back drops callouts, properties or block identity.
7. A workspace-scoped project row reveals counts of issues in a private team.
8. A moved issue keeps a status or label that only the source team has.
9. A device that was offline while its member lost a team keeps that team searchable.
10. A removed member with a still-valid token keeps reading because one function skipped the guard.
11. An invitation is accepted by someone who merely claims the invited email.
12. A forged or replayed webhook moves issues.
13. Webhooks arriving out of order leave an issue In Progress after its pull request merged.
14. A failed delivery is never retried by GitHub and the issue never moves.
15. A rule that closes the GitHub issue triggers the rule that completes the Rumik issue, in a loop.
16. A stranger opens a pull request from a fork that says "Fixes RMK-12" and moves the issue.
17. A linkback comment on a public repository leaks the title of an issue from a private team.
18. A rule fires on an unpublished draft.

## Acceptance criteria

- [ ] **AC1** Every block type in the supported Markdown schema survives editor → `.md` → editor with the same structure, proven by a round-trip test suite; constructs outside the schema are listed and rejected on import.
- [ ] **AC2** Every public Convex function goes through one membership guard; a test enumerates the exported functions and fails on any that skips it, and a table missing from the policy is denied by default.
- [ ] **AC3** A member who cannot read private team B receives no row and no feed event of B from any query; a test with two members proves it.
- [ ] **AC4** Removing a member from a private team raises their access version; on the next sync the client deletes that scope from SQLite before it applies or pushes anything, and the server rejects a queued write to that scope.
- [ ] **AC5** The last owner cannot be removed or demoted, and an invitation can only be accepted by the verified email it was issued to.
- [ ] **AC6** An issue created offline shows `DRAFT` and receives its `RMK-<n>` key on publish; two clients publishing at the same time receive different numbers.
- [ ] **AC7** Moving an issue from team A to team B keeps its key and logical id; a reader of A who cannot read B loses the issue and its comments from SQLite through an exit event that carries only the id; the move writes a constant number of rows whatever the number of comments.
- [ ] **AC8** A move maps the status by category and the labels by name, drops the sprint and records each change in the activity; it is refused when the mover lacks rights in either team or when an agent lease is active.
- [ ] **AC9** A private view is never returned to another member, a team view is returned to those who can read the team, and pins and the default view are stored per member.
- [ ] **AC10** A personal document is not readable by a workspace owner or admin through any function; a team document is readable by those who can read the team; a workspace document by every member.
- [ ] **AC11** Editing a mirrored `.md` file on disk creates a private changeset against the revision the file was exported from; nothing becomes live until Publish; an edit made on a stale revision shows as a conflict in the review diff; a file whose base revision is unknown becomes an unresolved draft.
- [ ] **AC12** After the delegating member loses access to team B, the agent's next call on B's data is denied; an agent whose key lacks the publish scope cannot publish.
- [ ] **AC13** An agent lease can be claimed, renewed by heartbeat and released, expires by itself, and a second claim while it is active is refused.
- [ ] **AC14** An issue belongs to at most one sprint; closing a sprint moves its unfinished issues to the next one; the calendar layout shows issues by due date and sprints as date ranges without a separate calendar entity.
- [ ] **AC15** A GitHub webhook with a bad signature is rejected; the same delivery id is processed once; the same set of events delivered in any order ends in the same state, proven by a test that replays permutations.
- [ ] **AC16** With the default rules, merging the last closing pull request moves the issue to the team's completed status; with the rule set to "no action" nothing moves; closing a linked GitHub issue as not planned cancels the Rumik issue; completing the Rumik issue closes the GitHub issue when that rule is on, with one outbound call and no loop.
- [ ] **AC17** A pull request in a repository that is not linked to the issue's team creates no link; a pull request from a fork by an author with no linked member fires no rule before it is merged.
- [ ] **AC18** Automation rules never run on draft operations; they run when the changeset is published.

---

# Detail

Everything below supports the block above and makes no decision the tables lack. Nothing here is
implemented: the apps and packages are still the template's Todo starter.

## 1. Vocabulary

| Word      | Meaning                                                                                                      |
| --------- | ------------------------------------------------------------------------------------------------------------ |
| Workspace | The organization and the tenant. "Niway" is one workspace. `workspaceId` is on every table.                  |
| Team      | A group inside a workspace with its own issues, statuses, labels, sprints, views and documents.              |
| Member    | A person in a workspace. Distinct from the auth identity (`userId`), as the hub's domain-modeling page asks. |
| Scope     | Where a row lives: `ws`, `team:<teamId>` or `user:<memberId>`. Always read together with `workspaceId`.      |
| Root      | A row that carries a `scopeKey`: issue, doc, project, view, sprint, status, label, changeset.                |
| Child     | A row that belongs to a root and inherits its scope: comment, attachment, body, revision, link, relation.    |
| Actor     | Who performs an operation: a member, an agent or an integration. Written as `{ kind, id }`.                  |
| Operation | One entry of the log from the [logical IDs ADR](../adr/0001-logical-ids-and-operation-model.md).             |
| Changeset | A private draft from the [drafts ADR](../adr/0003-confluence-style-private-drafts-and-changesets.md).        |
| Sprint    | A time box of one team. The same concept other tools call cycle or iteration.                                |

## 2. Who reads and who writes

A member's readable scopes are: `ws`, their own `user:<id>`, every public team, and each private
team they belong to. The guard computes this set once per request from `members` and `teamMembers`.

| Action                                             | Who                                                              |
| -------------------------------------------------- | ---------------------------------------------------------------- |
| Read a public team's rows                          | Any member of the workspace                                      |
| Read a private team's rows                         | Members of that team only. Workspace admins are not an exception |
| Create and edit issues, comments, docs in a team   | Anyone who can read the team                                     |
| Change a team's statuses, labels, sprints, rules   | The team's lead, or a workspace admin who can read the team      |
| Add or remove team members, make a team private    | The team's lead or a workspace admin                             |
| Invite, suspend or remove workspace members        | Workspace owner or admin                                         |
| Change roles, delete the workspace, connect GitHub | Workspace owner                                                  |
| Read a `user:<id>` row                             | That member only                                                 |
| Move an issue from team A to team B                | A member who can write in both, or an admin who can read both    |

An admin can add themselves to a private team; that is a visible membership change, not a silent
read. Reading and writing are checked separately from authentication: a valid token proves identity
and nothing else.

## 3. Entities

Every table has `workspaceId`. A root also has `id` (the logical id), `scopeKey`, `rev`,
`createdAt`, `updatedAt`, `archivedAt?` and `createdBy` (an actor). Field lists name what matters
for the model, not every column.

### 3.1 People and access

```mermaid
---
title: Who can act in a workspace? (proposal)
---
erDiagram
  WORKSPACE ||--o{ MEMBER : has
  WORKSPACE ||--o{ TEAM : has
  WORKSPACE ||--o{ INVITATION : issues
  MEMBER ||--o{ TEAM_MEMBER : "belongs through"
  TEAM ||--o{ TEAM_MEMBER : groups
  MEMBER ||--o{ AGENT : "delegates to"
  AGENT ||--o{ AGENT_KEY : "authenticates with"
  MEMBER {
    string role "owner, admin or member"
    int accessVersion "rises when access changes"
  }
  TEAM {
    bool private "members only"
  }
  AGENT_KEY {
    string scopes "never more than the member"
  }
```

| Table                | Scope                                | Fields                                                                                                                     |
| -------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `workspaces`         | —                                    | `name`, `slug`, `issuePrefix` (`RMK`), `nextIssueNumber`                                                                   |
| `members`            | `ws`                                 | `userId` (issuer + subject of the identity), `role`, `status` (active, suspended, removed), `accessVersion`, `displayName` |
| `teams`              | `ws`                                 | `name`, `key` (the chip, `DV`), `private`, `parentTeamId?` (reserved), `defaultStatusId`                                   |
| `teamMembers`        | `ws`, or the team when it is private | `teamId`, `memberId`, `role` (lead, member)                                                                                |
| `invitations`        | —                                    | `email`, `role`, `teamIds`, `tokenHash`, `invitedBy`, `expiresAt`, `acceptedAt?`, `revokedAt?`. Never synced               |
| `agents`             | `ws`                                 | `delegatingMemberId`, `name`, `status`                                                                                     |
| `agentKeys`          | —                                    | `agentId`, `keyHash`, `scopes`, `expiresAt`, `revokedAt?`. Never synced                                                    |
| `externalIdentities` | `ws`                                 | `memberId`, `provider`, `externalUserId`, `login`. Links a member to their GitHub account                                  |

The `teamMembers` rows of a private team are in that team's scope, so outsiders do not learn who is
in it. The team row itself stays in `ws` with its name visible; hiding a team's existence is
out of scope.

### 3.2 Issues and what surrounds them

```mermaid
---
title: What does an issue relate to? (proposal)
---
erDiagram
  TEAM ||--o{ STATUS : defines
  TEAM ||--o{ SPRINT : runs
  STATUS ||--o{ ISSUE : "current state"
  SPRINT |o--o{ ISSUE : holds
  PROJECT |o--o{ ISSUE : groups
  ISSUE |o--o{ ISSUE : "parent of"
  ISSUE ||--o{ COMMENT : "inherits scope"
  ISSUE ||--o{ EXTERNAL_LINK : "PR or GitHub issue"
  ISSUE |o--o| DOC : spec
  ISSUE {
    int number "RMK-n, empty while a draft"
    string scopeKey "team"
    date dueDate "feeds the calendar"
  }
  SPRINT {
    date startsOn
    date endsOn
  }
```

| Table             | Scope           | Fields                                                                                              |
| ----------------- | --------------- | --------------------------------------------------------------------------------------------------- |
| `statuses`        | team            | `teamId`, `name`, `category` (backlog, unstarted, started, review, completed, canceled), `position` |
| `labels`          | team or `ws`    | `name`, `color`                                                                                     |
| `projects`        | team or `ws`    | `name`, `state`, `leadMemberId?`, `startDate?`, `targetDate?`. No stored counts                     |
| `sprints`         | team            | `teamId`, `number`, `name?`, `startsOn`, `endsOn`, `closedAt?`                                      |
| `issues`          | team            | see below                                                                                           |
| `issueLabels`     | child of issue  | `issueId`, `labelId`                                                                                |
| `issueRelations`  | child of `from` | `fromIssueId`, `toIssueId`, `type` (blocks, relates, duplicates)                                    |
| `issueKeyAliases` | `ws` lookup     | `key`, `issueId`. Written only when a key stops being the display key (prefix rename, merge)        |
| `comments`        | child           | `rootKind`, `rootId`, `parentCommentId?`, `body`, `author` (an actor)                               |
| `attachments`     | child           | `rootKind`, `rootId`, `storageId`, `name`, `size`, `mime`                                           |
| `bodies`          | child           | `rootKind`, `rootId`, the editor state. An issue description is stored like a document body         |
| `externalLinks`   | child of issue  | see section 9                                                                                       |

`issues` fields:

| Field                         | Notes                                                                                        |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| `number`                      | Empty until first publish, then the workspace counter. Displayed as `<issuePrefix>-<number>` |
| `teamId`, `scopeKey`          | Always `team:<teamId>`                                                                       |
| `title`                       |                                                                                              |
| `statusId`                    | A status of the same team                                                                    |
| `priority`                    | 0 none, 1 urgent, 2 high, 3 medium, 4 low, as in the design                                  |
| `assigneeMemberId?`           | A person. An agent never becomes the assignee                                                |
| `lease?`                      | `{ agentId, tokenHash, expiresAt, runUrl? }`: the chip `Claude · 14m`                        |
| `projectId?`                  | A project of the same team, or a workspace project                                           |
| `sprintId?`                   | A sprint of the same team; at most one                                                       |
| `parentIssueId?`              | Sub-issues. A parent may be in another team; the client shows it only when it can read it    |
| `estimate?`                   | Points                                                                                       |
| `startDate?`, `dueDate?`      | Calendar dates without a time                                                                |
| `specDocId?`                  | The `Spec` link of the design                                                                |
| `sortKey`                     | Fractional key for manual order                                                              |
| `completedAt?`, `canceledAt?` | Set when the status enters those categories                                                  |

The activity of an issue is the list of operations whose `rootId` is that issue. It is not a table.

A relation is a child of its `from` issue. The reverse side ("blocked by") is computed on the
client from relations it holds, so a relation never tells a reader about an issue they cannot see.

### 3.3 Views

| Table       | Scope                   | Fields                                                                                                                 |
| ----------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `views`     | user, team (`ws` later) | `teamId?` (empty for cross-team), `name`, `filters`, `display` (`layout`, `groupBy`, `orderBy`, `fields`, `dateField`) |
| `pins`      | user                    | `targetKind`, `targetId`, `sortKey`                                                                                    |
| `teamPrefs` | user                    | `teamId`, `defaultViewId`                                                                                              |

`layout` is `list`, `board` or `calendar`. A view stores filters, never row ids, and is evaluated
against SQLite. The built-in views of the design (`All issues`, `Active`, `Needs attention`,
`Ready for agents`, `Agent leases`) are presets in code. Changing a view's visibility from
`Private` to `Dev team` is a scope change and uses the same exit and enter events as an issue move.

### 3.4 Documents

| Table          | Scope            | Fields                                                                                    |
| -------------- | ---------------- | ----------------------------------------------------------------------------------------- |
| `docs`         | `ws`, team, user | `kind` (doc, folder), `parentId?`, `name` (unique among siblings), `title`, `headRev`     |
| `bodies`       | child            | the editor state of the published head                                                    |
| `docRevisions` | child            | `rev`, snapshot reference, `author`, `changesetId?`                                       |
| `docLinks`     | child of `from`  | `fromDocId`, `targetKind` (issue, doc), `targetId`. Extracted from `[[RMK-N]]` on publish |

A document's path is derived from `parentId` and `name`, so renaming a folder writes one row. The
three levels the owner asked for are the three scopes: personal (`user:<id>`), team and
organization (`ws`).

### 3.5 Drafts

| Table          | Scope          | Fields                                                                                 |
| -------------- | -------------- | -------------------------------------------------------------------------------------- |
| `changesets`   | `user:<owner>` | `ownerMemberId`, `createdBy` (actor), `name`, `status`, `source` (app, cli, mcp, file) |
| `changesetOps` | child          | `seq`, `targetKind`, `targetId`, `baseRev`, the patch                                  |

A changeset is always in its owner's user scope. Publish re-checks every operation against the
owner's access at that moment, as the drafts ADR already requires.

### 3.6 Sync and integration tables

| Table             | Synced | Fields                                                                                                                                         |
| ----------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `operations`      | yes    | `seq`, `scopeKey` (the audience), `kind`, `rootKind`, `rootId`, `entityKind`, `entityId`, `patch`, `actor`, `onBehalfOf?`, `source`, `ruleId?` |
| `integrations`    | `ws`   | `provider`, `status`, `installationId`, `accountLogin`, `connectedBy`                                                                          |
| `repoLinks`       | team   | `integrationId`, `repoExternalId`, `repoFullName`, `teamId`, `createsIssues`                                                                   |
| `automationRules` | team   | `teamId`, `trigger`, `conditions`, `action`, `enabled`, `position`                                                                             |
| `externalEvents`  | no     | `deliveryId` (unique), `provider`, `eventType`, `payload`, `status`, `attempts`, `error?`                                                      |
| `externalOutbox`  | no     | `provider`, `action`, `target`, `idempotencyKey`, `status`, `attempts`, `causeSeq`                                                             |

## 4. Scoped sync

This amends the [tiered sync ADR](../adr/0002-tiered-local-first-sync-over-convex.md), whose feed is
`workspaceSeq > lastSeq` for the whole workspace.

1. **Audience on the event.** Each operation stores the scope that may read it. A child's operation
   copies its root's scope at write time. The feed query is `(workspaceId, scopeKey, seq > cursor)`.
   The workspace keeps one sequence; the client keeps one cursor per scope.
2. **Scope change.** Moving a root from scope A to scope B writes two operations in one mutation:
   `exit` in A with only the logical id, and `enter` in B with the row. Nothing else is rewritten.
   A client that reads A and not B deletes the root and its children. A client that reads B and did
   not have the root fetches its children by `rootId`. A client that reads both updates one row.
3. **Access version.** Any change to a member's role, status or team membership raises
   `members.accessVersion`. The client sends the version it holds with every sync call. On a
   mismatch the server answers with the new scope set and nothing else. The client then deletes
   lost scopes from SQLite, the search index and the file mirror, and bootstraps gained scopes from
   a snapshot with a fresh cursor. Only after that does it apply or push operations.
4. **Stale writes.** The server checks access when it applies an operation, not when the device
   queued it. A write to a scope the member lost is rejected and shown as a failed change.
5. **Retention.** Exit events are kept as long as the log is. A cursor older than the retained log
   forces a snapshot bootstrap of that scope.
6. **What cannot be done.** A copy that was exported, or a device that never reconnects, cannot be
   recalled. The interface says so when an admin removes someone.

Which scopes a device holds is a subset of what the member may read: joined teams, `ws` and the
user scope are kept warm; another public team is fetched when the member opens it.

## 5. Moving an issue between teams

One mutation, in this order:

1. Check the mover can write in both teams and no lease is active.
2. Map the status to the target team's first status of the same category; fall back to the target's
   default status.
3. Keep workspace labels. Replace each team label by the target team's label of the same name; drop
   the ones with no match.
4. Clear `sprintId`. Clear `projectId` when the project is scoped to the source team.
5. Set `teamId` and `scopeKey`. The key, the logical id, comments, links and history stay.
6. Write the `exit` and `enter` operations, with the mapped and dropped values in the patch so the
   activity shows them.

Sub-issues do not follow their parent. Open changesets that target the issue keep their `baseRev`
and meet the move as a conflict at publish.

## 6. Documents and the file mirror

- The desktop app and the CLI can mirror documents into a folder: one folder per scope, one `.md`
  file per document, frontmatter with the logical id and properties.
- A manifest in SQLite records, per path, the document id, the exported revision and a content
  hash. The manifest, not the path or the frontmatter, identifies a file.
- When a file's hash differs from the manifest, the change is imported as an operation in a private
  changeset whose `baseRev` is the manifest's revision. The mirror never writes a newer revision
  over a file that has unimported changes, so the manifest's revision stays the true base.
- A file with no manifest entry and no known id becomes a new draft document. A file whose base
  cannot be established becomes an unresolved draft; the latest revision is never assumed.
- Publishing is the same explicit action as for any draft. The publisher is the member, or an agent
  whose key has the publish scope.
- An agent that works for a long time uses `rumik docs checkout` to get a working copy with its own
  manifest, instead of sharing the desktop's folder.
- Paths are sanitized on export: no traversal, no symlinks followed, case-insensitive collisions
  resolved by a suffix.

Layer 1 exists because decision 5 depends on a claim nobody has tested: that the editor's schema
round-trips through Markdown. If it does not, the alternative to revisit is a narrower editor schema
with Markdown as the stored form, which would reopen the editor choice in the
[frontend and editor ADR](../adr/0008-frontend-desktop-mobile-editor-and-sqlite-drivers.md).

## 7. Agents

- An agent row belongs to the member who created it. Its keys carry scopes such as `read`,
  `drafts:write`, `publish`, `lease`.
- On every call the guard resolves the key to the agent, the agent to its member, and computes the
  member's current readable and writable scopes. The agent gets that set, cut down by the key's
  scopes. There is no stored agent membership to go stale.
- Agent writes go to changesets owned by the delegating member unless the key has `publish`.
- A lease is a field of the issue, as in the [agent interface ADR](../adr/0004-shared-core-sdk-cli-mcp-and-playbooks.md).
  The human assignee stays; the lease shows who is working now.
- An agent that must outlive any one person is a service account. That is not modeled here.

## 8. Sprints and the calendar

- A team creates sprints with a start and an end date. Its state (upcoming, active, closed) follows
  from the dates and `closedAt`.
- A scheduled server job closes a sprint after its end date and moves issues whose status is not
  completed or canceled to the team's next sprint, when one exists. It writes as the actor
  `system`, and the activity shows the rollover.
- An issue is in at most one sprint. Past sprints are found in the issue's activity.
- The calendar layout reads `dueDate` and `startDate` of issues, `startsOn` and `endsOn` of
  sprints and `targetDate` of projects. Dragging an issue to a day edits its `dueDate`.

## 9. GitHub integration

```mermaid
---
title: How does a GitHub event move a Rumik issue? (proposal)
---
flowchart LR
  GH["GitHub webhook"] --> IN["Inbox: verify signature, store by delivery id"]
  IN --> LINK["Update the external link if the event is newer"]
  LINK --> RULES["Evaluate the team rules on current state"]
  RULES --> OP["Live operation by the integration actor"]
  OP --> FEED["Scoped feed to clients"]
  PUB["Member publishes or edits an issue"] --> RULES
  RULES --> OUT["Outbox: close or reopen the GitHub issue"]
  OUT --> GH2["GitHub API"]
```

### 9.1 Setup

Each deployment has its own GitHub App. Self-hosted and customer-owned deployments create it with
`rumik setup github`, which uses GitHub's app manifest flow and stores the app id, private key and
webhook secret as deployment environment values, never in a table. The webhook points at that
deployment's own HTTP endpoint. A workspace owner installs the app on a GitHub organization, which
creates the `integrations` row. A team lead links repositories to the team (`repoLinks`).

### 9.2 Links

`externalLinks` is a child of an issue: `provider`, `kind` (pull_request, issue), `externalId`,
`url`, `repoFullName`, `number`, `title`, `state` (draft, open, merged, closed), `stateReason?`,
`isClosing`, `authorExternalId`, `trusted`, `externalUpdatedAt`.

- A pull request links to an issue when its branch name, title or description contains the key.
  `Fixes`, `Closes` and `Resolves` before the key make the link closing; `Refs` makes it
  non-closing. The same words GitHub and Linear already use.
- A link is created only when the repository is linked to the issue's team. A key that points to
  another team's issue is ignored without a reply.
- A link is `trusted` when the author is a linked member or the pull request does not come from a
  fork. An untrusted link is shown on the issue and fires no rule until it is merged.
- A GitHub issue is linked by pasting its URL, by "create from GitHub issue" (title and body are
  copied once), or automatically when the repository link has `createsIssues`.

### 9.3 Rules

A rule is a row: a trigger, optional conditions (repository, target branch pattern) and one action.

| Trigger                                         | Default action                               |
| ----------------------------------------------- | -------------------------------------------- |
| Pull request opened as draft                    | No action                                    |
| Pull request opened                             | Set the team's first `started` status        |
| Review requested                                | Set the team's first `review` status         |
| Pull request merged                             | Set the team's first `completed` status      |
| Pull request closed without merge               | No action                                    |
| GitHub issue closed as completed                | Set the team's first `completed` status      |
| GitHub issue closed as not planned or duplicate | Set the team's first `canceled` status       |
| GitHub issue reopened                           | Set the team's default status                |
| Rumik issue completed                           | Close the linked GitHub issue as completed   |
| Rumik issue canceled                            | Close the linked GitHub issue as not planned |
| Rumik issue reopened                            | Reopen the linked GitHub issue               |

Actions available to a rule: set a status, close or reopen the GitHub issue, post a comment, or no
action. A team with `staging` and `main` can add two rules for "merged" with different branch
patterns, as Linear's branch rules do.

### 9.4 Invariants

1. The endpoint verifies `X-Hub-Signature-256` over the raw body in constant time, stores the event
   under `X-GitHub-Delivery`, and answers within GitHub's ten seconds. Work happens afterwards.
2. An event updates a link only when its `updated_at` is newer than the stored one.
3. Rules read state, not events. "Merged" means "every closing, trusted link of this issue is
   merged". Any order of deliveries ends in the same place.
4. A status rule only moves an issue forward by category order. Only the reopen triggers move it
   back.
5. Rules run on the server, on live operations. A draft operation fires nothing until published.
6. The integration writes live operations as `{ kind: integration, id }`, with `onBehalfOf` set to
   the linked member when there is one, and `ruleId` set. It does not use changesets: a person with
   rights configured the rule, and the rule is deterministic.
7. An operation whose `source` is `github` never fires a rule that calls GitHub for the same link.
   Events sent by the app's own bot user update the link and fire nothing.
8. Outbound calls go through `externalOutbox` with an idempotency key and retries. Closing an
   already closed issue is a success.
9. A scheduled job asks GitHub for failed deliveries and redelivers them, and refreshes open links
   once a day, because GitHub does not retry.
10. No linkback comment is posted to GitHub for an issue of a private team.

## 10. SQLite replica

One database file per deployment, workspace and member, so a second account on the same device
never shares rows. It holds a mirror table per synced Convex table, plus:

| Table             | Purpose                                                      |
| ----------------- | ------------------------------------------------------------ |
| `sync_cursors`    | `scope_key`, `last_seq`                                      |
| `access_state`    | `access_version`, the scope set last confirmed by the server |
| `outbox`          | Queued operations with their idempotency keys                |
| `mirror_manifest` | `path`, `doc_id`, `rev`, `content_hash`                      |
| Search index      | Full-text over titles and bodies of held scopes              |

Rule evaluation, permission checks and key allocation never run on the client. The client applies
its own writes optimistically and accepts the server's verdict.

## 11. ADRs this design amends

All six are `proposed` and unimplemented, so the amendments are recorded on their Status lines and
in the new ADRs, not as superseding records.

| Existing ADR                                                                                    | What changes                                                                                              |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [Logical IDs and operation model](../adr/0001-logical-ids-and-operation-model.md)               | Entity list gains Member, Team, View, Sprint; operations gain `scopeKey`; keys indexed per workspace only |
| [Tiered sync](../adr/0002-tiered-local-first-sync-over-convex.md)                               | The feed is filtered by scope; exit and enter events; access version                                      |
| [Private drafts](../adr/0003-confluence-style-private-drafts-and-changesets.md)                 | `reviewerIds` deferred; file edits are a changeset source                                                 |
| [Agent interfaces](../adr/0004-shared-core-sdk-cli-mcp-and-playbooks.md)                        | Markdown is a working mirror, not only an export                                                          |
| [Auth](../adr/0005-decentralized-auth-better-auth-and-byoc.md)                                  | Applied as written; the membership tables and the delegation formula are now specified                    |
| [Frontend, editor and SQLite](../adr/0008-frontend-desktop-mobile-editor-and-sqlite-drivers.md) | "Future local `.md` folder sync" becomes the mirror of layer 7                                            |

The reopen condition of the logical IDs ADR (write contention on the workspace sequence) is not
met: nothing has been measured. This design adds a second counter, `nextIssueNumber`, with the same
exposure and the same reopen condition.

## 12. Repository state

- Convex schema: only `categories` and `todos` (`packages/convex-api/convex/schema.ts`).
- Auth: Better Auth stores users in Postgres (`packages/infra-auth`, `packages/infra-db`), while
  the auth ADR places them in Convex. Layer 2 needs that resolved first.
- Desktop: one `todos` table through `rusqlite`, single user. The frontend ADR names
  `tauri-plugin-sql`.
- The hub has no page on multi-tenant teams and roles. Its security-hardening and domain-modeling
  pages apply: scope every mutating query, verify through the membership id, keep `MemberId`
  distinct from `UserId`.

## 13. State of the art consulted

- Linear links pull requests by branch name or by key in the title or description, with closing and
  non-closing words, and lets each team set a status per event and per target branch; with several
  pull requests the status changes when the last one arrives. <https://linear.app/docs/github>
- Linear's GitHub Issues Sync copies title, description, status, labels, assignee and comments,
  one-way or two-way, and allows one two-way repository per team.
  <https://linear.app/changelog/2023-12-14-github-issues-sync>
- GitHub does not retry failed deliveries; they are redelivered through the API.
  <https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries>
- GitHub signs deliveries with HMAC-SHA256 and expects an answer in ten seconds; the delivery id
  identifies a delivery and is reused on redelivery.
  <https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks>
- A closed GitHub issue carries `state_reason`: `completed`, `not_planned`, `duplicate`.
  <https://docs.github.com/en/rest/issues/issues>
- Self-hosted Plane creates its own GitHub App per instance and points the webhook at itself.
  <https://developers.plane.so/self-hosting/govern/integrations/github>
- GitHub's manifest flow registers an app, webhook URL included, from a JSON document.
  <https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest>
- Linear cycles are configured per team and roll unfinished issues over. <https://linear.app/docs/use-cycles>
- Plane's calendar is a layout over work-item dates. <https://docs.plane.so/core-concepts/issues/layouts>
- Linear encodes access in sync groups applied on the server. <https://linear.app/now/rebuilding-delta-sync-read-path>
- Convex has no row-level security; the pattern is a guard around every function, and unlisted
  tables are allowed unless the default policy denies. <https://stack.convex.dev/row-level-security>
- Linear gives a moved issue a new key and redirects the old one. <https://linear.app/docs/move-to-new-team>
  (not opened; from a search summary)

Not found: whether Linear's automations move an issue backwards, what its sync does with "closed as
not planned", and what happens to an issue's cycle on a team move. Invariant 4, the default rules
and decision 8 are this design's own choices.

## 14. Review this design already had

The first four decisions were attacked by a second model (gpt-6.1-sol, high effort) that received
only the claims and the repository facts. Nine of its ten points were real and changed the design:
no automatic publish from files, agents as delegated actors, audience on the event, children
inheriting scope, the access version, the manifest as the base revision, no derived counts on
shared rows, status and label mapping on move, and one guard for every function. The tenth, offline
key allocation, was already answered by the design's `DRAFT` state. Decisions 8 to 12 (sprints,
calendar, GitHub) were written afterwards and have not had that review.
