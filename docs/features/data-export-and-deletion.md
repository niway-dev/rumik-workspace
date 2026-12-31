---
title: Data export and deletion
description: Operator-run export of a workspace and its permanent deletion after a 14-day waiting period
lastVerified: 2026-12-31
paths:
  - packages/convex-api/convex/workspaceExport.ts
  - packages/convex-api/convex/workspaceDeletion.ts
  - packages/convex-api/convex/lib/workspaceManifest.ts
  - packages/convex-api/convex/lib/workspacePurge.ts
  - packages/convex-api/convex/lib/workspaceShared.ts
  - packages/convex-api/convex/lib/workspaceState.ts
  - packages/convex-api/convex/lib/attachmentGc.ts
  - packages/convex-api/convex/schema.ts
  - packages/convex-api/convex/crons.ts
---

# Data export and deletion

## What it does

The operator exports a workspace or deletes it for good when its owner asks. Both are internal
Convex functions: the product has no button for them.

A deletion has two stages:

1. **Waiting (14 days).** The workspace is closed at once. Members, agents, invitation links,
   operator quota routes, GitHub webhooks and the OAuth callback, sprint crons, the importer and
   file downloads all answer `NOT_FOUND` or skip it, as for an unknown workspace. Nothing is
   removed yet, and the request can be cancelled.
2. **Purge.** A daily cron (05:25 UTC) starts it once the waiting period has ended. It cannot be
   cancelled once started.

## How it works

- `workspaces.deletion` holds `requestedAt`, `purgeAfter`, `purgingAt` and `purgeJobId`. `lib/workspaceState.ts`
  has the one rule (`isWorkspaceActive`); `lib/guard.ts` applies it to every member and agent
  call, and the paths that do not pass through the guard check it themselves.
- While a deletion waits, jobs that only finish or expire what already exists keep running: the
  retention crons, the trash purge, lease expiry and draft materialization. Once the purge has
  started, the trash purge, lease expiry, draft materialization and the reconciliation of a doc's
  files leave the workspace alone.
- GitHub events that arrive while a deletion waits are dropped. Cancelling schedules a fresh read
  of each installation's state and repositories. Pull request links catch up with their next
  event.
- `lib/workspaceManifest.ts` gives every table in the schema one rule: how to find a workspace's
  rows and what an export does with them. The type check fails when a table has no rule. An export
  and a report read through indexes that start with the workspace, so their cost depends on the
  size of that workspace, not of the deployment.
- `purgeBatch` handles one table, or part of it, within the transaction limits and schedules the
  next one. Child rows go before their parent, and a later step removes any child row left
  without one. A doc also loses its scheduled job (first), its live-editing history (every
  `otEpoch`, resumed by doc id) and its presence room.
- `attachments` are drained before `workspaceStorage`: deleting an attachment updates that
  counter, and would create it again if it were already gone.
- A file in Convex storage is deleted with its last row. An R2 object is deleted by a scheduled
  action, and the daily file sweep retries one that fails.
- The `workspaces` row goes last, after a check that no table still holds rows; if one does, the
  purge starts over from the first table.
- Only one chain of batches runs for a workspace: `purgeJobId` names its next job, and neither
  `purgeWorkspace` nor the daily run starts another while that job is pending. A chain that
  stopped is restarted by the next daily run, or at once with `purgeWorkspace`.

## What is deleted

Every row of the workspace in every other table of the schema, including docs, issues, comments,
their bodies and history, private notes and drafts, attachments and their files, members, teams,
invitations, agents and keys, GitHub links, sync operations, quotas, stored exports and the rate
limit counters of the workspace, its members and its keys. A cached GitHub installation token is
deleted unless another workspace uses the same installation.

## What is kept, and why

| Kept                                        | Why                                                                                                                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auditEvents`                               | The record that access changed and that the workspace was deleted. Ids, roles, scope keys and counts only, removed after 400 days ([security log](security-log.md)) |
| `externalEvents`, `webhookRedeliveries`     | Webhook delivery records of the whole deployment: delivery, installation, repository and pull request numbers. Finished events are removed after 30 days            |
| `webhookDeliveryCursors`, `githubAppConfig` | Settings of the deployment, not of a workspace                                                                                                                      |
| `signupAllowlist`                           | Which email addresses may create an account                                                                                                                         |
| Accounts and sessions                       | An account belongs to a person, who may be in other workspaces                                                                                                      |
| The GitHub App installation on GitHub       | It belongs to the customer's GitHub account; they uninstall it there                                                                                                |

### Copies outside the database

- **Backups.** A backup taken before the purge still holds the workspace until it expires or is
  deleted on the deployment's dashboard. Convex keeps daily and manual backups for 7 days and
  weekly backups for 14 days
  ([Convex backup and restore](https://docs.convex.dev/database/backup-restore)). Restoring such a
  backup brings the workspace back, so run the deletion again after a restore.
- **Members' own computers.** The desktop replica and Markdown mirror, CLI checkouts and browser
  storage are not removed by the purge.

## What an export holds

NDJSON files, one or more per table, kept in the deployment's file storage for seven days.

- **Included:** workspace and team content: docs and their revisions, issues, bodies, comments,
  members (with email and display name), teams, agents, invitations, settings, GitHub links, the
  workspace's security log and the list of attached files with their storage id or R2 key. The
  files themselves are not copied; download them by that id from the deployment's Files page or
  by key from the R2 bucket.
  Agents are included although each one syncs only to the member it acts for: shared content
  names them as authors.
- **Left out:** everything private to one person (`user:` scopes, notes, preferences,
  notifications), unpublished drafts and changesets, sync bookkeeping, account ids, key and token
  hashes, GitHub tokens and OAuth states, and the operator's note on the workspace quota.
- The result lists the row count per table and the tables left out.

## How to run it

Run from `packages/convex-api`, with `--prod` for production. Without `confirmSlug` every command
that changes something is a dry run. Pass `operatorEmail` to an export, request or cancel to have
the security log record who ran it (stored as a hash).

```sh
npx convex run workspaceExport:exportWorkspace '{"slug":"acme"}'
npx convex run workspaceExport:exportWorkspace '{"slug":"acme","confirmSlug":"acme","operatorEmail":"operator@example.com"}'
npx convex run workspaceExport:listExports '{"slug":"acme"}'
npx convex run workspaceExport:deleteExport '{"slug":"acme","confirmSlug":"acme","exportId":"<exportId>"}'

