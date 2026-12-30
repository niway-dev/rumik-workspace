- **Status:** approved (2026-12-09); layers 0–3b and the desktop replica are shipped on `main` (PRs #7–#34), and so are layers 4 and 9a and the sync-schema guard. Section 9 (GitHub linking and branch names) and the Layers 4–9 wave plan were revised on 2026-12-11 after auditing the built schema and sync engine. Tracker: [NIW2-956](https://linear.app/niway/issue/NIW2-956/rumik-design-the-scoped-data-model-teams-issues-sprints-docs-bank).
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

| #   | Decision                                                                                                                                                                     | Why                                                                                                                                                               | Reopen when                                           |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| 1   | Every root row carries one `scopeKey`: `ws`, `team:<id>` or `user:<memberId>`                                                                                                | One rule covers team content, the three document levels, views and drafts                                                                                         | Someone needs to share one object outside its scope   |
| 2   | Members read the teams they were added to; owners and admins read every team                                                                                                 | The owner's rule: to see more, be added or ask                                                                                                                    | A team must be hidden from admins                     |
| 3   | Children inherit their root's scope; a scope change writes an exit (naming the old scope) and an enter                                                                       | A move costs a constant number of writes, and old readers learn they must delete                                                                                  | —                                                     |
| 4   | Each scope has its own sequence; each member has an access version the client reconciles before syncing                                                                      | No workspace-wide write hotspot; membership changes while a device is offline                                                                                     | —                                                     |
| 5   | Issue keys are workspace-wide and survive a team move                                                                                                                        | Spec files and `[[RMK-N]]` links are named after the key                                                                                                          | Measured contention on the counter                    |
| 6   | Convex holds a document's truth; a `.md` mirror feeds private drafts; publishing is explicit                                                                                 | The web has no disk, and a file writer must not borrow publish rights                                                                                             | The layer 1 spike shows Markdown cannot round-trip    |
| 7   | A personal document is a draft only its author sees; publishing moves it to a team or `ws` without its draft history                                                         | The owner's rule: publishing says whose it is; earlier drafts stay private                                                                                        | —                                                     |
| 8   | Membership is app-owned Convex tables; agents are delegated actors that never perform governance actions                                                                     | Access is checked in the data's transaction; a hijacked agent cannot grant itself access                                                                          | Automation must outlive any one person                |
| 9   | A sprint belongs to one team; an issue is in at most one sprint; a team move drops it                                                                                        | The team owns its cadence                                                                                                                                         | —                                                     |
| 10  | The calendar is a month layout of a saved view over issue due dates; no calendar entity, no issue timeline ([views](../features/views.md))                                   | Dates keep one source each: issue, sprint, project                                                                                                                | Meetings become a feature, or a roadmap is needed     |
| 11  | GitHub: only pull request state, through one GitHub App per deployment                                                                                                       | The owner asked for merged or not; no central service is allowed                                                                                                  | Someone needs GitHub issues or fields kept in step    |
| 12  | A webhook only triggers a re-read of the pull request; a rule fires when its computed target changes                                                                         | GitHub neither orders nor reliably retries deliveries, and manual moves must stick                                                                                | —                                                     |
| 13  | Document bodies and comments never ride the live feed; the feed carries revision pointers                                                                                    | The tiered sync invariant: subscribing everyone to every body blows up Convex I/O                                                                                 | Convex stops metering reactive reads                  |
| 14  | Branch names are derived from a workspace template (`{type}/{key}-{slug}` default) and never stored; linking matches workspace prefixes via a pure parser in `@rumik/domain` | Web, desktop, CLI and MCP emit identical branch names; linking depends only on the immutable key and avoids false positives from generic patterns or PR templates | Someone needs custom per-issue branch names persisted |

## Layers

Layers 0 to 3b (including the Layer 1 spikes and the desktop SQLite replica) are shipped on `main` (PRs #7–#34), and so are layer 4 (#37), layer 9a (#36) and the sync-schema upgrade guard (#38). The other layers below reflect the splits and prerequisites found against the built codebase.

| #   | Status                       | What it builds                                                                                                                                                                                                                                                                 | Criteria            | Risk      | Depends on |
| --- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------- | --------- | ---------- |
| 0   | Shipped                      | Prerequisites: Better Auth inside Convex with verified email, the desktop SQLite driver, the shared core package                                                                                                                                                               | —                   | 🟡 Medium | —          |
| 1   | Shipped                      | Spike: Markdown round trip (`@rumik/markdown`), file edit classifier, ProseMirror JSON body snapshots                                                                                                                                                                          | AC1, AC11 (partial) | 🔴 High   | —          |
| 2   | Shipped                      | Contract: schema, scope helpers, the guard and its public allowlist; workspaces, members, teams, invitations, join requests                                                                                                                                                    | AC2, AC3, AC5, AC19 | 🟡 Medium | 0          |
| 3a  | Shipped                      | Issues core: statuses, labels, projects, issues, keys, private drafts                                                                                                                                                                                                          | AC6                 | 🟡 Medium | 2          |
| 3b  | Shipped                      | Scoped sync: per-scope feed, exit and enter, access version, hydration, desktop SQLite replica, bodies on open                                                                                                                                                                 | AC4, AC22           | 🔴 High   | 3a         |
| —   | Shipped                      | Sync-schema upgrade guard: a scope re-bootstraps when a build syncs more tables, PR #38                                                                                                                                                                                        | AC23                | 🟡 Medium | 3b         |
| 4   | Shipped                      | Moving an issue between teams (`moveIssue`, target `sortKey`, display names in activity), PR #37                                                                                                                                                                               | AC7, AC8            | 🟡 Medium | 3b         |
| 5   | Shipped                      | Saved views, `memberPrefs`, Today, This week, month calendar: [views](../features/views.md), PRs 5a.1–5b.2                                                                                                                                                                     | AC9, AC21           | 🟡 Medium | 4, 9a      |
| 6   | Built on branch, not shipped | Sprints, manual and scheduled rollover, built in [the sprints feature doc](../features/sprints.md); sprint bands on the month calendar stay open ([NIW2-1003](https://linear.app/niway/issue/NIW2-1003/rumik-sprint-bands-on-the-month-calendar))                              | AC14                | 🟢 Low    | 3a, 5      |
| 7a  | Shipped                      | Docs bank in Convex: docs, folders, grants, live OT, offline drafts, agent routes, publish, `specDocId`, UI; see [docs-bank](../features/docs-bank.md)                                                                                                                         | AC10, AC20          | 🔴 High   | 1, 3b, 4   |
| 7b  | Shipped                      | Desktop `.md` mirror (`mirror_manifest`, replica step 4); `rumik docs checkout` stays with 8b, see [docs-bank](../features/docs-bank.md)                                                                                                                                       | AC11                | 🔴 High   | 7a         |
| 8a  | Shipped                      | Agents server: see [agents](../features/agents.md)                                                                                                                                                                                                                             | AC12, AC13          | 🟡 Medium | 3a         |
| 8b  | Shipped                      | Typed client `@rumik/agent-sdk`, `issues.activity`, the `rumik` CLI (Git-style docs checkout, issue sessions, Linear import, skill) and `@rumik/mcp` over the 8a transport, plus doc-op changesets and their review in the merge screen: [CLI feature doc](../features/cli.md) | AC12, AC13, AC24    | 🟡 Medium | 8a, 9a     |
| 9a  | Shipped                      | Branch name generator (`formatBranchName`) + PR key parser (`extractIssueReferences`) in `@rumik/domain`, workspace template, UI copy action, PR #36                                                                                                                           | AC24, AC25          | 🟢 Low    | 3b         |
| 9b  | Shipped                      | Read-only GitHub App (env vars or an operator-gated manifest setup in Web Settings), verified OAuth `externalIdentities`, webhook inbox, `pullRequestLinks`, glob status rules, Settings and Issue Peek screens; see [github-integration](../features/github-integration.md)   | AC15–AC18, AC25     | 🟡 Medium | 4, 9a      |

Layer 4 tests the sprint and lease guards with fixtures, since the fields exist from layer 3a; `specDocId` clearing hooks in at layer 7a and `pullRequestLinks` rule deactivation at layer 9b.

### Wave plan (Layers 4–9b)

| Wave                   | Scope                                                                                                                    | Parallelism                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| 0 (active)             | First live release 0.2.0 (`NIW2-957`) · Web/desktop parity (`NIW2-958`) · This design update                             | Yes, already running                                                                                     |
| 1                      | Sync-schema upgrade guard · **9a** (branch names + PR key parser in `@rumik/domain` + UI) · **4** (`moveIssue`)          | Sync guard + `@rumik/domain` in parallel; UI changes touching `issue-peek.tsx` sequentially after parity |
| 2                      | **5a/5b** (views, `memberPrefs`, Today, the calendar) · **8a** (agents server, HTTP/RPC transport, leases, `startIssue`) | Yes (coordinate merge order on `schema.ts`/`policy.ts`)                                                  |
| 3                      | **6** (sprints + rollover) · **8b** (CLI `rumik` + MCP) · **9b** (GitHub App, OAuth identities, webhooks, rules)         | Up to 2 at once (e.g. 8b + 9b, then 6)                                                                   |
| 4                      | **7a** (docs bank in Convex + UI) → **7b** (desktop `.md` mirror + `rumik docs checkout`)                                | Solo, with independent review on both 7a and 7b                                                          |
| Deferred (post-Wave 4) | `issueRelations`, `attachments`/`pendingUploads`, `issueKeyAliases` (issue merge)                                        | Scheduled when prioritized                                                                               |

## Open questions

Each has a default that applies unless the owner changes it.

1. **The name.** Default: `sprint` in code and in the interface.
2. **What the mirror folder holds.** Default: your personal documents, workspace documents and the documents of your teams, with a switch per scope.
3. **Admins acting in a team they are not in.** Admins read every team. Default: to write in a team (create, edit or move issues) an admin adds themselves first, which is visible. Managing the team (members, settings, rules) needs no membership.
4. **Who approves a join request.** Default: the team's lead or a workspace admin.
5. **Managed cloud.** Default: the operator of a shared deployment registers one GitHub App for it, and each workspace installs that app, bound as in section 9.1.
6. **Who writes in the workspace scope.** Default: any active member can publish a document to `ws` and propose edits to `ws` documents through changesets; owners and admins manage `ws` projects, labels and top-level folders.
7. **How bodies are stored.** The planned editor is Tiptap with Yjs. Default: a body is a ProseMirror JSON snapshot with an integer revision, which is what changesets and the Markdown mirror need; live co-editing with Yjs comes later and saves to a revision. Layer 1 confirms or changes this.
8. **Time zone of a sprint.** Default: each team has an IANA time zone, inherited from the workspace, `UTC` when unset.

## Out of scope

- Guests and sharing one issue or document with a named person (a future `grants` table).
- Behavior for sub-teams. `teams.parentTeamId` is reserved and unused.
- GitHub issues, and syncing any field (title, description, comments, labels) with GitHub.
- Writing to GitHub from Rumik (closing, commenting, creating branches).
- Scanning Git commit messages or pushed branches without a pull request (linking uses PR branch, title and description only).
- GitHub "ready for merge" check-status triggers (would require extra GitHub App check permissions).
- GitLab and other providers. The link and rule tables are provider-neutral.
- `issueRelations`, `attachments`/`pendingUploads`, and `issueKeyAliases` (deferred post-Wave 4; modeled in §3.2 so their scope rules are fixed).
- Meetings, external calendar sync and ICS feeds; hour, week or day calendar grids.
- An issue-level timeline (removed 2026-12-12; reopen with a project roadmap need).
- Sprint analytics (burndown, velocity), milestones, initiatives, roadmaps.
- Notifications and the Inbox model.
- Workspace-level views and views shared by link.
- Live multi-cursor co-editing (see open question 7).
- Migrating the legacy documents this design does not depend on (section 12).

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
21. An older desktop client skips operations for newly shipped tables while advancing `sync_cursors`, permanently missing those rows after upgrading.
22. PR template comments (`<!-- Fixes RMK-123 -->`), code blocks, or generic tokens (`UTF-8`, `SHA-256`) link or close the wrong issue; or a user-supplied branch regex triggers ReDoS on the server.
23. A member spoofs another person's GitHub username in `externalIdentities` to bypass fork-trust checks.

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
- [ ] **AC17** A pull request in any connected repository fires the rules of the issue's current team, unless that team linked repositories and this is not one of them; one from a fork by an author with no linked member fires no rule before it is merged; an installation already bound to one workspace cannot be bound to another.
- [ ] **AC18** Pull request events ignore issues that are still private drafts and never write into changesets; once the issue is published, the next event for its key links it.
- [ ] **AC19** A member can request to join a team; the request is visible only to the requester, the team's lead and admins; approving it adds the member and raises their access version.
- [ ] **AC20** Publishing a personal document moves it to the chosen team or `ws` scope and folder, records its author, exposes only the published revision, and readers of that scope receive it through an enter event.
- [ ] **AC21** The month calendar layout shows issues on their `dueDate` with no calendar entity and no timeline layout; dragging keeps `startDate` no later than `dueDate`, and is disabled where the member cannot write.
- [ ] **AC22** Editing a document body or comment sends other readers only a revision pointer on the feed; the body is fetched when opened, or by the desktop's background pull for the mirror and search.
- [ ] **AC23** When a client upgrades to a version whose `ENTITY_TABLES` / synced scope table set grew, each affected scope re-bootstraps automatically rather than resuming past skipped operations.
- [ ] **AC24** `formatBranchName` in `@rumik/domain` formats `{type}/{key}-{slug}` (or the workspace's configured template, validated to contain `{key}` or `{KEY}`) as a valid `git check-ref-format` ref capped at 72 characters with deterministic label-to-type mapping; web, desktop, CLI and MCP return the same string; copying a branch with `autoStartOnBranchCopy` enabled moves an issue forward only (`backlog`/`unstarted` → `started`) when the caller can write, and is disabled on `DRAFT` issues.
- [ ] **AC25** `extractIssueReferences` in `@rumik/domain` matches only workspace prefixes (`[issuePrefix, ...previousPrefixes]`, no leading zeros) with ASCII alphanumeric boundaries (`(?<![A-Za-z0-9])...(?![A-Za-z0-9])`), ignores HTML comments and fenced code blocks, enforces `skip`/`ignore` globally, lets explicit `Refs`/`Part of` downgrade implicit branch/title closing links, deduplicates canonical keys before capping at 10 (branch → title → body), and passes a golden test suite.

---

# Detail

Everything below supports the block above and makes no decision the tables lack. Layers 0 to 3b,
the Layer 1 Markdown spikes, Layer 4, Layer 9a and Layer 9b are implemented on `main` (see section 11); the
other layers are planned.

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
| Operation | One entry of the operation log (section 4).                                                                   |
| Changeset | A private draft of operations, published or discarded as a whole (section 3.5).                               |
| Sprint    | A time box of one team. The same concept other tools call cycle or iteration.                                 |

## 2. Who reads and who writes

A member's readable scopes are `ws`, their own `user:<id>` and every team they were added to. An
owner's or admin's readable scopes are `ws`, their own `user:<id>` and every team. The guard
computes this set once per request from `members` and `teamMembers`. Every member sees the list of
teams (name, key and description) and each team's roster (who is in it and with which role), so
they can ask to join one; they do not see its content (issues, docs, statuses, labels).

| Action                                                                                               | Who                                                         |
| ---------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| Read a team's rows                                                                                   | Its members, and every owner and admin                      |
| Create and edit issues, comments, docs in a team                                                     | Its members                                                 |
| Move an issue from team A to team B                                                                  | A member of both teams                                      |
| Change a team's statuses, labels, sprints, rules                                                     | The team's lead or a workspace admin                        |
| Add or remove team members, approve a join request                                                   | The team's lead or a workspace admin                        |
| Force-release an agent lease                                                                         | The team's lead, a workspace admin or the delegating member |
| Ask to join a team                                                                                   | Any member                                                  |
| Publish a document to `ws`, propose edits to one                                                     | Any active member                                           |
| Manage `ws` projects, labels and top-level folders                                                   | Owner or admin                                              |
| Invite, suspend or remove workspace members                                                          | Owner or admin                                              |
| Change roles, delete the workspace, connect GitHub                                                   | Owner                                                       |
| Read a `user:<id>` row (personal docs, drafts, views)                                                | That member only. Owners and admins are not an exception    |
| Any governance action (the rows above that change who can do what, plus integrations and agent keys) | Never an agent                                              |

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

| Table                | Scope | Fields                                                                                                                                                                       |
| -------------------- | ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `workspaces`         | `ws`  | `name`, `slug`, `description?`, `issuePrefix` (`RMK`), `previousPrefixes` (old prefixes still resolved), `timezone`, `branchNameTemplate?` (default `"{type}/{key}-{slug}"`) |
| `issueCounters`      | —     | `workspaceId`, `next`. Its own row, so the counter does not contend with workspace edits. Never synced                                                                       |
| `scopeSequences`     | —     | `workspaceId`, `scopeKey`, `seq`. One feed sequence per scope. Never synced                                                                                                  |
| `members`            | `ws`  | `userId` (issuer + subject of the identity), `role`, `status` (active, suspended, removed), `accessVersion`, `displayName`                                                   |
| `teams`              | `ws`  | `name`, `key` (the chip, `DV`), `description?` (plain text, at most 500 characters), `timezone?`, `parentTeamId?` (reserved), `defaultStatusId`                              |
| `teamMembers`        | `ws`  | `teamId`, `memberId`, `role` (lead, member). In `ws`, so every member reads each team's roster; the team's content stays in its own scope                                    |
| `teamJoinRequests`   | —     | `teamId`, `memberId`, `message?`, `status` (pending, approved, declined), `decidedBy?`. Never synced; one pending request per member and team                                |
| `invitations`        | —     | `email` (lowercased), `role`, `teamIds`, `tokenHash`, `invitedBy`, `expiresAt`, `acceptedAt?`, `revokedAt?`. Never synced                                                    |
| `agents`             | user  | `delegatingMemberId`, `name`, `status`                                                                                                                                       |
| `agentKeys`          | —     | `agentId`, `keyHash`, `scopes`, `teamIds?` (narrows to these teams), `personalScope` (default off), `expiresAt`, `revokedAt?`. Never synced                                  |
| `externalIdentities` | `ws`  | `memberId`, `provider`, `externalUserId`, `login`. Links a member to their GitHub account via verified OAuth (never manual username entry)                                   |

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
    date dueDate "feeds the calendar and Today"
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
| (lease)                       | Not a field: a sibling `issueLeases` row per issue, see [agents](../features/agents.md)      |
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

| Table         | Scope                   | Fields                                                                                                                             |
| ------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `views`       | user, team (`ws` later) | `teamId?` (empty for cross-team), `name`, `filters` (`v: 1`), `display` (`layout`, `groupBy`, `orderBy`, `fields`)                 |
| `memberPrefs` | user                    | One row per member, id equal to the member id: `autoStartOnBranchCopy`, `timezone?`, `weekStartsOn?`, `pins`, `defaultViewsByTeam` |

`layout` is `list`, `board` or `calendar`; the issue timeline was removed on 2026-12-12. Pins and
per-team default views are fields of `memberPrefs`, not tables of their own. A view stores filters,
never row ids, and is evaluated against the client's store. The built-in views (`All issues`,
`Active`, `Needs attention`, `Agent leases`, `My active work`, Today and This week) are presets in
code; their exact filters live in `@rumik/domain/views` (the presets), and who may edit or move a
view is recorded in [views](../features/views.md). Changing a view's visibility from `Private` to
`Dev team` is a scope change and uses the exit and enter events; a view shared to a team must filter
only that team. A missing default view falls back to the preset.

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
owner's access at that moment, as the private drafts invariant in `docs/architecture.md` requires. An operation whose target left
the owner's scopes fails with `ACCESS_LOST` and shows nothing of the target.

### 3.6 Sync and integration tables

| Table                 | Synced | Fields                                                                                                                                                                                                           |
| --------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `operations`          | yes    | `operationId` (unique, the client's idempotency key), `scopeKey`, `seq`, `kind`, `fromScopeKey?` (on exit), `rootKind`, `rootId`, `entityKind`, `entityId`, `patch`, `actor`, `onBehalfOf?`, `source`, `ruleId?` |
| `integrations`        | `ws`   | `provider`, `status`, `installationId` (bound to one workspace), `accountLogin`, `connectedBy`, `redeliveryCursor`                                                                                               |
| `repoLinks`           | team   | `integrationId`, `repoExternalId`, `repoFullName`, `teamId`                                                                                                                                                      |
| `automationRules`     | team   | `teamId`, `trigger`, `conditions` (repo, target branch glob), `action`, `enabled`, `position`                                                                                                                    |
| `ruleEvaluationState` | no     | `workspaceId`, `issueId`, `ruleId`, `lastTargetStatusId?`, `updatedAt`. Persists each rule's last computed target so edge-triggering (section 9.4 invariant 4) holds across runs                                 |
| `externalEvents`      | no     | `deliveryId` (unique), `provider`, `installationId`, `workspaceId?` (filled when routed), `eventType`, `payload`, `status`, `attempts`, `error?`. Deployment-wide                                                |

## 4. Scoped sync

The earlier plan, never built, had one feed for the whole workspace (`workspaceSeq > lastSeq`).
This design replaces it.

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
9. **Schema upgrades (new synced tables).** `applyOp` skips unknown `entityKind` values so older
   clients keep running during a server deploy, but skipping advances `sync_cursors`. Each client
   stores the synced table set (or `syncSchemaVersion`) per scope alongside its cursors; when an
   upgraded build adds a table to a scope (starting with Layer 5), that scope re-bootstraps once
   automatically before resuming delta sync.
10. **What cannot be done.** A copy that was exported, or a device that never reconnects, cannot be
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
5. Set `teamId`, `scopeKey` and a fresh `sortKey` at the end of the target team (so fractional keys
   from two teams never collide). The key, the logical id, comments, links and history stay.
6. Write the `exit` and `enter` operations, with the mapped and dropped values by display name
   alongside their ids in the patch so the activity reads cleanly without the source team's rows.

Sub-issues do not follow their parent. Open changesets that target the issue keep their `baseRev`
and meet the move as a conflict at publish, or `ACCESS_LOST` when the owner cannot read team B.
Layer 4 implements `moveIssue` over the fields shipped in 3a; layer 7a hooks `specDocId` clearing
into it, and layer 9b keeps `pullRequestLinks` visible while stopping rules for unlinked repos.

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

Layer 1 (`packages/markdown`, PRs #13 and #14) confirmed that the editor schema round-trips through
Markdown and settled open question 7 on ProseMirror JSON snapshots. Layer 7 splits into two
deliveries:

- **7a (Docs bank in Convex + UI):** generalize `bodies`, `comments`, `changesets`/`changesetOps`
  and `policy.ts` child rules from `issue`-only to `issue | doc`; add `docs`, `docRevisions`,
  `docLinks` and `issues.specDocId` (wiring `specDocId` clearing into `moveIssue`); ship personal
  drafts, publishing and web/desktop doc views.
- **7b (Desktop `.md` mirror + CLI checkout):** add SQLite migration v2 (`mirror_manifest` and doc
  FTS). Keep the Rust/TS boundary explicit: Rust handles filesystem watching, path/symlink checks
  and content hashing, while TypeScript (`@rumik/markdown`) handles ProseMirror ↔ Markdown parsing,
  serialization and edit classification. Add `rumik docs checkout` once CLI (8b) is available (designed in the [CLI feature doc](../features/cli.md)).

## 7. Agents

Layer 8 splits into **8a (server + UI)** and **8b (CLI + MCP)**:

- An agent belongs to the member who created it. Its keys carry scopes such as `read`,
  `drafts:write`, `publish`, `lease`, and may narrow to a list of teams. A key reads the delegator's
  personal scope only when `personalScope` is on.
- **Transport (8a):** Convex queries and mutations do not read arbitrary HTTP headers, so delegated
  agent keys (`Authorization: Bearer rmk_...`) enter through authenticated HTTP/RPC routes in
  `packages/convex-api/convex/http.ts` that hash the key, look up `agentKeys`, resolve the
  delegating member's current scopes through the guard, and invoke internal guarded handlers.
- On every call the guard resolves the key to the agent, the agent to its member, and computes the
  member's current readable and writable scopes. The agent gets that set, cut down by the key.
  There is no stored agent membership to go stale.
- The guard refuses every governance function to an agent, whatever its delegator's role: members,
  roles, invitations, teams, join requests, integrations, repository links, rules and agent keys. A
  test enumerates governance functions and fails if any accepts an agent actor.
- Agent writes go to changesets owned by the delegating member unless the key has `publish`.
- A lease is a sibling row of the issue (`issueLeases`, one per issue, in its team scope), so
  claims and heartbeats never bump the issue's `rev` ([agents](../features/agents.md)).
  The human assignee stays; the lease shows who is working now. An expired lease counts as none,
  and the team's lead or an admin can release one.
- **Start issue (8a):** a single `startIssue` mutation assigns/claims the issue, moves it forward to
  the team's first `started` status when currently `backlog`/`unstarted`, and returns the canonical
  branch name computed with `@rumik/domain`.
- **CLI and MCP (8b):** a thin `rumik` CLI and MCP server over one typed client, `@rumik/agent-sdk`
  (built), which calls the 8a transport. Documents use a Git-style checkout of `.md` files; issues,
  leases and comments are commands with a working-session snapshot; `rumik import linear` goes
  through the same API. The full design, decisions and open questions are in the
  [CLI feature doc](../features/cli.md); both packages are built (see [cli](../features/cli.md) and [mcp](../features/mcp.md)).
- An agent that must outlive any one person is a service account. That is not modeled here.

## 8. Sprints and the calendar

- A team creates sprints with a start and an end date, in the team's time zone. Sprints of one team
  never overlap, so "the next sprint" is the earliest unclosed one after the current. Its state
  (upcoming, active, closed) follows from the dates and `closedAt`.
- A scheduled server job closes a sprint after its end (`endsOn` at `24:00` computed dynamically
  from the team's current IANA time zone, never from a cached UTC timestamp so DST or timezone
  changes stay accurate). A team lead or admin can also trigger `closeSprint` manually using the
  exact same idempotent batch logic. Issues whose status is not completed or canceled move to the
  next sprint, or out of any sprint when there is none. The job works in batches, marks the sprint
  as closing first, and running it twice changes nothing. It writes as the actor `system` (or the
  calling member for manual close), and the activity shows the rollover.
- An issue is in at most one sprint. Past sprints are found in the issue's activity.
- The `calendar` layout is a month grid that places issues on their `dueDate`; Layer 6 adds sprint
  bands behind the days. Dragging an issue to a day edits its `dueDate`; a day before its `startDate`
  moves the start by the same amount, in the same patch. There is no hour, week or day grid, no
  external calendar sync, and no issue timeline (removed on 2026-12-12; reopen when a project roadmap
  is needed). Today, This week and the calendar are specified in the
  [views](../features/views.md).
- Drag is disabled where the member cannot write, including a team an admin only reads, and while
  desktop draft mode is on.

## 9. GitHub integration

Only the state of pull requests reaches Rumik. GitHub issues are not linked, no field is copied,
and Rumik never writes to GitHub. Section 9 ships in two layers: **9a** (pure branch naming and
issue-reference parsing in `@rumik/domain`, plus the copy-branch action in the UI) and **9b** (the
GitHub App, webhook inbox, links and status rules).

```mermaid
---
title: How does an issue turn into a branch and move from its pull request?
---
flowchart LR
  I["Issue RMK-12"] -->|"Copy branch (9a)"| B["feat/rmk-12-sign-in-on-desktop"]
  B -->|"PR opened / updated"| GH["GitHub webhook (9b)"]
  GH --> IN["Inbox: verify signature, store by delivery id"]
  IN --> READ["Re-read the pull request from GitHub"]
  READ --> LINK["extractIssueReferences → update links"]
  LINK --> RULES["Compute each rule's target from all links"]
  RULES --> OP["If the target changed: live operation by the integration actor"]
```

### 9.0 Branch name generation (Layer 9a)

Branch names are computed on demand by one pure function `formatBranchName` in `@rumik/domain`, so
web, desktop, CLI and MCP always produce the exact same string. Nothing is persisted on the issue:
linking depends only on the immutable workspace-wide key.

- **Workspace template:** stored on `workspaces.branchNameTemplate` (synced in `ws`), defaulting to
  `{type}/{key}-{slug}` (e.g. `feat/rmk-12-sign-in-on-desktop`). Allowed placeholders: `{type}`,
  `{key}` (lowercase `rmk-12`), `{KEY}` (uppercase `RMK-12`), `{slug}`, `{team}` (lowercase team
  key). `updateWorkspace` rejects any template that does not include `{key}` or `{KEY}`.
- **Deterministic `{type}`:** resolved from the issue's label names (case-insensitive priority):
  `bug`/`fix`/`hotfix` → `fix`, `docs`/`documentation` → `docs`, `chore`/`maintenance` → `chore`,
  `refactor` → `refactor`, `test`/`tests` → `test`, `perf`/`performance` → `perf`, default → `feat`.
  Accepts an explicit `typeOverride` argument for CLI/agents (`--type chore`).
- **Git ref sanitization (`git check-ref-format`):** NFKD diacritic stripping (`Diseño` → `diseno`),
  lowercase ASCII `[a-z0-9-]`, collapsing repeated `-`/`/`, stripping leading/trailing `-`, `.`, `/`,
  forbidding `..`, `@{`, `.lock` and control chars. Total length is capped at **72 characters** by
  truncating `{slug}` at a hyphen boundary so `{type}/{key}` is never truncated. When the title
  yields an empty slug (e.g. symbols only), the separator before `{slug}` is dropped (`feat/rmk-12`).
- **Draft issues:** copying a branch name is disabled while `number` is empty (`DRAFT`).
- **Copy action and `autoStartOnBranchCopy`:** web and desktop expose "Copy branch name"
  (`Cmd/Ctrl+Shift+.`). When the member's `memberPrefs.autoStartOnBranchCopy` is on (default off)
  and they have write access to the issue's team, copying moves the issue forward only
  (`backlog`/`unstarted` → team's first `started` status; never moves `review`/`completed`/`canceled`
  backwards). An admin with read-only access to the team copies the branch without error.

### 9.1 Setup (Layer 9b)

Each deployment has its own GitHub App. Self-hosted and customer-owned deployments either set its
credentials as deployment environment values or register it via GitHub's app manifest flow from
**Workspace Settings in the web UI** (or `rumik setup github` once CLI ships). Convex functions
cannot write environment variables, so the manifest flow stores the private key, webhook secret and
client secret AES-256-GCM encrypted in a `serverOnly` table, behind an operator switch, an owner and
an optional email allowlist; environment values always win. This amends the original "never in a
table" wording (shipped in Layer 9b, see [github-integration](../features/github-integration.md)). The webhook points at that deployment's own HTTP endpoint.

A workspace owner installs the app on a GitHub organization. The install callback carries a signed,
short-lived state tied to that workspace, and Rumik verifies with the owner's own GitHub
authorization that they can reach that installation. One installation binds to one workspace. Every
repository of the installation then counts for every team; a team lead can limit a team to some of
them (`repoLinks`). The app asks for read access to pull
requests and metadata only.

Members link their GitHub account (`externalIdentities`) exclusively through verified GitHub OAuth
so no member can spoof another GitHub user to bypass fork-trust checks.

**Local development.** GitHub must reach the webhook URL, so it cannot target `localhost`. A
developer's default `npx convex dev` runs on a personal cloud dev deployment whose
`<deployment>.convex.site` is already public: each developer registers their own development
GitHub App (an app has one webhook URL) pointed at it, and the production app points only at
production. Only a local or self-hosted backend needs a forwarder (`gh webhook forward` for a
repository webhook, or smee.io, whose channels are unauthenticated, so test repositories
only); neither is acceptable for a self-hosted production install,
which must expose the backend on a public hostname. Reasoning:
[external-webhooks](https://github.com/csdev19/general-knowledge/blob/main/convex/external-webhooks.md).

### 9.2 Pull request links and key recognition

`pullRequestLinks` is a child of an issue: `issueId`, `provider`, `externalId`, `repoExternalId`,
`repoFullName`, `number`, `url`, `title`, `state` (draft, open, merged, closed), `reviewState`
(none, requested, changes_requested, approved), `targetBranch`, `isClosing`, `isFork`,
`authorExternalId`, `trusted`, `externalUpdatedAt`, `unlinkedAt?`. One pull request may link to
issues in several teams, one row each.

- **Key recognition (`extractIssueReferences` in `@rumik/domain`):** industry-standard Linear/GitHub
  matching over **branch name, PR title and PR description** (commits are never scanned, avoiding
  extra API calls and phantom links from rebases or cherry-picks):
  1. **Prefix-anchored:** match only `[workspace.issuePrefix, ...workspace.previousPrefixes]`
     (longest first) followed by `-[1-9]\d*` (no leading zeros, safe integer). Generic tokens like
     `UTF-8`, `SHA-256`, `ISO-8601` or external tracker keys never match or consume the cap.
  2. **ASCII alphanumeric boundaries:** `(?<![A-Za-z0-9])(PREFIX)-([1-9]\d*)(?![A-Za-z0-9])`
     (case-insensitive), matching `feat/rmk-12-slug`, `user_rmk-12_fix`, `[RMK-12]` and `[[RMK-12]]`
     while rejecting `rmk-123`, `xrmk-12` and `rmk-12a`.
  3. **Body sanitization:** strip HTML comments (`<!-- ... -->`, common in PR templates) and fenced
     code blocks (` ``` ` / `~~~`) before scanning; keep inline code (``Fixes `RMK-12` ``);
     ignore keys inside third-party URLs while recognizing Rumik's own issue URLs.
  4. **Directive precedence:**
     - `skip` / `ignore` / `no-link` (`skip RMK-12`, `ignore: RMK-12`) wins globally across branch,
       title and body (never links).
     - Explicit closing keywords (`close(s|d)`, `fix(es|ed)`, `resolve(s|d)`, including comma/`and`
       lists) set `isClosing = true`.
     - Explicit non-closing keywords (`ref(s)`, `part of`, `relates to`, `related to`, `towards`,
       `see`) set `isClosing = false` and downgrade an implicit branch/title match (so stacked PRs
       like `feat/rmk-12-part-1` with `Part of RMK-12` do not close the issue).
     - Without a keyword: branch or title match is `isClosing = true`; bare mention in body is
       `isClosing = false`.
  5. **Canonical dedupe and cap:** resolve `previousPrefixes` to the canonical issue and merge
     directives before capping at **10 issues per pull request**, ordered **branch → title → body**.
  6. **Unlinking:** removing a key or adding `skip`/`ignore` in a later PR edit marks the link
     `unlinkedAt` and re-evaluates rules on the affected issue.
- **Repository:** a link fires rules from any connected repository, unless the issue's current team
  links repositories: then only those count. After a move to a team limited to other repositories,
  the link stays visible and fires nothing.
- **Trust:** a link is trusted when the pull request does not come from a fork, or its author is an
  active OAuth-linked member of the issue's team. An untrusted link is shown on the issue, its title
  is marked as external, and it fires no rule until it is merged; a merge by someone with write
  access to the repository makes it trusted.

### 9.3 Rules

A rule is a row: a trigger, optional conditions (repository, target branch **glob** pattern such as
`main`, `staging`, `release/*` — never arbitrary regex, preventing ReDoS) and one action, either
"set this status" or "no action". Rules start as these defaults and teams change them over time. A
rule only looks at links that match its conditions, so a `staging` rule and a `main` rule work side
by side, as Linear's branch rules do. When multiple matching rules fire in one evaluation, they are
applied in ascending `position` order, respecting forward-only category movement.

| Trigger, computed over the rule's links                   | Default action                          |
| --------------------------------------------------------- | --------------------------------------- |
| Every trusted link is a draft                             | No action                               |
| At least one trusted link is open                         | Set the team's first `started` status   |
| At least one trusted open link has `reviewState` ≠ `none` | Set the team's first `review` status    |
| At least one closing link merged and none open or draft   | Set the team's first `completed` status |
| Every link closed without merge                           | No action                               |

Tracking `reviewState` (`none | requested | changes_requested | approved`) rather than raw
`requested_reviewers.length > 0` prevents the review rule from flickering off as soon as a reviewer
submits feedback. Closed unmerged links are ignored by the merged trigger, so an abandoned pull
request never blocks completion.

### 9.4 Invariants

1. The endpoint verifies `X-Hub-Signature-256` over the raw body in constant time, stores the event
   under `X-GitHub-Delivery`, and answers within GitHub's ten seconds. Work happens afterwards.
2. A delivery id already processed or processing is skipped; a failed one runs again.
3. The payload is only a trigger: processing re-reads the pull request (and reviews) from GitHub
   and stores that state. Any order of deliveries ends with GitHub's current state. Subscribed
   events: `pull_request` (skipping `synchronize`), `pull_request_review`, `installation`
   (`deleted`/`suspend`) and `installation_repositories` (`removed`). Terminal 404/403 responses on
   re-read mark the event handled (or the installation degraded) instead of retrying forever.
4. A rule computes its target from the current state of its links and compares against
   `ruleEvaluationState`. The integration writes only when that target differs from the last stored
   target, so a status set by hand stays until the pull requests change what the rule would do.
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

As of `9378d44` (2026-12-11), Layers 0 to 3b and the Layer 1 spikes are shipped on `main` (PRs #7–#34):

- **Convex schema & guard (`packages/convex-api`):** scoped schema, `guard.ts`, `policy.ts` and
  `guardCoverage.test.ts`; workspaces, members, teams, invitations, join requests, statuses, labels,
  projects, issues with workspace-wide keys, private changesets, bodies/comments off the feed,
  `externalIdentities` and the per-scope sync feed (`convex/sync.ts`).
- **Auth:** Better Auth runs inside Convex (`convex/auth.ts`) with verified email required; Postgres,
  `infra-auth` and `infra-db` were removed in PR #10.
- **Sync & desktop (`packages/application/src/sync`, `packages/infra-sync`, `packages/sync-react`,
  `apps/desktop-tauri`):** per-profile SQLite replica (`rusqlite` behind typed Tauri commands with
  generic `rows` table + `issue_search` FTS5), desktop sign-in and sync, and v5 web/desktop issue
  screens. Web/desktop parity gaps (desktop issue create, drafts, description editing, persistent web
  outbox, removing leftover Todo starter files) and first production deploy (`0.2.0`) are tracked in
  `NIW2-957` and `NIW2-958`.
- **Markdown spike (`packages/markdown`):** ProseMirror ↔ Markdown round-trip and mirrored file edit
  classifier shipped in PRs #13 and #14.
- **Shipped since:** Layer 4 (team moves, PR #37), Layer 8a (agents server, PRs #59–#65), Layer 9a
  (branch names and the PR key parser, PR #36) and the sync-schema upgrade guard (PR #38).
- **Shipped since (continued):** Layer 9b (the GitHub App, links, rules and screens, see
  [github-integration](../features/github-integration.md)).
- **Shipped since (continued):** the 8b base, `issues.activity` and `@rumik/agent-sdk` (see the [CLI feature doc](../features/cli.md)).
- **Shipped since (continued):** the `rumik` CLI and the `@rumik/mcp` server of 8b, and publishing a changeset that holds a document edit.
- **Not built on `main` yet:** Layer 6 (sprints), built on its stack branches. Layer 5 (saved views, Today, This week and the month calendar) is shipped, see [views](../features/views.md). The docs bank and the mirror (7a, 7b) are described in [docs-bank](../features/docs-bank.md).

## 12. Recorded decisions this design touches

The six ADRs this design used to cite (logical IDs, tiered sync, private drafts, agent interfaces,
auth, frontend and editor) are deleted in this pull request, one commit each from `ca1425d` to
`9a42feb`, because nothing they describe exists in code. What survives of them is in section 13.
The other legacy documents (metering, license, the template ADRs and the older specs) wait for a
separate migration the owner approves.

This design contradicts none of the invariants in `docs/architecture.md`. It narrows three, and the
layer that ships each one rewrites that bullet in place:

| Invariant                   | What this design adds                                                                       | Rewritten by layer |
| --------------------------- | ------------------------------------------------------------------------------------------- | ------------------ |
| Stable logical IDs          | Members, teams, views and sprints get logical IDs; operations carry `operationId`           | 2                  |
| Tiered subscriptions        | The live feed is filtered per scope, with exit and enter events; bodies stay off it         | 3b                 |
| Privacy boundary for drafts | The private scope is `user:<memberId>`; `reviewerIds` stays deferred, so it is not reopened | 3a                 |

Several of those invariants name an enforcement (`Enforced by:`) that does not exist in code yet.
Correcting that is outside this design.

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

**8. App-owned membership; agents as delegated actors without governance.** Memberships live in
Convex tables, and each agent key binds to a delegating user. Better Auth's
organization plugin has teams and invitations
([Better Auth](https://www.better-auth.com/docs/plugins/organization)), but in the Convex component
its tables live apart from the app's ([maintainer, 2025](https://github.com/get-convex/better-auth/issues/30),
not re-checked). _Rejected:_ the plugin as authority, because access could not be checked in the
data's transaction or synced to SQLite without a second copy; agents as team members, because they
would keep a team after their human lost it; agents inheriting their delegator's admin powers,
because a prompt-injected agent could add its delegator to any team. _Reopen when:_ automation must
outlive any one person (service accounts).

**9–10. Team sprints; the calendar as a layout.** Linear configures cycles per team and rolls
unfinished issues over ([Linear](https://linear.app/docs/use-cycles)); Plane's calendar is a layout
over due dates ([Plane](https://docs.plane.so/core-concepts/issues/layouts)). The owner wants to see
dates, nothing more; on 2026-12-12 the issue timeline was removed and the calendar narrowed to a
month layout ([views](../features/views.md)). _Rejected:_ a calendar event entity, which would give dates a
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
bodies unsubscribed until opened. The first version of this spec (`7f555a9`) had body and comment operations
ride the scoped feed, which would push every edit of every document to every connected client.
_Rejected:_ full bodies on the feed; no bodies on the desktop at all, which would break offline
search and the mirror. _Reopen when:_ Convex stops metering reactive reads.

**14. Derived branch names (`{type}/{key}-{slug}`) and prefix-anchored PR key parsing.** Branch
names are computed by one pure function in `@rumik/domain` from `workspaces.branchNameTemplate`
(validated to contain `{key}` or `{KEY}`) rather than persisted on `issues`, because linking uses
the immutable issue key and web, desktop, CLI and MCP must emit identical refs. PR linking uses a
shared pure parser anchored to `[issuePrefix, ...previousPrefixes]`, ASCII alphanumeric boundaries,
HTML-comment and fenced-code stripping, glob branch matching, and explicit `skip` > closing > `Refs`
precedence. _Rejected:_ `{user}/{key}-{slug}` default (poor fit for agent-created branches); bare
`rmk-12` (unreadable in `git branch`); generic `[A-Z]{2,5}-\d+` or `\b` regexes (false positives on
`UTF-8`/PR templates and false negatives on underscores); scanning commits; user-supplied regexes
for branch rules (ReDoS risk). _Reopen when:_ a team needs per-issue custom branch names stored on
the server, or commit-level linking becomes a requirement.

## 14. Feature docs this design will produce

Each is written by the layer that ships it, describes only what is on `main`, and stays under 120
lines. The scope rule spans more than three features, so it goes to `docs/architecture.md` instead.

| Doc                                    | Written by layer | Holds                                                                 |
| -------------------------------------- | ---------------- | --------------------------------------------------------------------- |
| `docs/architecture.md` (invariant)     | 2, 3b            | One scope per row; the guard; the access version; bodies off the feed |
| `docs/features/workspace-and-teams.md` | 2                | Members, roles, teams, join requests, invitations                     |
| `docs/features/scoped-sync.md`         | 3b               | Feed per scope, exit and enter, hydration, SQLite replica             |
| `docs/features/issues.md`              | 3a, 4            | Issues, keys, statuses, moving between teams                          |
| `docs/features/views.md`               | 5a, 5b           | Saved views, pins, Today, This week, the month calendar               |
| `docs/features/sprints.md`             | 6                | Sprints and rollover                                                  |
| `docs/features/docs-bank.md`           | 1, 7a, 7b        | Personal drafts, publishing, the file mirror                          |
| `docs/features/agents.md`              | 8a, 8b           | Delegated keys, HTTP/RPC transport, governance block, leases, CLI/MCP |
| `docs/features/github-integration.md`  | 9a, 9b           | Branch naming, key parser, app setup, pull request links, rules       |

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
  repository facts; applied in `7f555a9`). Nine of its ten points changed the design: no automatic publish from files,
  agents as delegated actors, audience on the event, children inheriting scope, the access version,
  the manifest as the base revision, no derived counts on shared rows, status and label mapping on
  move, one guard for every function. The tenth, offline key allocation, was already answered by
  the `DRAFT` state.
- **Second review** (Gemini 4 Neon, high effort, the whole spec after the owner's changes;
  applied in `b8ce218`): 8
  blockers, 11 should-fix, 4 nits. All 8 blockers were accepted: exit naming its scope (B1),
  re-reading pull requests instead of trusting order (B2), link aggregation and edge-triggered rules
  (B3), no governance for agents (B4), publishing without draft history and with a target folder
  (B5), join requests off the user scope (B6), installation binding and inbox retries (B7), bodies
  off the feed (B8). The should-fix points were accepted with small changes: a sequence per scope,
  labels on the issue, ephemeral admin reads, sprint time zones and no overlap, date invariants,
  mirror renames and deletes, missing columns, rewritten criteria, and a layer 0 with layer 3 split
  in two. Its per-layer build plan is input for the execution plan written at build time, not part
  of this spec.
