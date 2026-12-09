- **Status:** proposed (2026-12-09), revised after a second adversarial review the same day. Tracker: [NIW2-956](https://linear.app/niway/issue/NIW2-956/rumik-design-the-scoped-data-model-teams-issues-sprints-docs-bank).
- **Records:** no ADRs. This spec is the temporary record of the decisions. Each build layer writes the feature doc it ships (section 14), and the last layer deletes this spec.

## Summary (one minute)

The approved [v5 design](../design/v5/README.md) shows teams, issues, saved views, drafts and a docs tree, and the repository has no data model for any of it. This spec defines that model for Convex and its SQLite replica. Every row belongs to one scope: the workspace, a team or one member. A member reads the teams they were added to; admins read every team. Issues keep one workspace-wide key when they move between teams. Documents start as personal drafts and are mirrored to Markdown files agents can edit. A pull request's state moves its issue through rules each team configures.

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
| Sync feed         | One workspace-wide feed, no filter per reader | A sequence and a cursor per scope, exit and enter events, bodies off the feed   |
| Teams and members | Not defined anywhere                          | Members see only their teams; admins see all; join requests                     |
| Issue key         | "Mutable alias per workspace/project"         | One workspace counter; the key never changes on a team move                     |
| Documents         | Markdown is an export format                  | Personal draft, then published to a team or the workspace; a `.md` mirror       |
| Agents            | A key bound to a delegating user              | The delegator's current access, cut down by the key; never governance actions   |
| GitHub            | Named as an external tool, no model           | A pull request's state moves its issue through per-team rules                   |

## Decisions

Each decision's full record (what was rejected, consequences) is in section 13.

| #   | Decision                                                                                                             | Why                                                                                      | Reopen when                                         |
| --- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------- |
| 1   | Every root row carries one `scopeKey`: `ws`, `team:<id>` or `user:<memberId>`                                        | One rule covers team content, the three document levels, views and drafts                | Someone needs to share one object outside its scope |
| 2   | Members read the teams they were added to; owners and admins read every team                                         | The owner's rule: to see more, be added or ask                                           | A team must be hidden from admins                   |
| 3   | Children inherit their root's scope; a scope change writes an exit (naming the old scope) and an enter               | A move costs a constant number of writes, and old readers learn they must delete         | —                                                   |
| 4   | Each scope has its own sequence; each member has an access version the client reconciles before syncing              | No workspace-wide write hotspot; membership changes while a device is offline            | —                                                   |
| 5   | Issue keys are workspace-wide and survive a team move                                                                | Spec files and `[[RMK-N]]` links are named after the key                                 | Measured contention on the counter                  |
| 6   | Convex holds a document's truth; a `.md` mirror feeds private drafts; publishing is explicit                         | The web has no disk, and a file writer must not borrow publish rights                    | The layer 1 spike shows Markdown cannot round-trip  |
| 7   | A personal document is a draft only its author sees; publishing moves it to a team or `ws` without its draft history | The owner's rule: publishing says whose it is; earlier drafts stay private               | —                                                   |
| 8   | Membership is app-owned Convex tables; agents are delegated actors that never perform governance actions             | Access is checked in the data's transaction; a hijacked agent cannot grant itself access | Automation must outlive any one person              |
| 9   | A sprint belongs to one team; an issue is in at most one sprint; a team move drops it                                | The team owns its cadence                                                                | —                                                   |
| 10  | Calendar and timeline are view layouts over dates; there is no calendar entity                                       | Dates keep one source each: issue, sprint, project                                       | Meetings or events become a feature                 |
| 11  | GitHub: only pull request state, through one GitHub App per deployment                                               | The owner asked for merged or not; no central service is allowed                         | Someone needs GitHub issues or fields kept in step  |
| 12  | A webhook only triggers a re-read of the pull request; a rule fires when its computed target changes                 | GitHub neither orders nor reliably retries deliveries, and manual moves must stick       | —                                                   |
| 13  | Document bodies and comments never ride the live feed; the feed carries revision pointers                            | The tiered sync invariant: subscribing everyone to every body blows up Convex I/O        | Convex stops metering reactive reads                |

## Layers

| #   | What it builds                                                                                                   | Criteria            | Risk      | Depends on |
| --- | ---------------------------------------------------------------------------------------------------------------- | ------------------- | --------- | ---------- |
| 0   | Prerequisites: Better Auth inside Convex with verified email, the desktop SQLite driver, the shared core package | —                   | 🟡 Medium | —          |
| 1   | Spike: Markdown round trip, file edit to private changeset, body storage (snapshots or Yjs)                      | AC1, AC11           | 🔴 High   | —          |
| 2   | Contract: schema, scope helpers, the guard and its public allowlist; workspaces, members, teams, join requests   | AC2, AC3, AC5, AC19 | 🟡 Medium | 0          |
| 3a  | Issues core: statuses, labels, projects, issues, keys, private drafts                                            | AC6                 | 🟡 Medium | 2          |
| 3b  | Scoped sync: per-scope feed, exit and enter, access version, hydration, SQLite replica, bodies on open           | AC4, AC22           | 🔴 High   | 3a         |
| 4   | Moving an issue between teams                                                                                    | AC7, AC8            | 🟡 Medium | 3b         |
| 5   | Saved views, pins, default view, calendar and timeline layouts                                                   | AC9, AC21           | 🟢 Low    | 3b         |
| 6   | Sprints and rollover; sprint bands on calendar and timeline                                                      | AC14                | 🟢 Low    | 3a, 5      |
| 7   | Docs bank: personal drafts, publishing to a scope, the file mirror                                               | AC10, AC11, AC20    | 🔴 High   | 1, 3b      |
| 8   | Agents: delegated keys, governance block, leases                                                                 | AC12, AC13          | 🟡 Medium | 3a         |
| 9   | GitHub: app setup and install binding, webhook inbox, pull request links, status rules                           | AC15–AC18           | 🟡 Medium | 3b, 4      |

Layer 4 tests the sprint and lease guards with fixtures, since the fields exist from layer 3a.

## Open questions

Each has a default that applies unless the owner changes it.

1. **The name.** Default: `sprint` in code and in the interface.
2. **What the mirror folder holds.** Default: your personal documents, workspace documents and the documents of your teams, with a switch per scope.
3. **Admins acting in a team they are not in.** Admins read every team. Default: to write in a team (create, edit or move issues) an admin adds themselves first, which is visible. Managing the team (members, settings, rules) needs no membership.
4. **Who approves a join request.** Default: the team's lead or a workspace admin.
5. **Managed cloud.** Default: the operator of a shared deployment registers one GitHub App for it, and each workspace installs that app, bound as in section 9.1.
6. **Who writes in the workspace scope.** Default: any active member can publish a document to `ws` and propose edits to `ws` documents through changesets; owners and admins manage `ws` projects, labels and top-level folders.
7. **How bodies are stored.** The editor ADR names Tiptap with Yjs. Default: a body is a ProseMirror JSON snapshot with an integer revision, which is what changesets and the Markdown mirror need; live co-editing with Yjs comes later and saves to a revision. Layer 1 confirms or changes this.
8. **Time zone of a sprint.** Default: each team has an IANA time zone, inherited from the workspace, `UTC` when unset.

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
- Live multi-cursor co-editing (see open question 7).
- Migrating the existing ADRs to feature docs (section 12).

## Failures this must protect against

None of these has been observed: the product is not built. They are risks found by two adversarial reviews (section 16).

1. A file edited by a draft-only agent becomes live because the desktop publishes it with the human's session.
2. An agent keeps reading a team after its delegating member was removed from it.
3. A reader who lost access to a team keeps an issue in SQLite forever after it moved.
4. A move rewrites thousands of comments in one transaction and fails, or leaves the issue half moved.
5. A stale file save silently reverts an edit someone made on the web in between.
6. Converting a document to Markdown and back drops callouts, properties or block identity.
7. A workspace-scoped row, link or alias reveals that an issue exists in a team the reader is not in.
8. A moved issue keeps a status, label, assignee or spec link that only the source team has.
9. A device that was offline while its member left a team keeps that team searchable.
10. A removed member with a still-valid token keeps reading because one function skipped the guard.
11. An invitation is accepted by someone who merely claims the invited email.
12. An admin reads a member's unpublished personal document, or its earlier drafts after it is published.
13. A forged or replayed webhook moves issues, or another workspace claims an organization's installation.
14. Webhooks arriving out of order leave an issue In Progress after its pull request merged.
15. A failed delivery, or a delivery that failed inside Rumik after answering 200, is never retried.
16. A stranger opens a pull request from a fork that says "Fixes RMK-12" and moves the issue.
17. An abandoned pull request keeps an issue from ever completing, or a rule reverts a manual move.
18. A member of both teams receives the exit of a moved issue after its enter and deletes it.
19. A prompt-injected agent of an admin adds the admin to a team or changes GitHub rules.
20. Every edit to every document body is pushed to every connected client.

## Acceptance criteria

- [ ] **AC1** Every block type in the supported Markdown schema survives editor → `.md` → editor with the same structure, proven by a round-trip test suite; a file with constructs outside the schema is left untouched and shown with an import error.
- [ ] **AC2** Every public Convex function reaches data only through the guard's scoped database wrapper, except those on a reviewed public allowlist (auth, webhook, invitation preview); a test enumerates exported functions and fails on any other; a table missing from the policy is denied.
- [ ] **AC3** A member not added to team B receives no row and no feed event of B from any query, and an admin receives B's rows; a test with three members proves it.
- [ ] **AC4** Removing a member from a team raises their access version; on the next sync the client deletes that scope from SQLite, search and the mirror before applying or pushing anything; the server rejects a queued write to that scope, and the client keeps its text for the member to copy.
- [ ] **AC5** The last active owner cannot be removed, demoted or suspended; an invitation can only be accepted by the verified email it was issued to, compared case-insensitively, and never by a suspended member.
- [ ] **AC6** An issue created offline shows `DRAFT` and receives its `RMK-<n>` key when the server accepts it; two clients doing so at the same time receive different numbers; retrying the same operation id creates one issue.
- [ ] **AC7** Moving an issue from team A to team B keeps its key and logical id and writes a constant number of rows; a reader of A only loses it through an exit naming team A; a reader of both keeps it whatever order the exit and the enter arrive in.
- [ ] **AC8** A move maps the status by category and labels by name, drops the sprint, clears an assignee or spec that team B cannot read, and records each change in the activity; it is refused unless the mover is a member of both teams, or while an unexpired agent lease is active.
- [ ] **AC9** A private view is never returned to another member; a team view is returned to those who can read the team; pins and the default view are stored per member.
- [ ] **AC10** An unpublished personal document is not readable by anyone but its author, owners and admins included; a published team document is readable by those who can read the team; a workspace document by every member.
- [ ] **AC11** Editing a mirrored `.md` file creates a private changeset against the revision the file was exported from; nothing becomes live until Publish; a stale edit shows as a conflict; an unknown base becomes an unresolved draft; deleting a file never deletes the document.
- [ ] **AC12** After the delegating member loses access to team B, the agent's next call on B's data is denied; an agent whose key lacks the publish scope cannot publish; no agent can call a governance function, whatever its delegator's role.
- [ ] **AC13** An agent lease can be claimed, renewed by heartbeat and released, expires by itself, can be force-released by the team's lead or an admin, and a second claim while it is active is refused.
- [ ] **AC14** An issue is in at most one sprint; closing a sprint at its end in the team's time zone moves unfinished issues to the next sprint, or out of any sprint when there is none; running the close twice changes nothing.
- [ ] **AC15** A webhook with a bad signature is rejected; a processed delivery id is not processed again, a failed one is; any order of the same deliveries ends with the same pull request link state, proven by replaying permutations.
- [ ] **AC16** With the default rules, opening a linked pull request moves the issue to started and merging the last open closing one moves it to completed; a closed unmerged pull request does not block completion; a rule set to "no action" moves nothing; a status changed by hand is not reverted until a rule's target changes.
- [ ] **AC17** A pull request in a repository not linked to the issue's current team fires no rule; one from a fork by an author with no linked member fires no rule before it is merged; an installation already bound to one workspace cannot be bound to another.
- [ ] **AC18** Pull request events ignore issues that are still private drafts and never write into changesets; once the issue is published, the next event for its key links it.
- [ ] **AC19** A member can request to join a team; the request is visible only to the requester, the team's lead and admins; approving it adds the member and raises their access version.
- [ ] **AC20** Publishing a personal document moves it to the chosen team or `ws` scope and folder, records its author, exposes only the published revision, and readers of that scope receive it through an enter event.
- [ ] **AC21** Calendar and timeline layouts show issues and projects by their dates with no calendar entity; dragging keeps `startDate` no later than `dueDate`, and is disabled where the member cannot write.
- [ ] **AC22** Editing a document body or comment sends other readers only a revision pointer on the feed; the body is fetched when opened, or by the desktop's background pull for the mirror and search.

---

# Detail

Everything below supports the block above and makes no decision the tables lack. Nothing here is
implemented: the apps and packages are still the template's Todo starter.

## 1. Vocabulary

| Word      | Meaning                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------- |
| Workspace | The organization and the tenant. "Niway" is one workspace. `workspaceId` is on every table but the inbox.     |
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

| Action                                                                                               | Who                                                      |
| ---------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Read a team's rows                                                                                   | Its members, and every owner and admin                   |
| Create and edit issues, comments, docs in a team                                                     | Its members                                              |
| Move an issue from team A to team B                                                                  | A member of both teams                                   |
| Change a team's statuses, labels, sprints, rules                                                     | The team's lead or a workspace admin                     |
| Add or remove team members, approve a join request                                                   | The team's lead or a workspace admin                     |
| Force-release an agent lease                                                                         | The team's lead or a workspace admin                     |
| Ask to join a team                                                                                   | Any member                                               |
| Publish a document to `ws`, propose edits to one                                                     | Any active member                                        |
| Manage `ws` projects, labels and top-level folders                                                   | Owner or admin                                           |
| Invite, suspend or remove workspace members                                                          | Owner or admin                                           |
| Change roles, delete the workspace, connect GitHub                                                   | Owner                                                    |
| Read a `user:<id>` row (personal docs, drafts, views)                                                | That member only. Owners and admins are not an exception |
| Any governance action (the rows above that change who can do what, plus integrations and agent keys) | Never an agent                                           |

Reading and writing are checked separately from authentication: a valid token proves identity
and nothing else. A suspended or removed member's calls return `MEMBER_REVOKED`, and the client
wipes its local copy of that workspace.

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

| Table                | Scope | Fields                                                                                                                                        |
| -------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspaces`         | —     | `name`, `slug`, `issuePrefix` (`RMK`), `previousPrefixes` (old prefixes still resolved), `timezone`                                           |
| `issueCounters`      | —     | `workspaceId`, `next`. Its own row, so the counter does not contend with workspace edits. Never synced                                        |
| `scopeSequences`     | —     | `workspaceId`, `scopeKey`, `seq`. One feed sequence per scope. Never synced                                                                   |
| `members`            | `ws`  | `userId` (issuer + subject of the identity), `role`, `status` (active, suspended, removed), `accessVersion`, `displayName`                    |
| `teams`              | `ws`  | `name`, `key` (the chip, `DV`), `timezone?`, `parentTeamId?` (reserved), `defaultStatusId`                                                    |
| `teamMembers`        | team  | `teamId`, `memberId`, `role` (lead, member). In the team's scope, so outsiders do not see who is in it                                        |
| `teamJoinRequests`   | —     | `teamId`, `memberId`, `message?`, `status` (pending, approved, declined), `decidedBy?`. Never synced; one pending request per member and team |
| `invitations`        | —     | `email` (lowercased), `role`, `teamIds`, `tokenHash`, `invitedBy`, `expiresAt`, `acceptedAt?`, `revokedAt?`. Never synced                     |
| `agents`             | user  | `delegatingMemberId`, `name`, `status`                                                                                                        |
| `agentKeys`          | —     | `agentId`, `keyHash`, `scopes`, `teamIds?` (narrows to these teams), `personalScope` (default off), `expiresAt`, `revokedAt?`. Never synced   |
| `externalIdentities` | `ws`  | `memberId`, `provider`, `externalUserId`, `login`. Links a member to their GitHub account                                                     |

Join requests are served by two queries instead of the feed: the requester's own list, which hides
who declined, and a team's pending list for its lead and admins. A request is refused when the
member is already in the team or suspended.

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

| Table              | Scope           | Fields                                                                                                        |
| ------------------ | --------------- | ------------------------------------------------------------------------------------------------------------- |
| `statuses`         | team            | `teamId`, `name`, `category` (backlog, unstarted, started, review, completed, canceled), `position`           |
| `labels`           | team or `ws`    | `name`, `color`                                                                                               |
| `projects`         | team or `ws`    | `name`, `state`, `leadMemberId?`, `startDate?`, `targetDate?`. No stored counts                               |
| `sprints`          | team            | `teamId`, `number`, `name?`, `startsOn`, `endsOn`, `closedAt?`. Sprints of one team never overlap             |
| `issues`           | team            | see below                                                                                                     |
| `issueRelations`   | child of `from` | `fromIssueId`, `toIssueId`, `type` (blocks, relates, duplicates). The writer must be able to read both issues |
| `issueKeyAliases`  | —               | `key`, `issueId`. Only for merged issues. Never synced; a lookup returns nothing the caller cannot read       |
| `comments`         | child           | `rootKind`, `rootId`, `parentCommentId?`, `body`, `author` (an actor)                                         |
| `attachments`      | child           | `rootKind`, `rootId`, `storageId`, `name`, `size`, `mime`. Bound only from an upload the same member started  |
| `pendingUploads`   | —               | `storageId`, `uploadedBy`, `expiresAt`. Never synced                                                          |
| `bodies`           | child           | `rootKind`, `rootId`, `rev`, `schemaVersion`, the editor state, or a file storage reference when it is large  |
| `pullRequestLinks` | child of issue  | see section 9.2                                                                                               |

`issues` fields:

| Field                         | Notes                                                                                        |
| ----------------------------- | -------------------------------------------------------------------------------------------- |
| `number`                      | Empty until the server first accepts it, then the workspace counter. Shown as `<prefix>-<n>` |
| `teamId`, `scopeKey`          | Always `team:<teamId>`                                                                       |
| `title`                       |                                                                                              |
| `statusId`                    | A status of the same team                                                                    |
| `priority`                    | 0 none, 1 urgent, 2 high, 3 medium, 4 low, as in the design                                  |
| `labelIds`                    | Up to 25 labels, stored on the issue so a move rewrites one row                              |
| `assigneeMemberId?`           | A person who can read the team. An agent never becomes the assignee                          |
| `lease?`                      | `{ agentId, tokenHash, expiresAt, runUrl? }`: the chip `Claude · 14m`                        |
| `projectId?`                  | A project of the same team, or a workspace project                                           |
| `sprintId?`                   | A sprint of the same team; at most one                                                       |
| `parentIssueId?`              | Sub-issues. A parent may be in another team; the client shows it only when it can read it    |
| `estimate?`                   | Points                                                                                       |
| `startDate?`, `dueDate?`      | Calendar dates without a time; `startDate` is never after `dueDate`                          |
| `specDocId?`                  | The `Spec` link of the design                                                                |
| `sortKey`                     | Fractional key for manual order                                                              |
| `completedAt?`, `canceledAt?` | Set and cleared as the status enters and leaves those categories                             |

A private draft issue lives only in its changeset; it never appears in `issues` until published.
An issue created live while offline waits in the client's outbox and shows `DRAFT` until the server
gives it a number.

The activity of an issue is a query over the operations whose `rootId` is that issue, authorized
by the issue's current scope. It is not synced through the feed. Operations store display names
next to ids, so a moved issue's history reads correctly without the source team's statuses.

A relation is a child of its `from` issue. The reverse side ("blocked by") is computed on the
client from relations it holds, so a relation never tells a reader about an issue they cannot see.

### 3.3 Views

| Table       | Scope                   | Fields                                                                                                                  |
| ----------- | ----------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `views`     | user, team (`ws` later) | `teamId?` (empty for cross-team), `name`, `filters`, `display` (`layout`, `groupBy`, `orderBy`, `fields`, `dateFields`) |
| `pins`      | user                    | `targetKind`, `targetId`, `sortKey`                                                                                     |
| `teamPrefs` | user                    | `teamId`, `defaultViewId`                                                                                               |

`layout` is `list`, `board`, `calendar` or `timeline`. A view stores filters, never row ids, and is
evaluated against the client's store. The built-in views of the design (`All issues`, `Active`,
`Needs attention`, `Ready for agents`, `Agent leases`) are presets in code. Changing a view's
visibility from `Private` to `Dev team` is a scope change and uses the exit and enter events; a
view shared to a team must filter only that team. A missing default view falls back to the preset.

### 3.4 Documents

| Table          | Scope            | Fields                                                                                                                                 |
| -------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `docs`         | `ws`, team, user | `kind` (doc, folder), `parentId?`, `name` (unique among siblings, ignoring case), `title`, `authorMemberId`, `headRev`, `publishedAt?` |
| `bodies`       | child            | the head, as in 3.2                                                                                                                    |
| `docRevisions` | child            | `rev`, snapshot reference, `author`, `changesetId?`                                                                                    |
| `docLinks`     | child of `from`  | `fromDocId`, `targetKey` (the text `RMK-42` or a document id). Resolved by each client against what it can read                        |

A new document starts in its author's user scope. There it is a draft only the author sees, and it
may stay personal for good. Publishing applies to one document at a time, never a folder. The author
picks a team they belong to, or `ws`, and a folder in that scope. The published document starts its
history at the published revision; its personal revisions are deleted, so earlier drafts never reach
the new readers. It keeps `authorMemberId`. A name that collides in the target folder gets a suffix.
Once published, edits by anyone go through private changesets like any other live document. A path
is derived from `parentId` and `name`, so renaming a folder writes one row.

### 3.5 Drafts

| Table          | Scope          | Fields                                                                                                                            |
| -------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `changesets`   | `user:<owner>` | `ownerMemberId`, `createdBy` (actor), `name`, `status`, `source` (app, cli, mcp, file)                                            |
| `changesetOps` | child          | `seq`, `opType` (create, update, delete, move), `targetKind`, `targetId`, `targetScopeKey`, `baseRev` or `unknownBase`, the patch |

A changeset is always in its owner's user scope. Publish re-checks every operation against the
owner's access at that moment, as the drafts ADR already requires. An operation whose target left
the owner's scopes fails with `ACCESS_LOST` and shows nothing of the target.

### 3.6 Sync and integration tables

| Table             | Synced | Fields                                                                                                                                                                                                           |
| ----------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `operations`      | yes    | `operationId` (unique, the client's idempotency key), `scopeKey`, `seq`, `kind`, `fromScopeKey?` (on exit), `rootKind`, `rootId`, `entityKind`, `entityId`, `patch`, `actor`, `onBehalfOf?`, `source`, `ruleId?` |
| `integrations`    | `ws`   | `provider`, `status`, `installationId` (bound to one workspace), `accountLogin`, `connectedBy`, `redeliveryCursor`                                                                                               |
| `repoLinks`       | team   | `integrationId`, `repoExternalId`, `repoFullName`, `teamId`                                                                                                                                                      |
| `automationRules` | team   | `teamId`, `trigger`, `conditions`, `action`, `enabled`, `position`                                                                                                                                               |
| `externalEvents`  | no     | `deliveryId` (unique), `provider`, `installationId`, `workspaceId?` (filled when routed), `eventType`, `payload`, `status`, `attempts`, `error?`. Deployment-wide                                                |

## 4. Scoped sync

This changes the [tiered sync ADR](../adr/0002-tiered-local-first-sync-over-convex.md), whose feed
is `workspaceSeq > lastSeq` for the whole workspace.

1. **Audience and sequence per scope.** Each operation stores the scope that may read it and takes
   the next number of that scope's sequence. A child's operation copies its root's scope at write
   time. The feed query is `(workspaceId, scopeKey, seq > cursor)`, one cursor per scope, all warm
   scopes in one sync call.
2. **What rides the feed.** Root rows and small children (labels, relations, pull request links,
   lease) ride the feed. Bodies, comments and revisions do not: their operations put only
   `{ rootId, headRev }` on the feed, and the body is fetched when opened. The desktop pulls bodies
   of held scopes in the background, at low priority, for the mirror and the search index.
3. **Scope change.** Moving a root from scope A to scope B writes two operations in one mutation:
   `exit` in A with only the logical id and `fromScopeKey = A`, and `enter` in B with the row and
   its small children inline. A client applies an exit only when its local copy still has scope A,
   so a reader of both scopes keeps the row whatever order the two events arrive in.
4. **Hydration after enter.** The client records a pending hydration in the same SQLite
   transaction as the enter and the cursor, then fetches the root's large children. The server
   answers with an `asOfSeq`, so later operations up to it are skipped, or with `gone` when the
   root has since left the reader's scopes; `gone` deletes it and never blocks the sync.
5. **Access version.** Any change to a member's role, status or team membership raises
   `members.accessVersion`. The client sends the version it holds with every sync call. On a
   mismatch the server answers with the new scope set and nothing else. The client deletes lost
   scopes from SQLite, the search index and the mirror (moving unimported file edits to a
   conflicts folder first), and bootstraps gained scopes. Only then does it apply or push.
6. **Bootstrap.** A snapshot of a scope records the scope's sequence before the first page; the
   delta sync then resumes from it and skips operations older than a row's own revision.
7. **Stale writes.** The server checks access when it applies an operation, not when the device
   queued it. A write to a scope the member lost is rejected; the client keeps its text in a
   rejected list the member can copy or discard.
8. **Retention.** Exit events are kept as long as the log is. A cursor older than the retained log
   forces a snapshot bootstrap of that scope.
9. **What cannot be done.** A copy that was exported, or a device that never reconnects, cannot be
   recalled. The interface says so when an admin removes someone.

A device keeps `ws`, the user scope and the member's teams warm. An admin who opens a team they are
not in reads it into memory only: it never reaches SQLite, the search index or the mirror, and it is
dropped when the view closes or the access version changes. Cross-team views and local search cover
warm teams.

## 5. Moving an issue between teams

One mutation, in this order:

1. Check the mover is a member of both teams and no unexpired lease is active; clear an expired one.
2. Map the status to the target team's first status of the same category; fall back to the target's
   default status. Set or clear `completedAt` and `canceledAt` from the new category.
3. Keep workspace labels. Replace each team label by the target team's label of the same name; drop
   the ones with no match.
4. Clear `sprintId`. Clear `projectId` when the project belongs to the source team. Clear the
   assignee when they cannot read the target team, and `specDocId` when it is a source team document.
5. Set `teamId` and `scopeKey`. The key, the logical id, comments, links and history stay.
6. Write the `exit` and `enter` operations, with the mapped and dropped values, by name, in the
   patch so the activity shows them.

Sub-issues do not follow their parent. Open changesets that target the issue keep their `baseRev`
and meet the move as a conflict at publish, or `ACCESS_LOST` when the owner cannot read team B.
Pull request links stay; section 9 decides whether they still fire rules.

## 6. Documents and the file mirror

- The desktop app and the CLI can mirror documents into a folder: one folder per scope, one `.md`
  file per document, frontmatter with the logical id and properties.
- A manifest in SQLite records, per path, the document id, the exported revision and a content
  hash. The manifest, not the path or the frontmatter, identifies a file.
- When a file's hash differs from the manifest, the change is imported as an operation in a private
  changeset whose `baseRev` is the manifest's revision. The mirror never writes a newer revision
  over a file that has unimported changes, so the manifest's revision stays the true base.
- A tracked path that disappears while a new path appears with the same frontmatter id is a rename.
  Frontmatter never changes a document's scope, author or publication.
- Deleting a file never deletes a document. The mirror warns and restores it on the next export;
  archiving is an explicit command or a button.
- A new file in the personal folder becomes a new personal document. A new file in a team or
  workspace folder becomes a new document inside a private changeset.
- A file whose base cannot be established becomes an unresolved draft; the latest revision is never
  assumed. A file with constructs outside the schema stays as it is, with an import error shown.
- When a document leaves the mirror (published elsewhere, moved, access lost) while its file has
  unimported edits, the file moves to a conflicts folder instead of being removed.
- Publishing is the same explicit action as for any draft. The publisher is the member, or an agent
  whose key has the publish scope.
- An agent that works for a long time uses `rumik docs checkout` to get a working copy with its own
  manifest, instead of sharing the desktop's folder.
- Paths are sanitized on export: no traversal, no symlinks followed, case-insensitive collisions
  resolved by a suffix.

Layer 1 exists because decision 6 depends on a claim nobody has tested: that the editor's schema
round-trips through Markdown. If it does not, the alternative is a narrower editor schema with
Markdown as the stored form, which would reopen the editor choice in the
[frontend and editor ADR](../adr/0008-frontend-desktop-mobile-editor-and-sqlite-drivers.md). Layer 1
also settles open question 7.

## 7. Agents

- An agent belongs to the member who created it. Its keys carry scopes such as `read`,
  `drafts:write`, `publish`, `lease`, and may narrow to a list of teams. A key reads the delegator's
  personal scope only when `personalScope` is on.
- On every call the guard resolves the key to the agent, the agent to its member, and computes the
  member's current readable and writable scopes. The agent gets that set, cut down by the key.
  There is no stored agent membership to go stale.
- The guard refuses every governance function to an agent, whatever its delegator's role: members,
  roles, invitations, teams, join requests, integrations, repository links, rules and agent keys.
- Agent writes go to changesets owned by the delegating member unless the key has `publish`.
- A lease is a field of the issue, as in the [agent interface ADR](../adr/0004-shared-core-sdk-cli-mcp-and-playbooks.md).
  The human assignee stays; the lease shows who is working now. An expired lease counts as none,
  and the team's lead or an admin can release one.
- An agent that must outlive any one person is a service account. That is not modeled here.

## 8. Sprints, calendar and timeline

- A team creates sprints with a start and an end date, in the team's time zone. Sprints of one team
  never overlap, so "the next sprint" is the earliest unclosed one after the current. Its state
  (upcoming, active, closed) follows from the dates and `closedAt`.
- A scheduled server job closes a sprint after its end in the team's time zone. Issues whose status
  is not completed or canceled move to the next sprint, or out of any sprint when there is none. The
  job works in batches, marks the sprint as closing first, and running it twice changes nothing. It
  writes as the actor `system`, and the activity shows the rollover.
- An issue is in at most one sprint. Past sprints are found in the issue's activity.
- The `calendar` layout places issues on their `dueDate` and shows sprints and project target
  dates. Dragging an issue to a day edits its `dueDate`; a day before its `startDate` moves the start
  by the same amount.
- The `timeline` layout draws a bar from `startDate` to `dueDate` per issue, with sprints and
  projects as ranges behind them. An issue with one date shows as a one-day marker whose edge sets
  the other. Dragging edits those dates, as field-level patches the outbox merges per issue.
- Drag is disabled where the member cannot write, including a team an admin only reads, and for
  dates that are not editable (`createdAt`, `completedAt`).

## 9. GitHub integration

Only the state of pull requests reaches Rumik. GitHub issues are not linked, no field is copied,
and Rumik never writes to GitHub.

```mermaid
---
title: How does a pull request move a Rumik issue? (proposal)
---
flowchart LR
  GH["GitHub webhook"] --> IN["Inbox: verify signature, store by delivery id"]
  IN --> READ["Re-read the pull request from GitHub"]
  READ --> LINK["Update its links"]
  LINK --> RULES["Compute each rule's target from all links"]
  RULES --> OP["If the target changed: live operation by the integration actor"]
```

### 9.1 Setup

Each deployment has its own GitHub App. Self-hosted and customer-owned deployments create it with
`rumik setup github`, which uses GitHub's app manifest flow and stores the app id, private key and
webhook secret as deployment environment values, never in a table. The webhook points at that
deployment's own HTTP endpoint.

A workspace owner installs the app on a GitHub organization. The install callback carries a signed,
short-lived state tied to that workspace, and Rumik asks GitHub, with the owner's own GitHub
authorization, that they can reach that installation. One installation binds to one workspace. A
team lead then links repositories to the team (`repoLinks`). The app asks for read access to pull
requests and metadata only.

### 9.2 Pull request links

`pullRequestLinks` is a child of an issue: `issueId`, `provider`, `externalId`, `repoExternalId`,
`repoFullName`, `number`, `url`, `title`, `state` (draft, open, merged, closed), `reviewRequested`,
`targetBranch`, `isClosing`, `isFork`, `authorExternalId`, `trusted`, `externalUpdatedAt`,
`unlinkedAt?`. One pull request may link to issues in several teams, one row each.

- **Linking.** A pull request links to an issue when its branch name, title or description contains
  the key, at most ten keys per pull request. A key in the branch name or the title, or after
  `Fixes`, `Closes` or `Resolves`, makes the link closing. A key after `Refs`, or anywhere else in
  the description, makes it non-closing. A key removed by an edit marks the link unlinked.
- **Repository.** A link fires rules only while its repository is linked to the issue's current
  team. After a move to a team without that repository, the link stays visible and fires nothing.
- **Trust.** A link is trusted when the pull request does not come from a fork, or its author is an
  active linked member of the issue's team. An untrusted link is shown on the issue, its title is
  marked as external, and it fires no rule until it is merged; a merge by someone with write access
  to the repository makes it trusted.

### 9.3 Rules

A rule is a row: a trigger, optional conditions (repository, target branch pattern) and one action,
either "set this status" or "no action". Rules start as these defaults and teams change them over
time. A rule only looks at links that match its conditions, so a `staging` rule and a `main` rule
work side by side, as Linear's branch rules do.

| Trigger, computed over the rule's links                 | Default action                          |
| ------------------------------------------------------- | --------------------------------------- |
| Every trusted link is a draft                           | No action                               |
| At least one trusted link is open                       | Set the team's first `started` status   |
| At least one trusted open link has a review requested   | Set the team's first `review` status    |
| At least one closing link merged and none open or draft | Set the team's first `completed` status |
| Every link closed without merge                         | No action                               |

Closed unmerged links are ignored by the merged trigger, so an abandoned pull request never blocks
completion.

### 9.4 Invariants

1. The endpoint verifies `X-Hub-Signature-256` over the raw body in constant time, stores the event
   under `X-GitHub-Delivery`, and answers within GitHub's ten seconds. Work happens afterwards.
2. A delivery id already processed or processing is skipped; a failed one runs again.
3. The payload is only a trigger: processing re-reads the pull request from GitHub and stores that
   state. Any order of deliveries ends with GitHub's current state.
4. A rule computes its target from the current state of its links. The integration writes only
   when that target differs from the one it computed last time, so a status set by hand stays until
   the pull requests change what the rule would do.
5. A status rule only moves an issue forward by category order.
6. Rules run on the server, on live issues. A private draft issue is never linked or moved; once it
   is published, the next event for its key links it.
7. The integration writes live operations as `{ kind: integration, id }`, with `onBehalfOf` set to
   the linked member when there is one, and `ruleId` set. It does not use changesets: a person with
   rights configured the rule, and nobody would be there to publish a merge.
8. Two scheduled jobs: one retries failed inbox events; one asks GitHub for failed deliveries since
   the stored cursor and redelivers them, because GitHub does not retry. Open links are refreshed
   once a day in batches that respect GitHub's rate limit.

## 10. SQLite replica

One database file per deployment, workspace and member, so a second account on the same device
never shares rows. Today the desktop opens one fixed `app.db`; layer 0 replaces it with a file per
profile. It holds a mirror table per synced Convex table, plus:

| Table               | Purpose                                                      |
| ------------------- | ------------------------------------------------------------ |
| `sync_cursors`      | `scope_key`, `last_seq`                                      |
| `access_state`      | `access_version`, the scope set last confirmed by the server |
| `outbox`            | Queued operations with their operation ids                   |
| `rejected_outbox`   | Operations the server refused, kept for the member to copy   |
| `pending_hydration` | `root_id`, `min_seq`: enters whose large children are due    |
| `mirror_manifest`   | `path`, `doc_id`, `rev`, `content_hash`                      |
| Search index        | Full-text over titles, and bodies the device holds           |

Rule evaluation, permission checks and key allocation never run on the client. The client applies
its own writes optimistically and accepts the server's verdict.

## 11. Repository state

- Convex schema: only `categories` and `todos` (`packages/convex-api/convex/schema.ts`).
- Auth: Better Auth stores users in Postgres (`packages/infra-auth`, `packages/infra-db`), while
  the auth ADR places them in Convex. Layer 0 moves it.
- Desktop: one `todos` table through `rusqlite` and typed Tauri commands, single user, one fixed
  `app.db` (`apps/desktop-tauri/src-tauri/src/lib.rs`). The frontend ADR names `tauri-plugin-sql`;
  layer 0 decides. The default is to keep `rusqlite` behind typed commands, which matches the
  repository rule that the webview never sends SQL.
- The hub has no page on multi-tenant teams and roles. Its security-hardening and domain-modeling
  pages apply: scope every mutating query, verify through the membership id, keep `MemberId`
  distinct from `UserId`.

## 12. Existing ADRs this design contradicts

The repository keeps feature docs instead of ADRs; the existing `docs/adr/` files predate that
choice. All of them except the license and frontend ones are `proposed`, and none is implemented.
This spec takes precedence where they disagree. Migrating them (most would be deleted, as nothing
they describe exists in code) is a separate change that needs the owner's approval of a manifest.

| Existing ADR                                                                                    | Where this design differs                                                                                                       |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| [Logical IDs and operation model](../adr/0001-logical-ids-and-operation-model.md)               | Adds Member, Team, View, Sprint; operations gain `scopeKey` and `operationId`; one sequence per scope instead of `workspaceSeq` |
| [Tiered sync](../adr/0002-tiered-local-first-sync-over-convex.md)                               | The feed is filtered by scope, with exit and enter events and an access version; Yjs deferred                                   |
| [Private drafts](../adr/0003-confluence-style-private-drafts-and-changesets.md)                 | `reviewerIds` deferred; file edits are a changeset source                                                                       |
| [Agent interfaces](../adr/0004-shared-core-sdk-cli-mcp-and-playbooks.md)                        | Markdown is a working mirror, not only an export                                                                                |
| [Auth](../adr/0005-decentralized-auth-better-auth-and-byoc.md)                                  | Applied as written; membership tables and the delegation rule are now specified                                                 |
| [Frontend, editor and SQLite](../adr/0008-frontend-desktop-mobile-editor-and-sqlite-drivers.md) | Bodies as revision snapshots first, Yjs later; `rusqlite` kept by default; the mirror of layer 7                                |

## 13. Decision records

These replace ADRs while the design is open. Each layer moves the records it ships into its feature
doc's `## Decisions`, as one bullet with what was rejected and when to reopen.

**1–4. One scope per row, inherited by children, exit and enter, a sequence per scope, an access
version.** The existing feed sends every client the whole workspace, so a member of one team would
store every other team's rows. Convex has no row-level security and no sync-boundary filter
([Convex](https://stack.convex.dev/row-level-security)); the sync engines surveyed do not document
how already-synced rows are removed on revocation. _Rejected:_ an access list per object (Notion
style), which makes every read join a list and the feed per user; workspace-wide visibility, which
contradicts the requirement; a `scopeKey` on every child, which makes a move rewrite every comment;
filtering the feed by a row's current scope, which never tells old readers that a row left; one
workspace sequence, which makes every write in every team contend on one row. _Consequences:_
cross-scope references must not leak (no stored counts on workspace projects; links store keys
that each client resolves; aliases are server-only); exit events are retained as long as the log.
_Reopen when:_ someone needs to share one object outside its scope; the expected answer is an
additive `grants` table.

**2. Members read only their teams; admins read all.** The owner's rule: a collaborator sees the
teams they were assigned to and asks or gets added to see more. _Rejected:_ public teams with a
private flag (the first proposal), because it adds a second visibility rule the owner does not
want; admins excluded from team content, because admins manage the workspace. _Consequences:_ an
admin's device reads non-member teams into memory only. _Reopen when:_ a team must be hidden from
admins (legal, HR).

**5. Workspace-wide keys.** Linear gives a moved issue a new key and redirects the old one
([Linear](https://linear.app/docs/move-to-new-team), read through a search summary). Here spec files
and `[[RMK-N]]` links are named after the key, so a key change would rename files. _Rejected:_ a key
per team with a redirect; random short ids, which people cannot say; reserved number blocks per
device, which the `DRAFT` state makes unnecessary; an alias row per issue on a prefix rename, which
cannot fit one transaction in a large workspace. _Reopen when:_ measured contention on the counter
delays publishes.

**6–7. Convex holds a document's truth; personal drafts; a file mirror.** The owner asked for files
agents can modify, backed by Convex, and for a personal document to stay the author's until
published, saying whose it is. Obsidian keeps the file as truth
([Obsidian](https://obsidian.md/help/sync/troubleshoot)); AFFiNE keeps collaborative state and
exports Markdown ([AFFiNE](https://affine.pro/blog/next-chapter-of-affine)). _Rejected:_ the file as
truth with Convex as backup, because the web has no disk and drafts, permissions and simultaneous
editing need structured data; database only with agents through the API, because agents work well
on files; publishing automatically on a clean merge (the first proposal), because a draft-only agent
would become a live writer with the human's session; publishing with the draft history, because new
readers would see what the author deleted. _Reopen when:_ the layer 1 spike shows the editor's schema
cannot round-trip through Markdown.

**8. App-owned membership; agents as delegated actors without governance.** The auth ADR already
puts memberships in Convex tables and binds agent keys to a delegating user. Better Auth's
organization plugin has teams and invitations
([Better Auth](https://www.better-auth.com/docs/plugins/organization)), but in the Convex component
its tables live apart from the app's ([maintainer, 2025](https://github.com/get-convex/better-auth/issues/30),
not re-checked). _Rejected:_ the plugin as authority, because access could not be checked in the
data's transaction or synced to SQLite without a second copy; agents as team members, because they
would keep a team after their human lost it; agents inheriting their delegator's admin powers,
because a prompt-injected agent could add its delegator to any team. _Reopen when:_ automation must
outlive any one person (service accounts).

**9–10. Team sprints; calendar and timeline as layouts.** Linear configures cycles per team and rolls
unfinished issues over ([Linear](https://linear.app/docs/use-cycles)); Plane's calendar is a layout
over due dates ([Plane](https://docs.plane.so/core-concepts/issues/layouts)). The owner wants to see
dates and a timeline, nothing more. _Rejected:_ a calendar event entity, which would give dates a
second source; overlapping sprints, which make rollover ambiguous. _Reopen when:_ meetings or events
become a feature.

**11–12. Pull request state through a per-deployment app; rules on re-read state, edge-triggered.**
The owner wants an issue to follow whether its pull request merged. The architecture forbids a
mandatory Niway service, and a GitHub App has one webhook URL; self-hosted Plane registers one app
per instance ([Plane](https://developers.plane.so/self-hosting/govern/integrations/github)). GitHub
does not retry failed deliveries and promises no order
([GitHub](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries)),
and its timestamps have one-second resolution. Linear maps pull request events to statuses per team
and per target branch ([Linear](https://linear.app/docs/github)). _Rejected:_ syncing GitHub issues
or fields (the first proposal), which the owner did not ask for and which brings loops; a central
relay; hard-coded "merged means done"; trusting payload order or `updated_at`, which a second
review showed cannot converge; re-applying rules on every event, which reverts manual moves.
_Consequences:_ one GitHub API call per delivery, inside the 5,000 requests per hour an installation
gets. _Reopen when:_ a team needs GitHub issues or fields kept in step with Rumik.

**13. Bodies off the live feed.** The repository's architecture invariant already keeps long-form
bodies unsubscribed until opened. The first version of this spec had body and comment operations
ride the scoped feed, which would push every edit of every document to every connected client.
_Rejected:_ full bodies on the feed; no bodies on the desktop at all, which would break offline
search and the mirror. _Reopen when:_ Convex stops metering reactive reads.

## 14. Feature docs this design will produce

Each is written by the layer that ships it, describes only what is on `main`, and stays under 120
lines. The scope rule spans more than three features, so it goes to `docs/architecture.md` instead.

| Doc                                    | Written by layer | Holds                                                                 |
| -------------------------------------- | ---------------- | --------------------------------------------------------------------- |
| `docs/architecture.md` (invariant)     | 2, 3b            | One scope per row; the guard; the access version; bodies off the feed |
| `docs/features/workspace-and-teams.md` | 2                | Members, roles, teams, join requests, invitations                     |
| `docs/features/scoped-sync.md`         | 3b               | Feed per scope, exit and enter, hydration, SQLite replica             |
| `docs/features/issues.md`              | 3a, 4            | Issues, keys, statuses, moving between teams                          |
| `docs/features/views.md`               | 5                | Saved views, pins, calendar and timeline                              |
| `docs/features/sprints.md`             | 6                | Sprints and rollover                                                  |
| `docs/features/docs-bank.md`           | 1, 7             | Personal drafts, publishing, the file mirror                          |
| `docs/features/agents.md`              | 8                | Delegated keys, the governance block, leases                          |
| `docs/features/github-integration.md`  | 9                | App setup, pull request links, rules                                  |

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
cycle on a team move. Invariant 5 of section 9.4 and decision 9 are this design's own choices. Not
checked yet: how often GitHub sends two state changes of one pull request within the same second;
re-reading the pull request (invariant 3) makes the answer irrelevant to correctness.

## 16. Reviews this design had

- **First review** (gpt-6.1-sol, high effort, decisions 1 to 8, given only the claims and the
  repository facts). Nine of its ten points changed the design: no automatic publish from files,
  agents as delegated actors, audience on the event, children inheriting scope, the access version,
  the manifest as the base revision, no derived counts on shared rows, status and label mapping on
  move, one guard for every function. The tenth, offline key allocation, was already answered by
  the `DRAFT` state.
- **Second review** (Gemini 4 Neon, high effort, the whole spec after the owner's changes): 8
  blockers, 11 should-fix, 4 nits. All 8 blockers were accepted: exit naming its scope (B1),
  re-reading pull requests instead of trusting order (B2), link aggregation and edge-triggered rules
  (B3), no governance for agents (B4), publishing without draft history and with a target folder
  (B5), join requests off the user scope (B6), installation binding and inbox retries (B7), bodies
  off the feed (B8). The should-fix points were accepted with small changes: a sequence per scope,
  labels on the issue, ephemeral admin reads, sprint time zones and no overlap, date invariants,
  mirror renames and deletes, missing columns, rewritten criteria, and a layer 0 with layer 3 split
  in two. Its per-layer build plan is input for the execution plan written at build time, not part
  of this spec.