npx convex run workspaceDeletion:requestWorkspaceDeletion '{"slug":"acme","confirmSlug":"acme"}'
npx convex run workspaceDeletion:cancelWorkspaceDeletion '{"slug":"acme","confirmSlug":"acme"}'
npx convex run workspaceDeletion:purgeWorkspace '{"slug":"acme","confirmSlug":"acme"}'
npx convex run workspaceDeletion:workspaceDeletionReport '{"workspaceId":"<workspaceId>"}'
```

- An export that fails part of the way returns no `exportId` and leaves the files it wrote.
  `listExports` shows every stored export, so delete the partial one and run it again.
- Keep the `workspaceId` from any of these results: the slug stops resolving after the purge, and
  the report takes the id. Download the export before the purge, which deletes stored exports.
- `purgeWorkspace` refuses a workspace whose waiting period has not ended.
- The report counts the rows left per table; a finished purge reports a `total` of 0. Counters
  keyed by a member or an agent key are deleted together with that row and are not counted again
  afterwards.

## Decisions

- **Operator-run internal functions, no product button:** requests are rare, and a person checks
  who is asking before anything is destroyed. _Rejected:_ a self-service button in workspace
  settings (needs re-authentication, notices to other members and an undo screen). _Reopen when:_
  export or deletion requests are frequent.
- **A 14-day waiting period in which the workspace is already closed:** a mistaken or unauthorised
  request can be undone, while nothing new is written meanwhile. _Rejected:_ immediate purge (no
  way back) and a read-only waiting period (every read path would need a second rule). _Reopen
  when:_ a customer or a regulation requires a shorter or longer period.
- **Waiting and purging answer `NOT_FOUND`:** the same answer as an unknown workspace, so clients
  need no new state. _Rejected:_ a dedicated "deletion pending" error. _Reopen when:_ members need
  to see in the product that a deletion is pending.
- **One typed manifest with a rule per table:** a new table cannot be added without saying what
  deletion and export do with it. _Rejected:_ a hand-written list inside each function (silently
  misses new tables). _Reopen when:_ a table needs more than one rule.
- **A workspace index on the child tables:** an export reads them without walking the whole
  deployment, and the report still finds a child row after its parent is gone, so a `total` of 0
  means no row is left. _Rejected:_ walking children through their parents (no new index, but
  the report cannot see a child whose parent was deleted, and an export needs a nested cursor).
  _Reopen when:_ the write or storage cost of these indexes matters.
- **Cancelling re-reads GitHub installations:** the workspace stays closed to webhooks while it
  waits, so its state is fetched once it opens again. _Rejected:_ applying webhooks during the
  waiting period (a write to a closed workspace). _Reopen when:_ pull request links must be
  current right after a cancellation.
- **One table per batch, resumed from the first step:** every deleted row is gone, so starting
  again needs no stored cursor and is safe to repeat. _Rejected:_ a persisted progress record
  (more state that can disagree with the data). _Reopen when:_ a purge is too slow because of
  repeated passes over empty tables.
- **Retention jobs keep running while a deletion waits:** data due to expire still expires, and a
  cancelled request returns to a normal workspace. _Rejected:_ freezing every job. _Reopen when:_
  a request must preserve the workspace exactly as it was.
- **The slug and the owner's workspace count stay taken until the purge:** cancelling must restore
  the same workspace. _Rejected:_ releasing them at the request. _Reopen when:_ owners need the
  slug back before the purge ends.
- **The export holds shared content only, in files that expire after seven days:** the request
  comes from the workspace, not from each member, and a stored copy should not outlive its use.
  _Rejected:_ exporting private scopes and drafts, or keeping the files until someone deletes
  them. _Reopen when:_ a person asks for their own private content.
