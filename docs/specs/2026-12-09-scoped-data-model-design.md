- **Status:** proposed (2026-12-09). Tracker: [NIW2-956](https://linear.app/niway/issue/NIW2-956/rumik-design-the-scoped-data-model-teams-issues-sprints-docs-bank).
- **Records:** no ADRs. This spec is the temporary record of the decisions. Each build layer writes the feature doc it ships (section 14), and the last layer deletes this spec.

## Summary (one minute)

The approved [v5 design](../design/v5/README.md) shows teams, issues, saved views, drafts and a docs tree, and the repository has no data model for any of it. This spec defines that model for Convex and its SQLite replica. Every row belongs to one scope: the workspace, a team, or one member. A member reads the teams they were added to; admins read every team. Issues keep one workspace-wide key when they move between teams. Documents live in Convex, start as personal drafts, and are mirrored to Markdown files agents can edit. A pull request's state moves its issue through rules each team configures.

```mermaid
---
title: Which scope does each thing belong to? (proposal)
---
erDiagram
  WORKSPACE ||--o{ TEAM : has
  WORKSPACE ||--o{ MEMBER : has
  MEMBER }o--o{ TEAM : "is added to"
  TEAM ||--o{ ISSUE : "team scope"
  TEAM ||--o{ SPRINT : "team scope"
  SPRINT |o--o{ ISSUE : holds
  ISSUE ||--o{ PULL_REQUEST_LINK : "GitHub PR"
  DOC {
    string scopeKey "ws, team or user"
  }
  VIEW {
    string scopeKey "ws, team or user"
  }
```

## What changes

| Thing             | Today                                         | After                                                                           |
| ----------------- | --------------------------------------------- | ------------------------------------------------------------------------------- |
| Tenancy           | `workspaceId` is the only boundary            | `workspaceId` stays the tenant; a `scopeKey` per row adds team and member scope |
| Sync feed         | One workspace-wide feed, no filter per reader | Feed filtered by scope, a cursor per scope, exit and enter events               |
| Teams and members | Not defined anywhere                          | Members see only their teams; admins see all; join requests                     |
| Issue key         | "Mutable alias per workspace/project"         | One workspace counter; the key never changes on a team move                     |
| Documents         | Markdown is an export format                  | Personal draft, then published to a team or the workspace; a `.md` mirror       |
| Agents            | A key bound to a delegating user              | The delegator's current access, cut down by the key's scopes                    |
| GitHub            | Named as an external tool, no model           | A pull request's state moves its issue through per-team rules                   |

## Decisions

Each decision's full record (context, alternatives, consequences) is in section 13.

| #   | Decision                                                                                     | Why                                                                                  | Reopen when                                         |
| --- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | --------------------------------------------------- |
| 1   | Every root row carries one `scopeKey`: `ws`, `team:<id>` or `user:<memberId>`                | One rule covers team content, the three document levels, views and drafts            | Someone needs to share one object outside its scope |
| 2   | Members read the teams they were added to; owners and admins read every team                 | The owner's rule: to see more, be added or ask                                       | A team must be hidden from admins                   |
| 3   | Children inherit the scope of their root; a scope change writes an exit and an enter event   | A move costs a constant number of writes, and old readers learn they must delete     | —                                                   |
| 4   | Each member has an access version; a client reconciles its scopes before it syncs            | Membership changes while a device is offline                                         | —                                                   |
| 5   | Issue keys are workspace-wide and survive a team move                                        | Spec files and `[[RMK-N]]` links are named after the key                             | Measured contention on the counter                  |
| 6   | Convex holds a document's truth; a `.md` mirror feeds private drafts; publishing is explicit | The web has no disk, and a file writer must not borrow publish rights                | The layer 1 spike shows Markdown cannot round-trip  |
| 7   | A personal document is a draft only its author sees; publishing moves it to a team or `ws`   | The owner's rule: publishing says whose it is                                        | —                                                   |
| 8   | Membership is app-owned Convex tables; agents are delegated actors, never members            | Access is checked in the data's transaction, and revoking a human revokes its agents | Automation must outlive any one person              |
| 9   | A sprint belongs to one team; an issue is in at most one sprint; a team move drops it        | The team owns its cadence                                                            | —                                                   |
| 10  | Calendar and timeline are view layouts over dates; there is no calendar entity               | Dates keep one source each: issue, sprint, project                                   | Meetings or events become a feature                 |
| 11  | GitHub: only pull request state, through one GitHub App per deployment                       | The owner asked for merged or not; no central service is allowed                     | Someone needs GitHub issues or fields kept in step  |
| 12  | Rules read the current state of an issue's pull requests, not the order of events            | GitHub neither orders nor retries deliveries                                         | —                                                   |

## Layers

| #   | What it builds                                                                                                    | Criteria               | Risk      | Depends on |
| --- | ----------------------------------------------------------------------------------------------------------------- | ---------------------- | --------- | ---------- |
| 1   | Spike: Markdown round trip for the editor schema, and file edit to private changeset                              | AC1, AC11              | 🔴 High   | —          |
| 2   | Contract: schema, scope helpers, the membership guard, operation shape; workspaces, members, teams, join requests | AC2, AC3, AC5, AC19    | 🟡 Medium | —          |
| 3   | Issues core: statuses, labels, projects, issues, keys, private drafts, scoped sync to SQLite                      | AC4, AC6               | 🔴 High   | 2          |
| 4   | Moving an issue between teams                                                                                     | AC7, AC8               | 🟡 Medium | 3          |
| 5   | Saved views, pins, default view, calendar and timeline layouts                                                    | AC9, AC14              | 🟢 Low    | 3          |
| 6   | Sprints and rollover                                                                                              | AC14                   | 🟢 Low    | 3          |
| 7   | Docs bank: personal drafts, publishing to a scope, the file mirror                                                | AC10, AC11, AC20       | 🔴 High   | 1, 3       |
| 8   | Agents: delegated keys and leases                                                                                 | AC12, AC13             | 🟡 Medium | 3          |
| 9   | GitHub: app setup, webhook inbox, pull request links, status rules                                                | AC15, AC16, AC17, AC18 | 🟡 Medium | 3          |

## Open questions

Each has a default that applies unless the owner changes it.

1. **The name.** Default: `sprint` in code and in the interface.
2. **What the mirror folder holds.** Default: your personal documents, workspace documents and the documents of your teams, with a switch per scope.
3. **Admins acting in a team they are not in.** Admins read every team. Default: to write in a team (create, edit or move issues) an admin adds themselves first, which is visible. Managing the team (members, settings, rules) needs no membership.
4. **Who approves a join request.** Default: the team's lead or a workspace admin.
5. **Managed cloud.** Default: the operator of a shared deployment registers one GitHub App for it, and each workspace installs that app.

## Out of scope

- Guests and sharing one issue or document with a named person (a future `grants` table).
- Behavior for sub-teams. `teams.parentTeamId` is reserved and unused.
- GitHub issues, and syncing any field (title, description, comments, labels) with GitHub.
- Writing to GitHub from Rumik (closing, commenting, creating branches).
- GitLab and other providers. The link and rule tables are provider-neutral.
- Meetings, external calendar sync and ICS feeds.
- Sprint analytics (burndown, velocity), milestones, initiatives, roadmaps.
- Notifications and the Inbox model.
- Workspace-level views and views shared by link.
- Migrating the existing ADRs to feature docs (section 12).
- Moving Better Auth from Postgres into Convex and replacing `rusqlite`. Layer 2 depends on the first.

## Failures this must protect against

None of these has been observed: the product is not built. They are risks, most found by an adversarial review of decisions 1 to 8.

1. A file edited by a draft-only agent becomes live because the desktop publishes it with the human's session.
2. An agent keeps reading a team after its delegating member was removed from it.
3. A reader who lost access to a team keeps an issue in SQLite forever after it moved.
4. A move rewrites thousands of comments in one transaction and fails, or leaves the issue half moved.
5. A stale file save silently reverts an edit someone made on the web in between.
6. Converting a document to Markdown and back drops callouts, properties or block identity.
7. A workspace-scoped project row reveals counts of issues in a team the reader is not in.
8. A moved issue keeps a status or label that only the source team has.
9. A device that was offline while its member left a team keeps that team searchable.
10. A removed member with a still-valid token keeps reading because one function skipped the guard.
11. An invitation is accepted by someone who merely claims the invited email.
12. An admin reads a member's unpublished personal document.
13. A forged or replayed webhook moves issues.
14. Webhooks arriving out of order leave an issue In Progress after its pull request merged.
15. A failed delivery is never retried by GitHub and the issue never moves.
16. A stranger opens a pull request from a fork that says "Fixes RMK-12" and moves the issue.
17. A rule fires on an unpublished draft.

## Acceptance criteria

- [ ] **AC1** Every block type in the supported Markdown schema survives editor → `.md` → editor with the same structure, proven by a round-trip test suite; constructs outside the schema are rejected on import.
- [ ] **AC2** Every public Convex function goes through one membership guard; a test enumerates exported functions and fails on any that skips it; a table missing from the policy is denied.
- [ ] **AC3** A member not added to team B receives no row and no feed event of B from any query, and an admin receives B's rows; a test with three members proves it.
- [ ] **AC4** Removing a member from a team raises their access version; on the next sync the client deletes that scope from SQLite before applying or pushing anything; the server rejects a queued write to that scope.
- [ ] **AC5** The last owner cannot be removed or demoted, and an invitation can only be accepted by the verified email it was issued to.
- [ ] **AC6** An issue created offline shows `DRAFT` and receives its `RMK-<n>` key on publish; two clients publishing at the same time receive different numbers.
- [ ] **AC7** Moving an issue from team A to team B keeps its key and logical id; a reader of A only loses the issue and its comments through an exit event carrying only the id; the move writes a constant number of rows.
- [ ] **AC8** A move maps the status by category and labels by name, drops the sprint and records each change in the activity; it is refused unless the mover is a member of both teams, or while an agent lease is active.
- [ ] **AC9** A private view is never returned to another member; a team view is returned to those who can read the team; pins and the default view are stored per member.
- [ ] **AC10** An unpublished personal document is not readable by anyone but its author, owners and admins included; a published team document is readable by those who can read the team; a workspace document by every member.
- [ ] **AC11** Editing a mirrored `.md` file creates a private changeset against the revision the file was exported from; nothing becomes live until Publish; a stale edit shows as a conflict; an unknown base becomes an unresolved draft.
- [ ] **AC12** After the delegating member loses access to team B, the agent's next call on B's data is denied; an agent whose key lacks the publish scope cannot publish.
- [ ] **AC13** An agent lease can be claimed, renewed by heartbeat and released, expires by itself, and a second claim while it is active is refused.
- [ ] **AC14** An issue is in at most one sprint; closing a sprint moves unfinished issues to the next one; calendar and timeline layouts show issues, sprints and projects by their dates with no calendar entity.
- [ ] **AC15** A GitHub webhook with a bad signature is rejected; the same delivery id is processed once; any order of the same events ends in the same state, proven by replaying permutations.
- [ ] **AC16** With the default rules, opening a linked pull request moves the issue to started and merging the last closing one moves it to completed; with a rule set to "no action" nothing moves.
- [ ] **AC17** A pull request in a repository not linked to the issue's team creates no link; one from a fork by an author with no linked member fires no rule before it is merged.
- [ ] **AC18** Rules never run on draft operations; they run when the changeset is published.
- [ ] **AC19** A member can request to join a team; the request is visible to the team's lead and to admins; approving it adds the member and raises their access version.
- [ ] **AC20** Publishing a personal document moves it to the chosen team or `ws` scope, records its author, and readers of that scope receive it through an enter event.

---

# Detail

Everything below supports the block above and makes no decision the tables lack. Nothing here is
implemented: the apps and packages are still the template's Todo starter.

## 1. Vocabulary

| Word      | Meaning                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------- |
| Workspace | The organization and the tenant. "Niway" is one workspace. `workspaceId` is on every table.                   |
| Team      | A group inside a workspace with its own issues, statuses, labels, sprints, views and documents.               |
| Member    | A person in a workspace. Distinct from the auth identity (`userId`), as the hub's domain-modeling page asks.  |
| Scope     | Where a row lives: `ws`, `team:<teamId>` or `user:<memberId>`. Always read together with `workspaceId`.       |
| Root      | A row that carries a `scopeKey`: issue, doc, project, view, sprint, status, label, changeset.                 |
| Child     | A row that belongs to a root and inherits its scope: comment, attachment, body, revision, link, relation.     |
| Actor     | Who performs an operation: a member, an agent, the GitHub integration or `system`. Written as `{ kind, id }`. |
| Operation | One entry of the log from the [logical IDs ADR](../adr/0001-logical-ids-and-operation-model.md).              |
| Changeset | A private draft from the [drafts ADR](../adr/0003-confluence-style-private-drafts-and-changesets.md).         |
| Sprint    | A time box of one team. The same concept other tools call cycle or iteration.                                 |

## 2. Who reads and who writes

A member's readable scopes are `ws`, their own `user:<id>` and every team they were added to. An
owner's or admin's readable scopes are `ws`, their own `user:<id>` and every team. The guard
computes this set once per request from `members` and `teamMembers`. Every member sees the list of
teams (name and key), so they can ask to join one; they do not see its content.

| Action                                                | Who                                                      |
| ----------------------------------------------------- | -------------------------------------------------------- |
| Read a team's rows                                    | Its members, and every owner and admin                   |
| Create and edit issues, comments, docs in a team      | Its members                                              |
| Move an issue from team A to team B                   | A member of both teams                                   |
| Change a team's statuses, labels, sprints, rules      | The team's lead or a workspace admin                     |
| Add or remove team members, approve a join request    | The team's lead or a workspace admin                     |
| Ask to join a team                                    | Any member                                               |
| Invite, suspend or remove workspace members           | Owner or admin                                           |
| Change roles, delete the workspace, connect GitHub    | Owner                                                    |
| Read a `user:<id>` row (personal docs, drafts, views) | That member only. Owners and admins are not an exception |

Reading and writing are checked separately from authentication: a valid token proves identity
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
  MEMBER ||--o{ TEAM_MEMBER : "is added through"
  TEAM ||--o{ TEAM_MEMBER : groups
  MEMBER ||--o{ JOIN_REQUEST : "asks with"
  MEMBER ||--o{ AGENT : "delegates to"
  MEMBER {
    string role "owner, admin or member"
    int accessVersion "rises when access changes"
  }
  AGENT {
    string keyScopes "never more than the member"
  }
```

| Table                | Scope | Fields                                                                                                                            |
| -------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------- |
| `workspaces`         | —     | `name`, `slug`, `issuePrefix` (`RMK`), `nextIssueNumber`                                                                          |
| `members`            | `ws`  | `userId` (issuer + subject of the identity), `role`, `status` (active, suspended, removed), `accessVersion`, `displayName`        |
| `teams`              | `ws`  | `name`, `key` (the chip, `DV`), `parentTeamId?` (reserved), `defaultStatusId`                                                     |
| `teamMembers`        | team  | `teamId`, `memberId`, `role` (lead, member). In the team's scope, so outsiders do not see who is in it                            |
| `teamJoinRequests`   | user  | `teamId`, `memberId`, `message?`, `status` (pending, approved, declined), `decidedBy?`. Also served to the team's lead and admins |
| `invitations`        | —     | `email`, `role`, `teamIds`, `tokenHash`, `invitedBy`, `expiresAt`, `acceptedAt?`, `revokedAt?`. Never synced                      |
| `agents`             | user  | `delegatingMemberId`, `name`, `status`                                                                                            |
| `agentKeys`          | —     | `agentId`, `keyHash`, `scopes`, `expiresAt`, `revokedAt?`. Never synced                                                           |
| `externalIdentities` | `ws`  | `memberId`, `provider`, `externalUserId`, `login`. Links a member to their GitHub account                                         |

A join request lives in the requester's scope. The guard also returns pending requests of a team
to its lead and to admins through a dedicated query, not through the feed.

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
  ISSUE ||--o{ COMMENT : "inherits scope"
  ISSUE ||--o{ PULL_REQUEST_LINK : "GitHub PR"
  ISSUE |o--o| DOC : spec
  ISSUE {
    int number "RMK-n, empty while a draft"
    date dueDate "feeds calendar and timeline"
  }
```

| Table              | Scope           | Fields                                                                                              |
| ------------------ | --------------- | --------------------------------------------------------------------------------------------------- |
| `statuses`         | team            | `teamId`, `name`, `category` (backlog, unstarted, started, review, completed, canceled), `position` |
| `labels`           | team or `ws`    | `name`, `color`                                                                                     |
| `projects`         | team or `ws`    | `name`, `state`, `leadMemberId?`, `startDate?`, `targetDate?`. No stored counts                     |
| `sprints`          | team            | `teamId`, `number`, `name?`, `startsOn`, `endsOn`, `closedAt?`                                      |
| `issues`           | team            | see below                                                                                           |
| `issueLabels`      | child of issue  | `issueId`, `labelId`                                                                                |
| `issueRelations`   | child of `from` | `fromIssueId`, `toIssueId`, `type` (blocks, relates, duplicates)                                    |
| `issueKeyAliases`  | `ws` lookup     | `key`, `issueId`. Written only when a key stops being the display key (prefix rename, merge)        |
| `comments`         | child           | `rootKind`, `rootId`, `parentCommentId?`, `body`, `author` (an actor)                               |
| `attachments`      | child           | `rootKind`, `rootId`, `storageId`, `name`, `size`, `mime`                                           |
| `bodies`           | child           | `rootKind`, `rootId`, the editor state. An issue description is stored like a document body         |
| `pullRequestLinks` | child of issue  | see section 9                                                                                       |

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

| Table       | Scope                   | Fields                                                                                                                  |
| ----------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `views`     | user, team (`ws` later) | `teamId?` (empty for cross-team), `name`, `filters`, `display` (`layout`, `groupBy`, `orderBy`, `fields`, `dateFields`) |
| `pins`      | user                    | `targetKind`, `targetId`, `sortKey`                                                                                     |
| `teamPrefs` | user                    | `teamId`, `defaultViewId`                                                                                               |

`layout` is `list`, `board`, `calendar` or `timeline`. A view stores filters, never row ids, and is
evaluated against SQLite. The built-in views of the design (`All issues`, `Active`,
`Needs attention`, `Ready for agents`, `Agent leases`) are presets in code. Changing a view's
visibility from `Private` to `Dev team` is a scope change and uses the exit and enter events.

### 3.4 Documents

| Table          | Scope            | Fields                                                                                                                  |
| -------------- | ---------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `docs`         | `ws`, team, user | `kind` (doc, folder), `parentId?`, `name` (unique among siblings), `title`, `authorMemberId`, `headRev`, `publishedAt?` |
| `bodies`       | child            | the editor state of the head                                                                                            |
| `docRevisions` | child            | `rev`, snapshot reference, `author`, `changesetId?`                                                                     |
| `docLinks`     | child of `from`  | `fromDocId`, `targetKind` (issue, doc), `targetId`. Extracted from `[[RMK-N]]` on publish                               |

A new document starts in its author's user scope. There it is a draft only the author sees, and it
may stay personal for good. Publishing moves it to a team the author belongs to, or to `ws`; the
row keeps `authorMemberId`, so the published document says whose it is. Once published, edits by
anyone go through private changesets like any other live document. A path is derived from
`parentId` and `name`, so renaming a folder writes one row.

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
| `repoLinks`       | team   | `integrationId`, `repoExternalId`, `repoFullName`, `teamId`                                                                                    |
| `automationRules` | team   | `teamId`, `trigger`, `conditions`, `action`, `enabled`, `position`                                                                             |
| `externalEvents`  | no     | `deliveryId` (unique), `provider`, `eventType`, `payload`, `status`, `attempts`, `error?`                                                      |

## 4. Scoped sync

This changes the [tiered sync ADR](../adr/0002-tiered-local-first-sync-over-convex.md), whose feed
is `workspaceSeq > lastSeq` for the whole workspace.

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

A device keeps `ws`, the user scope and the member's teams warm. An admin's device fetches other
teams when the admin opens them, and does not keep them.

## 5. Moving an issue between teams

One mutation, in this order:

1. Check the mover is a member of both teams and no lease is active.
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
- A new file in the personal folder becomes a new personal document. A new file in a team or
  workspace folder becomes a new document inside a private changeset.
- A file whose base cannot be established becomes an unresolved draft; the latest revision is never
  assumed.
- Publishing is the same explicit action as for any draft. The publisher is the member, or an agent
  whose key has the publish scope.
- An agent that works for a long time uses `rumik docs checkout` to get a working copy with its own
  manifest, instead of sharing the desktop's folder.
- Paths are sanitized on export: no traversal, no symlinks followed, case-insensitive collisions
  resolved by a suffix.

Layer 1 exists because decision 6 depends on a claim nobody has tested: that the editor's schema
round-trips through Markdown. If it does not, the alternative is a narrower editor schema with
Markdown as the stored form, which would reopen the editor choice in the
[frontend and editor ADR](../adr/0008-frontend-desktop-mobile-editor-and-sqlite-drivers.md).

## 7. Agents

- An agent belongs to the member who created it. Its keys carry scopes such as `read`,
  `drafts:write`, `publish`, `lease`.
- On every call the guard resolves the key to the agent, the agent to its member, and computes the
  member's current readable and writable scopes. The agent gets that set, cut down by the key's
  scopes. There is no stored agent membership to go stale.
- Agent writes go to changesets owned by the delegating member unless the key has `publish`.
- A lease is a field of the issue, as in the [agent interface ADR](../adr/0004-shared-core-sdk-cli-mcp-and-playbooks.md).
  The human assignee stays; the lease shows who is working now.
- An agent that must outlive any one person is a service account. That is not modeled here.

## 8. Sprints, calendar and timeline

- A team creates sprints with a start and an end date. Its state (upcoming, active, closed) follows
  from the dates and `closedAt`.
- A scheduled server job closes a sprint after its end date and moves issues whose status is not
  completed or canceled to the team's next sprint, when one exists. It writes as the actor
  `system`, and the activity shows the rollover.
- An issue is in at most one sprint. Past sprints are found in the issue's activity.
- The `calendar` layout places issues on their `dueDate` and shows sprints and project target dates.
  Dragging an issue to a day edits its `dueDate`.
- The `timeline` layout draws a bar from `startDate` to `dueDate` per issue, with sprints and
  projects as ranges behind them. Dragging a bar's ends edits those dates.

## 9. GitHub integration

Only the state of pull requests reaches Rumik. GitHub issues are not linked, no field is copied,
and Rumik never writes to GitHub.

```mermaid
---
title: How does a pull request move a Rumik issue? (proposal)
---
flowchart LR
  GH["GitHub webhook"] --> IN["Inbox: verify signature, store by delivery id"]
  IN --> LINK["Update the pull request link if the event is newer"]
  LINK --> RULES["Evaluate the team rules on the current state of all links"]
  RULES --> OP["Live operation by the integration actor"]
  OP --> FEED["Scoped feed to clients"]
```

### 9.1 Setup

Each deployment has its own GitHub App. Self-hosted and customer-owned deployments create it with
`rumik setup github`, which uses GitHub's app manifest flow and stores the app id, private key and
webhook secret as deployment environment values, never in a table. The webhook points at that
deployment's own HTTP endpoint. A workspace owner installs the app on a GitHub organization, which
creates the `integrations` row. A team lead links repositories to the team (`repoLinks`). The app
asks for read access to pull requests and metadata only.

### 9.2 Pull request links

`pullRequestLinks` is a child of an issue: `provider`, `externalId`, `url`, `repoFullName`,
`number`, `title`, `state` (draft, open, merged, closed), `reviewRequested`, `targetBranch`,
`isClosing`, `authorExternalId`, `trusted`, `externalUpdatedAt`.

- A pull request links to an issue when its branch name, title or description contains the key.
  `Fixes`, `Closes` and `Resolves` before the key make the link closing; `Refs` makes it
  non-closing. These are the words GitHub and Linear already use.
- A link is created only when the repository is linked to the issue's team. A key that points to
  another team's issue is ignored.
- A link is `trusted` when the author is a linked member or the pull request does not come from a
  fork. An untrusted link is shown on the issue and fires no rule until it is merged.

### 9.3 Rules

A rule is a row: a trigger, optional conditions (repository, target branch pattern) and one action,
either "set this status" or "no action". Rules start as these defaults and teams change them over
time.

| Trigger                                    | Default action                          |
| ------------------------------------------ | --------------------------------------- |
| Pull request opened as draft               | No action                               |
| Pull request opened or marked ready        | Set the team's first `started` status   |
| Review requested                           | Set the team's first `review` status    |
| Every closing, trusted pull request merged | Set the team's first `completed` status |
| Pull request closed without merge          | No action                               |

A team with `staging` and `main` can add two "merged" rules with different branch patterns, as
Linear's branch rules do.

### 9.4 Invariants

1. The endpoint verifies `X-Hub-Signature-256` over the raw body in constant time, stores the event
   under `X-GitHub-Delivery`, and answers within GitHub's ten seconds. Work happens afterwards.
2. An event updates a link only when its `updated_at` is newer than the stored one.
3. Rules read state, not events. "Merged" means "every closing, trusted link of this issue is
   merged". Any order of deliveries ends in the same place.
4. A status rule only moves an issue forward by category order.
5. Rules run on the server, on live state. A draft operation fires nothing until published.
6. The integration writes live operations as `{ kind: integration, id }`, with `onBehalfOf` set to
   the linked member when there is one, and `ruleId` set. It does not use changesets: a person with
   rights configured the rule, and nobody would be there to publish a merge.
7. A scheduled job asks GitHub for failed deliveries and redelivers them, and refreshes open links
   once a day, because GitHub does not retry.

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

## 11. Repository state

- Convex schema: only `categories` and `todos` (`packages/convex-api/convex/schema.ts`).
- Auth: Better Auth stores users in Postgres (`packages/infra-auth`, `packages/infra-db`), while
  the auth ADR places them in Convex. Layer 2 needs that resolved first.
- Desktop: one `todos` table through `rusqlite`, single user. The frontend ADR names
  `tauri-plugin-sql`.
- The hub has no page on multi-tenant teams and roles. Its security-hardening and domain-modeling
  pages apply: scope every mutating query, verify through the membership id, keep `MemberId`
  distinct from `UserId`.

## 12. Existing ADRs this design contradicts

The repository keeps feature docs instead of ADRs; the existing `docs/adr/` files predate that
choice. All of them except the license and frontend ones are `proposed`, and none is implemented.
This spec takes precedence where they disagree. Migrating them (most would be deleted, as nothing
they describe exists in code) is a separate change that needs the owner's approval of a manifest.

| Existing ADR                                                                                    | Where this design differs                                                               |
| ----------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| [Logical IDs and operation model](../adr/0001-logical-ids-and-operation-model.md)               | Adds Member, Team, View, Sprint; operations gain `scopeKey`; keys indexed per workspace |
| [Tiered sync](../adr/0002-tiered-local-first-sync-over-convex.md)                               | The feed is filtered by scope, with exit and enter events and an access version         |
| [Private drafts](../adr/0003-confluence-style-private-drafts-and-changesets.md)                 | `reviewerIds` deferred; file edits are a changeset source                               |
| [Agent interfaces](../adr/0004-shared-core-sdk-cli-mcp-and-playbooks.md)                        | Markdown is a working mirror, not only an export                                        |
| [Auth](../adr/0005-decentralized-auth-better-auth-and-byoc.md)                                  | Applied as written; membership tables and the delegation rule are now specified         |
| [Frontend, editor and SQLite](../adr/0008-frontend-desktop-mobile-editor-and-sqlite-drivers.md) | "Future local `.md` folder sync" becomes the mirror of layer 7                          |

## 13. Decision records

These replace ADRs while the design is open. Each layer moves the records it ships into its feature
doc's `## Decisions`, as one bullet with what was rejected and when to reopen.

**1–4. One scope per row, inherited by children, with exit and enter events and an access version.**
The existing feed sends every client the whole workspace, so a member of one team would store every
other team's rows. Convex has no row-level security and no sync-boundary filter
([Convex](https://stack.convex.dev/row-level-security)); the sync engines surveyed do not document
how already-synced rows are removed on revocation. _Rejected:_ an access list per object (Notion
style), which allows sharing one document with one outsider but makes every read join a list and
the feed per user; workspace-wide visibility, which contradicts the requirement; a `scopeKey` on
every child, which makes a move rewrite every comment; filtering the feed by a row's current scope,
which never tells old readers that a row left. _Consequences:_ cross-scope references must not leak
(no stored counts on workspace projects; reverse relations computed on the client); exit events are
retained as long as the log. _Reopen when:_ someone needs to share one object outside its scope; the
expected answer is an additive `grants` table.

**2. Members read only their teams; admins read all.** The owner's rule: a collaborator sees the
teams they were assigned to and asks or gets added to see more. _Rejected:_ public teams with a
private flag (the first proposal), because it adds a second visibility rule the owner does not
want; admins excluded from team content, because admins manage the workspace. _Reopen when:_ a team
must be hidden from admins (legal, HR).

**5. Workspace-wide keys.** Linear gives a moved issue a new key and redirects the old one
([Linear](https://linear.app/docs/move-to-new-team), read through a search summary). Here spec files
and `[[RMK-N]]` links are named after the key, so a key change would rename files. _Rejected:_ a key
per team with a redirect; random short ids, which people cannot say; reserved number blocks per
device, which the `DRAFT` state makes unnecessary. _Consequences:_ the key does not show the team;
every first publish writes one counter, the same exposure the logical IDs ADR accepted for
`workspaceSeq`. _Reopen when:_ measured contention on the counter delays publishes.

**6–7. Convex holds a document's truth; personal drafts; a file mirror.** The owner asked for files
agents can modify, backed by Convex, and for a personal document to stay the author's until
published, saying whose it is. Obsidian keeps the file as truth
([Obsidian](https://obsidian.md/help/sync/troubleshoot)); AFFiNE keeps collaborative state and
exports Markdown ([AFFiNE](https://affine.pro/blog/next-chapter-of-affine)). _Rejected:_ the file as
truth with Convex as backup, because the web has no disk and drafts, permissions and simultaneous
editing need structured data; database only with agents through the API, because agents work well
on files; publishing automatically on a clean merge (the first proposal), because a draft-only agent
would become a live writer with the human's session. _Reopen when:_ the layer 1 spike shows the
editor's schema cannot round-trip through Markdown.

**8. App-owned membership; agents as delegated actors.** The auth ADR already puts memberships in
Convex tables and binds agent keys to a delegating user. Better Auth's organization plugin has teams
and invitations ([Better Auth](https://www.better-auth.com/docs/plugins/organization)), but in the
Convex component its tables live apart from the app's
([maintainer, 2025](https://github.com/get-convex/better-auth/issues/30), not re-checked).
_Rejected:_ the plugin as authority, because access could not be checked in the data's transaction
or synced to SQLite without a second copy; agents as team members, because they would keep a team
after their human lost it. _Reopen when:_ automation must outlive any one person (service accounts).

**9–10. Team sprints; calendar and timeline as layouts.** Linear configures cycles per team and rolls
unfinished issues over ([Linear](https://linear.app/docs/use-cycles)); Plane's calendar is a layout
over due dates ([Plane](https://docs.plane.so/core-concepts/issues/layouts)). The owner wants to see
dates and a timeline, nothing more. _Rejected:_ a calendar event entity, which would give dates a
second source. _Reopen when:_ meetings or events become a feature.

**11–12. Pull request state through a per-deployment app; rules on state.** The owner wants an
issue to follow whether its pull request merged. The architecture forbids a mandatory Niway service,
and a GitHub App has one webhook URL; self-hosted Plane registers one app per instance
([Plane](https://developers.plane.so/self-hosting/govern/integrations/github)). GitHub does not
retry failed deliveries and promises no order
([GitHub](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries)).
Linear maps pull request events to statuses per team and per target branch
([Linear](https://linear.app/docs/github)). _Rejected:_ syncing GitHub issues or fields (the first
proposal), which the owner did not ask for and which brings loops and conflicts; a central relay;
hard-coded "merged means done", because teams with staging branches need other outcomes; applying
events in arrival order. _Reopen when:_ a team needs GitHub issues or fields kept in step with Rumik.

## 14. Feature docs this design will produce

Each is written by the layer that ships it, describes only what is on `main`, and stays under 120
lines. The scope rule spans more than three features, so it goes to `docs/architecture.md` instead.

| Doc                                    | Written by layer | Holds                                                 |
| -------------------------------------- | ---------------- | ----------------------------------------------------- |
| `docs/architecture.md` (invariant)     | 2                | One scope per row; the guard; the access version      |
| `docs/features/workspace-and-teams.md` | 2                | Members, roles, teams, join requests, invitations     |
| `docs/features/scoped-sync.md`         | 3                | Feed per scope, exit and enter events, SQLite replica |
| `docs/features/issues.md`              | 3, 4             | Issues, keys, statuses, moving between teams          |
| `docs/features/views.md`               | 5                | Saved views, pins, calendar and timeline              |
| `docs/features/sprints.md`             | 6                | Sprints and rollover                                  |
| `docs/features/docs-bank.md`           | 1, 7             | Personal drafts, publishing, the file mirror          |
| `docs/features/agents.md`              | 8                | Delegated keys and leases                             |
| `docs/features/github-integration.md`  | 9                | App setup, pull request links, rules                  |

The last layer deletes this spec.

## 15. State of the art consulted

- Linear links pull requests by branch name or by key in the title or description, with closing and
  non-closing words, and lets each team set a status per event and per target branch; with several
  pull requests the status changes when the last one arrives. <https://linear.app/docs/github>
- GitHub does not retry failed deliveries; they are redelivered through the API.
  <https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries>
- GitHub signs deliveries with HMAC-SHA256 and expects an answer in ten seconds; the delivery id is
  reused on redelivery. <https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks>
- Self-hosted Plane creates its own GitHub App per instance and points the webhook at itself.
  <https://developers.plane.so/self-hosting/govern/integrations/github>
- GitHub's manifest flow registers an app, webhook URL included, from a JSON document.
  <https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest>
- Linear cycles are configured per team and roll unfinished issues over. <https://linear.app/docs/use-cycles>
- Plane's calendar is a layout over work-item dates. <https://docs.plane.so/core-concepts/issues/layouts>
- Linear encodes access in sync groups applied on the server. <https://linear.app/now/rebuilding-delta-sync-read-path>
- Convex has no row-level security; the pattern is a guard around every function, and unlisted
  tables are allowed unless the default policy denies. <https://stack.convex.dev/row-level-security>

Not found: whether Linear's automations move an issue backwards, and what happens to an issue's
cycle on a team move. Invariant 4 and decision 9 are this design's own choices.

## 16. Review this design already had

Decisions 1 to 8 were attacked by gpt-6.1-sol (high effort), which received only the claims and the
repository facts. Nine of its ten points were real and changed the design: no automatic publish from
files, agents as delegated actors, audience on the event, children inheriting scope, the access
version, the manifest as the base revision, no derived counts on shared rows, status and label
mapping on move, and one guard for every function. The tenth, offline key allocation, was already
answered by the `DRAFT` state. Decisions 9 to 12 and the owner's changes of 2026-12-09 (admins read
every team, join requests, personal documents as drafts, pull requests only, the timeline) have not
had that review.
