# 11 — Issues core: statuses, labels, projects, issues, keys

Priority `P0` · Depends on `10` · Branch `feat/issues-core` · Spec layer 3a

## Problem

Layer 3a's live half: issues with workspace-wide keys (`RMK-<n>`), team statuses, labels and
projects, all in the team's scope (spec §3.2). AC6 requires that two concurrent creations get
different numbers and that retrying an operation id creates one issue.

Verified on `92f921b` plus issues 07–08:

- Spec `docs/specs/2026-12-09-scoped-data-model-design.md:270-306` (tables and `issues` fields),
  `:308-310` (draft issues never enter `issues`; offline shows `DRAFT`), `:312-314` (activity is
  a query over operations by `rootId`, not synced).
- Issue 07: `rootFields`, `ctx.sys.allocateIssueNumber`, `appendOperation`, the policy modes
  (`scoped` and `rule`, with `canRead(a, scopeKey)` and `canWrite(a, scopeKey)`; a `rule` insert or
  modify throws `appError("FORBIDDEN", …)` itself instead of returning `false`, because
  `convex-helpers@0.1.139` throws a bare `Error` on `false`, `dist/server/rowLevelSecurity.js:197-229`);
  `issueCounters` row created by `createWorkspace` (issue 08).
- Issue 08: `model/teams.ts` creates teams (`createTeam`, and the first team in `createWorkspace`).
- `fractional-indexing@3.2.0` exports `generateKeyBetween(a, b)`.

## Scope

In scope: tables `statuses`, `labels`, `projects`, `issues`; default statuses for every new team;
the functions below; `docs/features/issues.md`.

Out of scope: private drafts (issue 12); screens (issue 13); moving between teams, relations,
aliases, attachments, comments, bodies (later layers or issue 16); sprints and leases (the
`sprintId` and `lease` fields exist in the schema, are optional and no function sets them yet);
deleting a status.

## Design

