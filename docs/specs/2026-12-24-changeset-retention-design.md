# Draft retention and document timeline design

- **Status:** rules approved by the owner (2026-12-24): 5 safety versions, 7 days after closing, a timeline. Steps 1 to 4 are implemented. Step 5 (the cleanup job and its count) is implemented and **not enabled**: no scheduled deletion exists, and it has not run against any deployment. How to enable it: [Closed draft cleanup](../features/docs-bank.md#closed-draft-cleanup).
- **Release strategy:** `safe`: nothing is deleted until the owner adds the cron entry of step 5. Deleted rows need a database backup to come back.
- **Risk:** HIGH. It changes the schema, the sync feed and, once the owner enables step 5, deletes member-written text.
- **Audit item:** `C-PERF-2` in [the code audit](../plans/code-audit.md), retention part only.

## Summary (one minute)

A draft is stored once in `changesetOps`, and each autosave replaces it. But the sync feed (`operations`) also keeps a full copy of every autosave, forever. A 14 KB document autosaved 30 times takes 1.8 MB.

The new rule keeps what helps someone recover and drops the rest:

- **Open draft:** the current text, the text it started from, and up to 5 earlier versions.
- **Closed draft** (published or discarded): recoverable for 7 days, then its text is deleted.
- **Published document:** its last 50 revisions, which the server already stores but no screen shows.
- **Timeline:** one list per document with all of these, where a member can look at a version and go back to it.

## Sizes

**Measured** locally with `convex-test`, without indexes. The documents are real files from `docs/features/`, simplified so the parser accepts them. Production was not read.

| Markdown | Draft row | Feed, 1 save | Feed, 10 saves | Feed, 30 saves |
| -------- | --------- | ------------ | -------------- | -------------- |
| 4.8 KB   | 17 KB     | 18 KB        | 172 KB         | 515 KB         |
| 14 KB    | 59 KB     | 60 KB        | 589 KB         | 1.8 MB         |
| 28 KB    | 123 KB    | 124 KB       | 1.2 MB         | 3.7 MB         |
| 160 KB   | 596 KB    | 597 KB       | 6.0 MB         | 17.9 MB        |

**Estimated** for the 14 KB document with 30 saves:

| Moment                     | Today  | New rule     |
| -------------------------- | ------ | ------------ |
| Open                       | 1.8 MB | up to 280 KB |
| First 7 days after closing | 1.8 MB | up to 280 KB |
| Later                      | 1.8 MB | about 15 KB  |

**Estimated** for an invented 20-person team (440 document edits with 10 saves, 1,100 agent proposals and 440 issue drafts a month): from about 418 MB added every month to about 5 MB, plus a constant 57 MB or so for the 7-day margin and whatever is open.

## Decisions

| #   | Decision                                                                                                                                                                                                                                                           | Why                                                                                                                                      | Reopen when                                           | Lands in                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------- |
| 1   | Keep up to 5 earlier versions of an open document draft. Before an autosave replaces a text, store it if the last stored version is at least 10 minutes old, or if the new text is more than one third smaller. Skip identical text; drop the oldest at the sixth. | Autosave can run every minute, so "the last 5 saves" could all contain the mistake.                                                      | Members lose work that fell between versions.         | `docs/features/docs-bank.md`                            |
| 2   | Each autosave empties the text of the previous feed entry of that draft, in the same transaction. The entry and its `seq` stay.                                                                                                                                    | This is where almost all the growth is. Cursors and retries keep working.                                                                | The feed gets real retention.                         | `docs/features/scoped-sync.md`                          |
| 3   | Delete a closed draft's text 7 days after closing, for both statuses.                                                                                                                                                                                              | Enough to notice a mistake. A document publish from the editor also ends as `discarded`, so the status alone cannot justify two windows. | Members ask for older discards.                       | `docs/features/docs-bank.md`, `docs/features/issues.md` |
| 4   | Going back puts the old text in the editor as a normal edit. There is no restore mutation.                                                                                                                                                                         | It follows the document's mode (live, publish mode, offline), existing permissions apply, and it can be undone.                          | An agent or the CLI needs to go back.                 | `docs/features/docs-bank.md`                            |
| 5   | Draft versions are private to the draft's owner, are not synced, and agents cannot read them.                                                                                                                                                                      | A new device does not download them, and a draft stays private.                                                                          | Shared drafts exist.                                  | `docs/features/docs-bank.md`                            |
| 6   | Keep every `changesets` and `operations` row.                                                                                                                                                                                                                      | Repeated agent proposals and sync cursors need them.                                                                                     | The number of rows, not their text, becomes the cost. | `docs/features/scoped-sync.md`                          |

Decision 2 replaces neither the row nor the cursor, so ["No log retention yet, so cursors never expire"](../features/scoped-sync.md#decisions) still holds.

## The timeline

A `Timeline` panel in the document, on web and desktop, newest first:

- **Published versions**, visible to everyone who can read the document.
- **Your draft's versions**, visible only to you.
- **Your discarded drafts**, with the day they expire.

A word typed is not an entry. Live editing already stores a revision at most every 5 minutes and when the session ends; draft versions follow decision 1. The panel also groups nearby entries: revisions by the same author less than 30 minutes apart show as one session, which expands to its revisions.

Each entry shows its time, author and origin. Selecting one opens it read-only next to the current text, with **Go back to this version**. Members without write access can look but not go back.

Entries load by page as metadata only; the text loads when one is selected. The timeline needs a connection.

Issue drafts have no timeline in this design. A discarded one still has the 7 days, but recovering it needs database access.

## Data

Two tables, split like `docRevisions` and `docRevisionBodies` so a list never reads full texts:

- `docDraftVersions`: document, owner, changeset, `kind` (`checkpoint` or `discarded`), hash, time, and `opId` for a discarded draft. A discarded draft points to its existing `changesetOps` row instead of copying it.
- `docDraftVersionBodies`: the text of a checkpoint.

Additive fields on `changesets`:

- `detailPrunedAt`, with an index on `["detailPrunedAt", "status", "updatedAt"]`, so the job never rescans finished drafts.
- `publishedRefs` (`seq`, `targetKind`, `targetId`; at most 100). A retried `publishChangeset` rebuilds its answer from `changesetOps`; a local test showed it returns an empty list once they are gone.

`discardChangeset` gets an optional `reason: "published"`, sent by the editor's publish, so that draft is not listed as discarded. An older client does not send it, and its entry reads "Closed draft".

**Emptying a feed entry** removes its inner `patch` and leaves `seq`, `savedAt`, `opType`, `targetId` and `targetScopeKey`, which retries read. An entry that stands for a whole row keeps an empty `patch`. A device that was offline skips the emptied texts and gets the latest one; step 1 tests this from every cursor.

**Images.** Garbage collection deletes a pending image after 24 hours unless an open draft names it. It must also count draft versions and drafts closed within 7 days, or a recovered text would have missing images.

## The cleanup job

A daily `internalMutation`, following `githubInternal.pruneOldRecords`:

1. Take closed changesets with no `detailPrunedAt` and `updatedAt` older than 7 days. A closed changeset refuses writes, so `updatedAt` is its closing time.
2. For a published one, save `publishedRefs` before deleting.
3. Delete its `changesetOps` and draft versions, and empty its feed entries, reading one row at a time.
4. Stop at 4 MiB read or 200 rows. Set `detailPrunedAt` only when nothing is left; otherwise schedule another run.

One row is at most 1 MiB, so a run stays far below Convex's [16 MiB per transaction](https://docs.convex.dev/production/state/limits). An interrupted run continues on the next one.

**Existing data** follows the same path: old closed drafts have no `detailPrunedAt`, so the job finds them. For a draft that is still open, its next autosave empties only the previous entry; the older ones are emptied after it closes. Before deletion is turned on, a read-only count shows the owner how much qualifies, and a Convex backup is taken.

This is not a privacy deletion: devices that already synced a draft may keep a local copy.

## Tests

- **Versions:** 30 saves a minute apart keep the expected ones; deleting half the text stores the text before it; never more than 5; another member and an agent get nothing.
- **Feed:** after 30 saves only the last entry has text and `seq` is unchanged; a device at any older cursor ends with the latest text; a retried save returns the same `savedAt`.
- **Timeline:** going back works in live and publish mode, offline text is not lost, and it can be undone; a reader cannot go back.
- **Cleanup:** open drafts are untouched; the 7-day edge for both statuses; a retried publish answers the same before, during and after; a repeated agent proposal does not reopen; near-1 MiB rows drain under `transactionLimits: true`; a second pass changes nothing.
- **Images:** one named only by a version or a recently closed draft survives.

`convex-test` does not reproduce write conflicts or index build time.

## Steps

One small pull request each:

1. **Stop the growth.** Empty the previous feed entry on each autosave, with the offline-device tests.
2. **Safety versions.** The two tables, the 5-version rule, `reason`, and the image rule.
3. **Timeline of published versions.** Web and desktop, using the queries that already exist.
4. **Drafts in the timeline.** Your versions and discarded drafts.
5. **Cleanup.** The fields, the retry fix, the job and the count first; the daily cron only after the owner sees the count.

Deletion comes last on purpose: nothing is deleted on a schedule until a member can recover it from the app. Step 1 does drop intermediate autosaves earlier, but no screen can read those today.

## Not changed here

- **Other tables without a limit:** `operations` rows, `notifications` (by [decision](../features/inbox.md#decisions)) and `changesets` rows. All are small per row once the text is gone. Note bodies and archived items were not examined.
- **The 950 KB operation limit and the 25-document publish limit**, which the audit item also asks the owner to confirm.
- **Cold storage** (moving old texts to R2, as with Glacier). Once each save keeps one copy, there is little left to move, and it would add a second store that can fail or fall out of step with the database. Reopen when members need years of history or revision texts become a real cost.
- Long lists and desktop startup, which another thread covers.
