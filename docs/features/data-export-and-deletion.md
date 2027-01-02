---
title: Data export and deletion
description: Operator-run export and permanent deletion of a workspace or of one person's account
lastVerified: 2027-01-02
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
  - packages/convex-api/convex/accountExport.ts
  - packages/convex-api/convex/accountDeletion.ts
  - packages/convex-api/convex/lib/personManifest.ts
  - packages/convex-api/convex/lib/personRedaction.ts
  - packages/convex-api/convex/lib/accountState.ts
  - packages/convex-api/convex/lib/guard.ts
  - packages/convex-api/convex/auth.ts
  - packages/convex-api/convex/importedPeople.ts
  - packages/convex-api/convex/importedPeopleRetention.ts
  - packages/convex-api/convex/lib/importedPeople.ts
  - packages/convex-api/convex/trashRetention.ts
---

# Data export and deletion

## What it does

The operator exports a workspace or deletes it for good when its owner asks, and exports or
deletes one person's account when that person asks. All of these are internal Convex functions:
the product has no button for them. Accounts are covered in [Account export and
deletion](#account-export-and-deletion).

A workspace deletion has two stages:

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
| `accountDeletions`                          | The record that an account was deleted, by opaque id                                                                                                                |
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
  Agents are included although they are private to the member they act for: shared content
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

## Account export and deletion

A person who owns a workspace cannot be deleted. The command refuses and lists the workspaces, so
each one gets a new owner or is deleted first. No workspace is deleted on a person's behalf.

A deletion has no waiting period and cannot be cancelled:

1. **At once, in one small transaction.** An `accountDeletions` row is written under the Better Auth
   user id, and the sign-in methods, the second step and the first 200 sessions are deleted.
2. **Revoking, in batches.** The remaining sessions go 200 at a time. Then each workspace gets its
   own transaction: the membership is anonymised and the keys of the person's agents are revoked.
3. **Erasing, in batches.** The rest is removed or scrubbed, first for the account and then
   workspace by workspace. This repeats until a full pass finds nothing, then the user row goes.

From the first transaction on, the row refuses the person everywhere, whatever step the chain has
reached: no session can be created, a token issued earlier answers `UNAUTHENTICATED`, their agent
keys are refused, `getCurrentUser` answers nobody and no one can make them an owner. Signing up
again with the same email, after the deletion completes, makes a new person with no access to
anything from before.

A daily job starts again any deletion whose chain stopped, and never a second chain beside a live
one.

### Which rows are the person's

- A `members` row with their token identifier, or one with their email that belongs to no other
  existing account. An empty email is refused.
- A sign-in verification entry whose identifier or value, or a text field inside a JSON value, is
  exactly their user id, their email or one of their session tokens. A longer address that contains
  theirs is somebody else's.
- The deployment must have `CONVEX_SITE_URL`, which token identifiers are built from; without it
  both commands fail.

### What happens to each kind of data

`lib/personManifest.ts` gives every table one rule for a person, with the same type check as the
workspace manifest. The order of its entries is the order of the deletion.

| Data                                                                                                                                                                                                             | Rule                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Better Auth `user`, `session`, `account`, `twoFactor`, `verification` (including remembered devices, second-step, reset and verify entries)                                                                      | Deleted through the component's adapter. `jwks` belongs to the deployment and stays                                                                              |
| Private docs and issues, with their bodies, comments, history, links and attached files                                                                                                                          | Deleted                                                                                                                                                          |
| Notes, preferences, private views, labels, projects and folders, draft versions, changesets, private notifications, private operations and sequences, open publish undos with the history and comments they keep | Deleted                                                                                                                                                          |
| Uploads of the person or their agents that were never attached                                                                                                                                                   | Deleted, with their files                                                                                                                                        |
| Team memberships, join requests, GitHub identities and OAuth states, presence, rate limit counters                                                                                                               | Deleted. A linked GitHub login is also blanked in its earlier operations                                                                                         |
| Leases held on the person's behalf                                                                                                                                                                               | Released                                                                                                                                                         |
| `members`                                                                                                                                                                                                        | Kept as `removed`, named "Deleted user", without a username, with no email and a `userId` that no sign-in can match, so authorship in shared work still resolves |
| The member's name, username and email in earlier sync operations and in other people's notifications                                                                                                             | Replaced in place                                                                                                                                                |
| Their agents and agent keys                                                                                                                                                                                      | Agents archived and named "Deleted agent"; keys revoked and labels dropped                                                                                       |
| Invitations to their email                                                                                                                                                                                       | Email blanked, accepted ones too; open ones revoked                                                                                                              |
| Open invitations they sent                                                                                                                                                                                       | Revoked and email blanked                                                                                                                                        |
| Their `signupAllowlist` entry                                                                                                                                                                                    | Deleted                                                                                                                                                          |
| Stored exports: their own, and every workspace or account export of a workspace they belonged to or were invited to                                                                                              | Deleted, with their files                                                                                                                                        |
| Shared docs, issues, comments, their history and attached files; teams, statuses, sprints, GitHub links                                                                                                          | Kept: workspace content                                                                                                                                          |
| `auditEvents`, `accountDeletions`                                                                                                                                                                                | Kept: opaque ids only                                                                                                                                            |

### What still mentions the person

- **Text that people wrote.** A name, username or email typed into a doc, issue, comment or title stays, and
  so do its copies in history and notification previews. It is content of the workspace.
- **GitHub logins that describe the repository,** such as a pull request's author and the account
  that installed the App.
- **A workspace whose purge has started** is left to the purge, which removes all of it. The report
  counts none of its private docs and issues.
- **Copies outside the database:** backups, deployment logs, the arguments of scheduled jobs that
  Convex still holds, desktop replicas and CLI checkouts.
- **Very large accounts:** the deletion remembers the newest 8,000 session tokens, so a
  verification entry that holds only an older one stays until it expires. A presence room is read
  up to 500 users.

Some screens call a removed member "Former member" instead of showing the stored "Deleted user".

### How to run it

```sh
npx convex run accountExport:exportAccount '{"email":"person@example.com"}'
npx convex run accountExport:exportAccount '{"email":"person@example.com","confirmEmail":"person@example.com","operatorEmail":"operator@example.com"}'
npx convex run accountExport:listAccountExports '{"userId":"<userId>"}'
npx convex run accountExport:deleteAccountExport '{"userId":"<userId>","exportId":"<exportId>"}'

npx convex run accountDeletion:deleteAccount '{"email":"person@example.com"}'
npx convex run accountDeletion:deleteAccount '{"email":"person@example.com","confirmEmail":"person@example.com","operatorEmail":"operator@example.com"}'
npx convex run accountDeletion:accountDeletionReport '{"userId":"<userId>","email":"person@example.com"}'
```

- Without `confirmEmail` both commands are a dry run that returns row counts.
- Keep the `userId` from the result: the email stops resolving once the deletion completes. The
  report takes the id, and the email to find rows that hold only the address. `status` is `none`,
  `running` or `completed`, and a completed deletion reports a `total` of 0.
- Running `deleteAccount` again while it is running restarts a chain that stopped and never starts
  a second one. The daily job does the same without an operator.
- While a deletion runs, an export of any workspace of that person fails with `CONFLICT`. Run the
  export again when the report says `completed`. An account export that stops this way names its
  `exportId`, so what it had written can be deleted at once; `listAccountExports` lists the ids of
  up to 100 stored exports.
- The sign-in entries have no index by person, so the deletion reads all of them.

### What an account export holds

NDJSON files that expire after seven days, written with the same line format as a workspace export:

- the profile;
- for each workspace, the person's member row, team memberships, join requests, GitHub identities,
  and agents and keys without hashes;
- their private scope in full;
- the comments and doc revisions they or their agents wrote, and the list of files they uploaded;
- the current body of a shared doc or issue only where they or their agents wrote it last;
- for a shared doc or issue they created, a reference only (`id`, `number`, `createdBy`,
  `createdAt`): its title and fields do not record who wrote them.

Delete the files as soon as they have been delivered.

## People named in an import

`importedPeople` holds the name and email of people who may have no account ([linear-importer](linear-importer.md#consent)).

- **Retention:** a daily job (05:45 UTC) deletes each person 12 months after they were first stored and unlinks their issues. An expired row is already ignored before the job reaches it.
- **Issue purge:** an issue's `importedIssues` row goes when the issue is purged, and a person no issue links to goes with it.
- **Workspace:** both tables are purged with the workspace. The workspace export holds `importedIssues` and leaves `importedPeople` out, so no export of a workspace carries these emails.
- **A person with no account:** an operator exports or erases by email, across every workspace. Without `confirmEmail` the erase is a dry run. The export holds no member or agent ids. The security log records the act and a count, never the email.
- **A person with an account:** the account export and deletion include their rows by email, also from workspaces they never joined.

```sh
npx convex run importedPeople:exportByEmail '{"email":"person@example.com","operatorEmail":"operator@example.com"}'
npx convex run importedPeople:eraseByEmail '{"email":"person@example.com","operatorEmail":"operator@example.com"}'
npx convex run importedPeople:eraseByEmail '{"email":"person@example.com","confirmEmail":"person@example.com","operatorEmail":"operator@example.com"}'
```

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
  them (a person's own private content goes in the account export). _Reopen when:_ a workspace
  needs its members' private content.
- **An account deletion anonymises the member row and keeps shared work:** other people's issues
  and comments stay whole and still name an author. _Rejected:_ deleting the member row and what
  the person wrote (holes in other people's history). _Reopen when:_ a person or a regulation
  requires removal of the text they wrote in shared work.
- **Earlier operations and notifications are rewritten in place:** the data has to be gone, not
  superseded, and the member update moves replicas on. _Rejected:_ only appending a correction.
  _Reopen when:_ operations must be immutable.
- **Owning a workspace blocks the deletion:** a workspace holds other people's work, so someone
  decides what happens to it. _Rejected:_ deleting or reassigning it automatically. _Reopen when:_
  abandoned single-person workspaces make the manual step frequent.
- **The deletion record refuses the person from the first transaction, and the rest follows in
  batches:** one transaction stays small whatever the number of sessions and workspaces, and
  nothing new is written by the person meanwhile. _Rejected:_ revoking every workspace in the first
  transaction (grows with the account). _Reopen when:_ a check of the record costs too much on
  every guarded call.
- **A stopped deletion is started again by a daily job:** a half-deleted account must not wait for
  somebody to notice. _Rejected:_ leaving it to the operator. _Reopen when:_ a day is too long.
- **The deletion record stays, holding the user id:** it refuses tokens issued before the deletion,
  which stay signed until they expire. _Rejected:_ removing it on completion. _Reopen when:_ a
  token cannot outlive the rows it points to.
- **A pass repeats until it finds nothing:** rows written between batches are caught, and a restart
  needs only the position. _Rejected:_ a single pass. _Reopen when:_ repeated passes make deletions
  too slow.
- **A deletion removes whole stored exports of the person's workspaces, and no export is recorded
  while one runs:** a stored file cannot be rewritten row by row, and a page read earlier may still
  hold the name. _Rejected:_ rewriting the files. _Reopen when:_ exports are kept longer than seven
  days or are expensive to produce again.
- **Words that people typed stay:** finding a name inside free text would change what others
  wrote and still miss spellings. _Rejected:_ search and replace over bodies. _Reopen when:_
  mentions become structured references to a member.
- **A sign-in entry or a member row is the person's only on an exact match:** deleting one person
  must not reach another whose address contains theirs, or another account that carries the same
  email. _Rejected:_ matching parts of a value. _Reopen when:_ a sign-in method stores the email
  inside a longer string.
- **An account export holds shared text only where the person wrote it last:** a body or a title
  rewritten by others is not theirs, and creating a doc does not give access to it for good.
  _Rejected:_ exporting whatever they created. _Reopen when:_ shared text records who wrote each
  part.
- **Imported people are erased by email, outside the account flow, and left out of workspace exports:** they may have no account, so there is no user id to start from, and a workspace owner exporting their data does not need other people's addresses. _Rejected:_ asking the person to sign up to be erased, and keeping only a per-workspace removal (`import.forget`). _Reopen when:_ requests are frequent enough to need a self-service form.