| Action | Path                                                                                               | Change                                                                                                                                                                                                                                                                                                                                                            |
| ------ | -------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Modify | `convex/schema.ts`                                                                                 | Four tables (below)                                                                                                                                                                                                                                                                                                                                               |
| Modify | `convex/lib/policy.ts`                                                                             | Rows below                                                                                                                                                                                                                                                                                                                                                        |
| Modify | `convex/model/teams.ts`                                                                            | `createTeamRows` mints the seven status ids with `newLogicalId()` first, inserts the team with `defaultStatusId` (Backlog's id) already set (one team write), then the seven `statuses` rows, each with a `create` operation (`status` root, scope `team:<id>`)                                                                                                   |
| Modify | `convex/model/teams.ts`, `convex/teams.ts`                                                         | `listTeams` (issue 08) also returns `defaultStatusId` per team; issue 13's peek reads it. Covered by `new teams get default statuses`                                                                                                                                                                                                                             |
| Create | `convex/model/{statuses,labels,projects,issues}.ts`, `convex/{statuses,labels,projects,issues}.ts` | Logic and wrappers                                                                                                                                                                                                                                                                                                                                                |
| Create | `convex/lib/issueKey.ts`                                                                           | `formatIssueKey(prefix, n)` (returns `` `${prefix}-${n}` ``), `parseIssueKey(key): { prefix, number } \| null` (`/^([A-Z]{2,5})-([1-9]\d*)$/`: no leading zeros, so `RMK-01` is `null`)                                                                                                                                                                           |
| Modify | `packages/convex-api/package.json`                                                                 | Add `fractional-indexing` `3.2.0`; run `bun install` and commit `bun.lock`                                                                                                                                                                                                                                                                                        |
| Modify | `tests/helpers.ts`                                                                                 | Reuse `seedWorkspace` (issue 08); add nothing unless a test needs a helper                                                                                                                                                                                                                                                                                        |
| Create | `tests/issueKeys.test.ts`, `tests/issues.test.ts`, `tests/statuses.test.ts`                        | Tests below                                                                                                                                                                                                                                                                                                                                                       |
| Modify | `tests/workspaces.test.ts`, `tests/teams.test.ts`                                                  | Issue 08's counts change: `createWorkspace` now writes 10 operations (3 + 7 `status` creates; 08's AC4) and `createTeam` writes 10 (`team`, `teamMember`, creator `member` `update`, 7 `status` creates; the table row of 08's AC5 test). Update both expectations in this PR                                                                                     |
| Create | `docs/features/issues.md`                                                                          | Overview outline (`# Issues`, summary, `## How it works`, `## Decisions`) with two Decisions bullets: key allocation (one counter row serializes numbers; _Rejected:_ per-team counters; _Reopen when:_ per-team keys are wanted) and status defaults (seven defaults, new issues start in Backlog; _Rejected:_ no defaults; _Reopen when:_ teams need templates) |
| Modify | `docs/architecture.md:46-50`                                                                       | In the "Stable logical IDs" bullet that issue 07b already rewrote, replace `the functions land in issues 08–12.` with `the functions: workspaces, members and teams (issues 08–09), projects and issues (issue 11); private drafts land in issue 12.`                                                                                                             |

Schema (all roots):

| Table      | Fields                                                                                                                                                                                                                                                                                                          | Indexes                                                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `statuses` | scope `team:<teamId>`, `teamId`, `name`, `category: backlog\|unstarted\|started\|review\|completed\|canceled`, `position: number`                                                                                                                                                                               | `by_logical_id`, `by_ws_team [workspaceId, teamId, position]`                                           |
| `labels`   | scope `ws` or `team:<id>`, `name`, `color` (`/^#[0-9A-Fa-f]{6}$/`)                                                                                                                                                                                                                                              | `by_logical_id`, `by_ws_scope [workspaceId, scopeKey]`                                                  |
| `projects` | scope `ws` or `team:<id>`, `name`, `state: planned\|started\|paused\|completed\|canceled`, `leadMemberId?`, `startDate?`, `targetDate?`                                                                                                                                                                         | `by_logical_id`, `by_ws_scope [workspaceId, scopeKey]`                                                  |
| `issues`   | scope `team:<teamId>`, `number`, `teamId`, `title`, `statusId`, `priority: 0..4`, `labelIds: string[]`, `assigneeMemberId?`, `lease?: { agentId, tokenHash, expiresAt, runUrl? }`, `projectId?`, `sprintId?`, `parentIssueId?`, `estimate?`, `startDate?`, `dueDate?`, `sortKey`, `completedAt?`, `canceledAt?` | `by_logical_id`, `by_ws_number [workspaceId, number]`, `by_ws_team_sort [workspaceId, teamId, sortKey]` |

Field types (every field above not listed here is a `v.string()` logical id or a `v.union` of the
literals shown): `statuses.position: v.number()`; `labels.color: v.string()`; `projects.startDate?`,
`targetDate?`, `issues.startDate?`, `dueDate?`: `v.string()` holding an ISO date `YYYY-MM-DD`;
`issues.number: v.number()`, `priority: v.number()` (0..4, checked), `estimate?: v.number()`,
`sortKey: v.string()`, `completedAt?`, `canceledAt?: v.number()` (epoch ms), `labelIds:
v.array(v.string())`, `leadMemberId?`, `assigneeMemberId?`, `projectId?`, `sprintId?`,
`parentIssueId?: v.string()`, `lease?: v.object({ agentId: v.string(), tokenHash: v.string(),
expiresAt: v.number(), runUrl: v.optional(v.string()) })`.

Policy rows (`lib/policy.ts`, issue 07's modes). `statuses`, `labels` and `projects` use `rule`
mode with `read: (a, row) => canRead(a, row.scopeKey)` (and the same-workspace check); their
insert and modify rules never return `false`, they throw `appError("FORBIDDEN", …)`:

- `statuses`: allowed when `a.isAdmin || a.leadTeamIds.has(row.teamId)`.
- `labels`: `ws` scope needs `a.isAdmin`; a team scope needs `a.isAdmin || a.leadTeamIds.has(teamId)`.
- `projects`: `ws` scope needs `a.isAdmin`; a team scope needs `canWrite(a, row.scopeKey)`.
- `issues`: `scoped` mode (read `canRead`, insert and modify `canWrite`, so team membership).

Default statuses (overview decision), positions 0–6: Backlog (backlog), Todo (unstarted), Spec
Review (unstarted), In Progress (started), In Review (review), Done (completed), Canceled
(canceled). New issues default to the team's `defaultStatusId`.

Contract (guarded; every mutation takes a client-minted `operationId: string` (UUIDv7; `VALIDATION`
unless `isLogicalId` holds, as does `issueId`; the derived ids `${operationId}:${seq}` of issue 12
reach the shared `applyIssue*` bodies, not these wrappers) and is idempotent by it. Who may call:
`createStatus`, `updateStatus` an admin or the team's lead; `createLabel`, `updateLabel` an admin
in `ws` scope, an admin or lead in a team scope; `createProject`, `updateProject` an admin in `ws`
scope, any member who can write the team in a team scope; the issue mutations any member who can
write the team; the queries any reader of the scope. These are the policy rows above, not new
rules):

| Function                         | Args                                                                                                                                                                                                                                                                      | Returns                                                                                                                                                                                                                                        |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `listStatuses`                   | `{ teamId }`                                                                                                                                                                                                                                                              | statuses by `position`                                                                                                                                                                                                                         |
| `createStatus`                   | `{ operationId, teamId, name, category }`                                                                                                                                                                                                                                 | `{ statusId }` (position = highest position in the team + 1, `0` for an empty team)                                                                                                                                                            |
| `updateStatus`                   | `{ operationId, statusId, name?, position? }`                                                                                                                                                                                                                             | `null` (`position` overwrites; no other status shifts, ties are allowed and list order breaks them by `_creationTime`)                                                                                                                         |
| `listLabels`                     | `{}`                                                                                                                                                                                                                                                                      | every readable label (`ws` and readable teams), read through the guarded reader on `by_ws_scope` with only the `workspaceId` prefix (the RLS reader drops unreadable rows); team-scoped rules parse `scopeKey` with issue 01's `parseScopeKey` |
| `createLabel`, `updateLabel`     | `{ operationId, scopeKey, name, color }` / `{ operationId, labelId, name?, color? }`                                                                                                                                                                                      | `{ labelId }` / `null`                                                                                                                                                                                                                         |
| `listProjects`                   | `{}`                                                                                                                                                                                                                                                                      | every readable project (same reader and `parseScopeKey` rule as `listLabels`)                                                                                                                                                                  |
| `createProject`, `updateProject` | `{ operationId, scopeKey, name, state?, leadMemberId?, startDate?, targetDate? }` / `{ operationId, projectId, name?, state?, leadMemberId?: string \| null, startDate?: string \| null, targetDate?: string \| null }` (`null` clears a field; `scopeKey` never changes) | `{ projectId }` / `null`; `state` defaults to `planned`                                                                                                                                                                                        |
| `createIssue`                    | `{ operationId, issueId, teamId, title, statusId?, priority?, labelIds?, assigneeMemberId?, projectId?, parentIssueId?, estimate?, startDate?, dueDate?, sortKey? }`                                                                                                      | `{ issueId, number, key }`                                                                                                                                                                                                                     |
| `updateIssue`                    | `{ operationId, issueId, patch: { title?, statusId?, priority?, labelIds?, assigneeMemberId?: string \| null, projectId?: string \| null, parentIssueId?: string \| null, estimate?: number \| null, startDate?: string \| null, dueDate?: string \| null, sortKey? } }`  | `{ rev }`                                                                                                                                                                                                                                      |
| `archiveIssue`                   | `{ operationId, issueId }`                                                                                                                                                                                                                                                | `null`                                                                                                                                                                                                                                         |
| `listTeamIssues`                 | `{ teamId, includeArchived?: boolean }`                                                                                                                                                                                                                                   | `IssueView[]` by `sortKey`                                                                                                                                                                                                                     |
| `getIssueByKey`                  | `{ key }`                                                                                                                                                                                                                                                                 | `IssueView \| null`                                                                                                                                                                                                                            |
| `listIssueActivity`              | `{ issueId }`                                                                                                                                                                                                                                                             | `{ seq, kind, actor, patch, createdAt }[]` newest first (at most 200)                                                                                                                                                                          |

`IssueView` = the row's logical fields plus `key`, `rev` and, for an archived issue, `archivedAt`, never `_id` or `lease.tokenHash`. `listTeamIssues` skips archived issues unless `includeArchived` is `true` (default `false`); `getIssueByKey` returns an archived issue too (with `archivedAt`), so a link to it still opens.

Operations (issue 08's rule: one per changed root, `rootRev` = the root's `rev` after the write, so
every `appendOperation` call here passes it): `createStatus`, `createLabel`, `createProject`,
`createIssue` write a `create` whose `patch` is the full logical row (an issue's includes `number`);
`updateStatus`, `updateLabel`, `updateProject`, `updateIssue` write an `update` with the changed
fields; `archiveIssue` writes an `archive` with `{ archivedAt }`. The server mints the ids of
statuses, labels and projects with `newLogicalId()`; `createIssue` takes `issueId` from the client.

Rules:

- Idempotency: the replay lookup is `ctx.sys.db.query("operations").withIndex("by_operation_id", q
=> q.eq("operationId", operationId)).unique()` (`operations` is `serverOnly`). A found row of
  another workspace, whose `rootId` differs from the call's target, or whose `kind` differs from
  the one this function writes (same `operationId`, another kind), is `CONFLICT`; otherwise the
  call returns the stored result without writing: a create returns the op's `entityId`
  (`createStatus` `{ statusId: op.entityId }`, likewise `labelId`, `projectId`; `createIssue`: `{ issueId, number: patch.number, key }` with `key = formatIssueKey(<the
workspace's current issuePrefix>, patch.number)`, so after a prefix rename a replay returns the
  new-prefix key, which still resolves because `getIssueByKey` accepts old ones), an update returns
  `null` (or `{ rev }` below). A `createIssue` with an `issueId` that already exists under another
  operation is `CONFLICT`. Replaying an `updateIssue` returns `{ rev: op.rootRev }`: the root's
  `rev` after the first write, read from the stored operation row (the `rootRev` column issue 07
  adds to `operations` and to `appendOperation`), never the issue's current `rev`. Every
  `appendOperation` call in this issue passes `rootRev`. The `operationId` wins: a replay with
  different arguments than the first call (another patch, another title) returns the first
  result and writes nothing.
- Error codes for rows: a row (issue, status, label, project, team) that is missing or that the
  caller cannot read (including the issues, statuses, labels and projects of a team the caller just lost; the `teams` row itself stays readable to every member, so a team-level write by a non-lead non-admin is `FORBIDDEN`) is `NOT_FOUND` from every mutation and from
  `listIssueActivity`, so ids do not reveal existence; a row the caller can read but not write is
  `FORBIDDEN` (the modify rule throws it). `getIssueByKey` returns `null` for an unreadable issue.
  An invalid label, project or scope in an input (not in `ws` or the issue's team, an unknown
  `scopeKey`) is `VALIDATION`.
- `updateIssue` and `archiveIssue` read the issue through the wrapped reader. An archived issue (`archivedAt` set) cannot be updated:
  `CONFLICT`. `archiveIssue` on an issue that is already archived, under a new `operationId`, is a
  no-op: it writes nothing, raises no `rev` and returns `null`. `updateIssue` with an empty `patch` is `VALIDATION`; a patch whose values all equal
  the stored ones (`labelIds` compared as a set) is a no-op: no write, no operation, `{ rev: <current rev> }`. The `operationId` wins only once an operation exists: a no-op stores none, so a later call with the same `operationId` is processed as new (it may write if the issue changed meanwhile).
- `createIssue` needs `team:<teamId>` in `writableScopes` (else `FORBIDDEN`; a `teamId` with no team row in the workspace is `NOT_FOUND`, overview precedence). `listStatuses` and `listTeamIssues` first check `canRead(access, scopeKey.team(teamId))` explicitly, as issue 08's `listTeamMembers` does: a missing team is `NOT_FOUND`, an existing unreadable one is `FORBIDDEN` (the RLS reader would return `[]` silently); `number` comes from
  `ctx.sys.allocateIssueNumber()`; `key = formatIssueKey(workspace.issuePrefix, number)`. A
  `statusId` of category `completed` (or `canceled`) sets `completedAt` (`canceledAt`) at creation.
- Validation (`VALIDATION`): `title` 1–500 after trim; `priority` integer 0–4 (default 0; integers checked with `Number.isInteger`);
  `labelIds` ≤ 25, distinct, each a label in `ws` or the issue's team; `statusId` of the same team;
  `estimate` an integer ≥ 0; `updateStatus.position` a finite number (`NaN` and `±Infinity` pass
  `v.number()`, so check `Number.isFinite`); issue `title` is stored trimmed; status, label and project `name` 1–80 after trim;
  `assigneeMemberId` an active member who can read the team; `projectId` in `ws` or the issue's
  team; `parentIssueId` readable by the caller; dates real calendar dates: `/^\d{4}-\d{2}-\d{2}$/` and
  `new Date(s + "T00:00:00Z").toISOString().slice(0, 10) === s`; `startDate ≤ dueDate` after applying the patch.
- `convex/model/issues.ts` defines `applyIssueCreate(ctx, access, input, meta)`, `applyIssueUpdate(ctx, access, input, meta)` and `applyIssueArchive(ctx, access, input, meta)` with
  `meta: { operationId: string; source: OperationSource; actor: Actor }` (`Actor` and `OperationSource` from `@rumik/domain/scope`, as issue 07 names them). `createIssue`, `updateIssue` and `archiveIssue` do the replay lookup, then call them with `meta` built from the call (`operationId` argument, `source: "app"`, `actor: access.actor`); issue 12 imports them for publish. `applyIssueCreate` returns `{ issueId, number, key, rev }`; `applyIssueUpdate` and `applyIssueArchive` return `{ rev }`.
- Priority values follow design README §7 (`docs/design/v5/README.md:298`): 0 No priority, 1 Urgent, 2 High, 3 Medium, 4 Low.
- Status `name` is unique per team and label `name` unique per scope, both case-insensitive; a duplicate in `createStatus`, `updateStatus`, `createLabel` or `updateLabel` is `VALIDATION`.
- `sortKey` defaults to `generateKeyBetween(<greatest sortKey in the team>, null)`, read with
  `by_ws_team_sort` ordered descending, first row (archived issues count); for a team with no issue it is
  `generateKeyBetween(null, null)`.
- `updateIssue` raises `rev` by 1; a `statusId` whose category is `completed` sets only `completedAt`
  and clears `canceledAt`, `canceled` sets only `canceledAt` and clears `completedAt`, any other category clears both.
- An issue's operation is in its team scope; its `patch` holds only the changed fields (ids, no display names: `listIssueActivity` and the screens resolve status and assignee names from the current rows, issues 13 and 17).
- `sortKey` sent by a client is a string of 1–64 characters that `generateKeyBetween(sortKey, null)` accepts (catch its throw), else `VALIDATION`; lists order by `sortKey`; ties are sorted in memory by `id` after the index read. The `generateKeyBetween(sortKey, null)` check runs inside try/catch; a throw is `VALIDATION`.
- `listIssueActivity` reads the issue through the wrapped reader (missing or unreadable →
  `NOT_FOUND`), then `ctx.sys.db` `operations` through `by_ws_root [workspaceId, rootId]`, keeps
  kinds `create`, `update`, `archive`, sorts by `seq` descending in memory and returns the first 200.
  Each entry's `actor` is `{ kind, id, name }`: `name` is the `displayName` of the `members` row for
  a `member` actor (read through the guarded `ctx.db`, `by_logical_id`; a removed member or a missing row shows `"Former member"`), `"System"`
  for `system`, and the actor `id` for any other kind.
  An issue lives in one scope in this plan, so `seq` is a total order; layer 4 (moves) revisits it.
- `getIssueByKey` parses the key with `parseIssueKey` (`null` on failure), accepts a prefix equal to the current `issuePrefix` or one in `previousPrefixes`, then reads `by_ws_number [workspaceId, number]`; it returns `null` for an issue
  the caller cannot read (never `FORBIDDEN`, which would reveal it exists).

| Edge case                                                                     | Expected behavior                                                                                                                                         |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Two `createIssue` calls at the same time                                      | Different numbers: Convex mutations are serializable and every call writes the one counter row (spec `:236`, `:648`); the two-tab check is issue 13's AC4 |
| `archiveIssue` twice, new `operationId` the second time                       | No-op: one `archive` operation, `rev` raised once                                                                                                         |
| Replay with a different `patch` and the same `operationId`                    | The first result; nothing written                                                                                                                         |
| `updateStatus` with `position: NaN`                                           | `VALIDATION`                                                                                                                                              |
| `updateIssue` for an issue in a team the caller just lost                     | `NOT_FOUND`, nothing written                                                                                                                              |
| `updateIssue` by a reader who cannot write the team                           | `FORBIDDEN`, nothing written                                                                                                                              |
| `updateIssue` with `patch: {}`                                                | `VALIDATION`                                                                                                                                              |
| No-op `updateIssue`, then the same `operationId` again                        | Both store nothing; the second call is processed as new                                                                                                   |
| Status `done` when `Done` exists in the team, or a label name twin in a scope | `VALIDATION`                                                                                                                                              |
| `labelIds` patched to the same ids in another order                           | No-op                                                                                                                                                     |
| `updateIssue` on an archived issue                                            | `CONFLICT`                                                                                                                                                |
| `estimate: 1.5` or `-1`                                                       | `VALIDATION`                                                                                                                                              |
| `parseIssueKey("RMK-01")`                                                     | `null`                                                                                                                                                    |
| First issue of a team with none                                               | `sortKey` is `generateKeyBetween(null, null)`                                                                                                             |
| `createProject` without `state`                                               | `state: "planned"`                                                                                                                                        |
| Same `operationId` sent twice                                                 | One issue; both calls return the same key                                                                                                                 |
| Same `operationId` reused by another kind of mutation                         | `CONFLICT`                                                                                                                                                |
| `sortKey` such as `""` or one `generateKeyBetween` rejects                    | `VALIDATION`                                                                                                                                              |
| `createIssue` with a `completed` status                                       | `completedAt` set at creation                                                                                                                             |
| Activity entry of a removed member                                            | `actor.name` is `"Former member"`                                                                                                                         |
| Admin not in team B creates an issue in B                                     | `FORBIDDEN` (overview decision)                                                                                                                           |
| `startDate` patched after an existing `dueDate`                               | `VALIDATION`                                                                                                                                              |
| Status moved from Done to Todo                                                | `completedAt` cleared                                                                                                                                     |
| `getIssueByKey("rmk-1")`                                                      | `null` (keys are uppercase)                                                                                                                               |
| 26 labels                                                                     | `VALIDATION`                                                                                                                                              |

## Acceptance criteria

- [ ] **AC1** (judgment) Spec AC6, server part: ten `createIssue` calls awaited one after another
      (`convex-test` serializes calls, so the test does not use `Promise.all`) get ten different
      consecutive numbers, and the same `operationId` twice creates one issue and
      returns one key — test `issueKeys are unique and idempotent` in `tests/issueKeys.test.ts`.
      `convex-test` runs mutations one at a time and does not model write conflicts, so the test proves
      uniqueness of the allocated numbers, not isolation; the isolation property rests on Convex's
      serializable mutations over the single counter row (issue 07; spec `:236`), and its live check
      (two browser tabs, ten creations) is part of issue 13's AC4 manual run.
- [ ] **AC2** (judgment) Every validation rule and edge case above — test `createIssue and
updateIssue validate their input` in `tests/issues.test.ts`.
- [ ] **AC3a** (mechanical) A new team has the seven default statuses in order and `defaultStatusId` =
      Backlog; `createWorkspace` and `createTeam` write 10 operations each (updating issue 08's AC4 and
      AC5 tests) — test `new teams get default statuses` in `tests/statuses.test.ts`.
- [ ] **AC3b** (judgment) `completedAt`/`canceledAt` follow the status category, on create and on
      update — test `status category sets completion timestamps` in `tests/issues.test.ts`.
- [ ] **AC4** (judgment) A member outside team B gets no issue, status, team label or team project of
      B from any list, and `null` from `getIssueByKey` — extend `tests/teamVisibility.test.ts` with
      `teamVisibility hides team B issues`.
- [ ] **AC5** (mechanical) `guardCoverage` passes; no allowlist change.
- [ ] **AC6** (judgment) Each mutation writes the operation kind and `rootRev` of "Operations" above,
      and replaying every mutation's `operationId` writes nothing — test `issue mutations write one
operation and replay cleanly` in `tests/issues.test.ts`.

## Verification

```sh
cd packages/convex-api && CONVEX_AGENT_MODE=anonymous bunx convex dev --once && cd -
bun run --cwd packages/convex-api test -- issueKeys issues statuses teamVisibility
bun run format
bun run verify
```

## Stop and escalate if

- `guardedQuery` gives `ctx.sys.db` no reader over `operations` (needed by `listIssueActivity`).
- A rule here contradicts spec §2 or §3.2.
