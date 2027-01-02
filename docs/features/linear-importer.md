---
title: Linear importer (one-shot migration from Linear)
description: Two things: a developer script that copies the owner's Linear data into a Rumik workspace in a local bundle and a batched upload, and the server side of imports through /agent/v1, which keeps where each imported issue came from and, only with consent, the assignees who are not members yet.
lastVerified: 2027-01-02
paths:
  - packages/linear-importer
  - packages/cli/src/linear-import
  - packages/markdown/src/from-markdown.ts
  - packages/convex-api/convex/linearImport.ts
  - packages/convex-api/convex/model/linearImport.ts
  - packages/convex-api/convex/schema.ts
  - packages/convex-api/tests/linearImport.test.ts
  - packages/convex-api/convex/model/agentImport.ts
  - packages/convex-api/convex/lib/importedPeople.ts
  - packages/convex-api/convex/importedPeople.ts
  - packages/convex-api/convex/importedPeopleRetention.ts
  - packages/convex-api/tests/agentImport.test.ts
  - packages/domain/src/people/importConsent.ts
  - tools/e2e/tests/import-people.e2e.ts
  - apps/fullstack-fn-and-convex/src/components/legal/privacy-content.tsx
---

## What it does

Moves the owner off Linear without starting from an empty workspace. It runs on a developer machine against the personal **dev** Convex deployment, never against production. It is a script (`packages/linear-importer`), not part of the web or desktop app. Anyone else imports with `rumik import linear` (see [cli](cli.md)): it reuses this package's Linear readers and Markdown conversion, but writes through `/agent/v1` with a key instead of `convex run`, so it needs no deployment access. The script and the command differ in what they map: the script creates statuses, labels and projects and matches members by email; the command only maps to what already exists in the team and never creates workspace structure.

```
bun run import prepare --team ENG --out .linear-bundle
bun run import upload  --workspace acme --team ENG=RMK --dry-run
bun run import upload  --workspace acme --team ENG=RMK
```

Both run from `packages/linear-importer`. The first command reads Linear and writes a folder you can open. The second reads that folder, prints counts and every mapping gap with `--dry-run` (writes nothing), or sends it to Convex in batches. Open issues are imported by default; `--include-closed` at `prepare` brings every issue.

## How it works

- **Stage 1, `prepareBundle`** (`src/prepare.ts`): `createLinearClient` sends GraphQL with the personal API key raw in `Authorization`, follows every `pageInfo` cursor, retries 429, `RATELIMITED` and 5xx with backoff, and reads comments past the first page. `writeBundle` stores `manifest.json`, `linear.json` (ids and metadata, no long text), `issues/<identifier>.md` and `comments/<id>.md`. The folder is git-ignored (`.linear-bundle`): it holds private data.
- **Stage 2, `uploadBundle`** (`src/upload.ts`): reads the bundle, calls `linearImport:describeTarget` for the workspace's teams, members and statuses, builds a pure plan (`src/plan.ts`) and sends the items in dependency order (statuses, labels, projects, issues, comments) through `linearImport:importBatch`.
- **Mapping**: a Linear state type maps to a Rumik status category (`backlog`, `unstarted`, `started`, `completed`, `canceled`); `triage` has none. A same-name status, label or project in the same team or scope is adopted instead of duplicated. Label groups are skipped, workspace labels stay workspace labels, a project touching one mapped team becomes a team project and several make it a workspace project. Priority, estimate, due date and parent link carry over; the issue start date is Linear's `startedAt`. The assignee, project lead and comment authors are matched to members by email.
- **Bodies**: the Linear description is converted with `@rumik/markdown` and ends with a footer, `Imported from Linear: [ENG-12](url)`. Imported issues get new Rumik keys. A report lists every change made to a description (see [Markdown repairs](#markdown-repairs)) by issue and line.
- **Comments** keep their order and thread parent. An author who is a member that can write in the issue's scope posts as themselves; anyone else is posted by the acting member with the header `Imported from Linear. Originally posted by <name> on <date UTC>.`.
- **Writes**: `importBatch` calls `importOne` per item in its own nested mutation, so one bad item rolls back alone and is reported as `failed` while the rest commit. `importOne` builds the guarded context of a real member (the acting owner or admin) and calls the same model functions the app uses (`createIssue`, `saveBody`, `addComment`, `createStatus`, `createLabel`, `createProject`), so scope checks, validation and the sync feed behave as for a person.
- **Idempotency**: the server-only `linearImportMap` table stores `(workspaceId, kind, linearId) -> rumikId`. A re-run, or a retried batch, finds the mapping and reports `existing`; before sending, the client also asks `mappedIds` and leaves those items out.
- **Batch size**: at most 25 items and 90 KB of JSON per call. An issue writes about 8 documents and a comment about 4, so a full batch is near 200 writes, far inside Convex's 16,384 documents and 8 MiB per mutation. The byte cap is really the command-line argument size, because the client runs `bunx convex run --deployment dev <fn> '<json>'`.
- **Target guard**: `refuseTarget` stops the run when `CONVEX_DEPLOY_KEY` is set (it would override `--deployment dev`) or `packages/convex-api` has no `dev:` deployment configured.
- **Reports**: a dry run and a real run build the same plan, and a dry run also says which statuses, labels and projects the server would adopt because a same-name one exists. Error gaps block a real run: an unknown team on either side, a Linear team that `prepare` did not fetch, or an importing member who is not in a mapped Rumik team (an owner or admin writes team items only in teams they belong to). Warnings (an unknown assignee, a triage state, a label or project that is not imported, a reversed date) are listed with counts and the value is left empty. Two values are replaced by a named default, and the report says so: `#808080` for a label color that is not `#rrggbb`, and `planned` for an unknown project state.

## Markdown repairs

Linear accepts Markdown that Rumik's editor does not hold. `toDocument` (`src/convert.ts`, `src/repair.ts`) first runs the strict converter; input it accepts, with no refused URL, gives the same document as before. Otherwise it changes the syntax tree and converts one block at a time.

| In Linear                                                              | In Rumik                                                                                                                        |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `<date>`, `<hub page>`, `Promise<User>` in prose                       | The same text                                                                                                                   |
| HTML comment                                                           | Removed                                                                                                                         |
| `<br>`, `<kbd>`, `<img src>`, `<details>`                              | Line break (a space in a table cell or heading), inline code, image, a level 3 heading from the summary followed by the content |
| Bold, italic, strike or link on inline code                            | The mark stays on the words around the code; a link with no other words adds `(url)` after it                                   |
| Bullets and checkboxes in one list                                     | Separate bullet and task lists, same order, nesting kept                                                                        |
| A link or image whose URL is not `http`, `https`, `mailto` or relative | The link text or alt text, without the URL                                                                                      |
| Table alignment, a row longer than its header                          | No alignment; empty header cells                                                                                                |
| Footnotes, reference links and images                                  | Written inline; a footnote goes in parentheses. Past the size limit below they stay as written                                  |
| `[!note]`, `[!INFO]`, a table in a callout                             | `[!NOTE]`; the table moves below the callout                                                                                    |
| Anything else                                                          | Only that block becomes a code block with its original text, plus the definitions it points at that no earlier code block holds |

Each change is a `{ line, construct, action }`, with the line counted in the text `toDocument` received. Code blocks, inline code, autolinks and `a < b` never change. The dropped words are markup only: comments, tag names, attributes other than `src`, `alt` and `title`, and the labels of footnotes and references.

A tag is markup when its name, in any case, is an HTML element and it is paired, carries an attribute, or is `<br>`, `<hr>` or `<wbr>`. Anything else, such as a lone `<label>` or an `<img>` with no `src`, is a placeholder and stays as text. A link written as `<a href>` inside a `<summary>` stays a link in the heading.

**Size limit.** One definition cited many times would be copied once per citation, so each description has a budget for what repairs add: twice its length plus 10,000. An inlined footnote costs the size of its definition, a reference link costs its URL and title once per run of text inside it (an image once), and a table cell added to widen a header costs 10. Past the budget a footnote or reference stays as written (`footnoteReference`, `linkReference` or `imageReference`, "left as text, over the size limit"), a definition that was never inlined is printed in a last code block, and a table that would need more cells is kept as a code block. A description that cites each footnote once stays well inside it.

To classify an HTML block, comments are replaced by a space in one pass. Removing them could join the text around into a new `<!--`, and repeating the removal until nothing is left would delete words a reader sees: `<!<!-- -->-- x -->` shows `<!-- x -->`. That stays in the document as literal text, and a Markdown export escapes it.

If the repair itself fails, the whole description is kept as one code block and the `conversionError` entry has a `reason`, which the developer script prints: the error class, plus the construct's name for an `UnsupportedMarkdownError`. The error message, and what follows a colon in a construct, are left out because both can quote the description.

## What an import keeps on the server

`/agent/v1` has four routes for this ([agents](agents.md)); the SDK calls them `client.import.record`, `.people`, `.assign` and `.forget`. `rumik import linear` does not call them yet. The script above never does.

Two `serverOnly` tables, never in a feed, a replica or a workspace member's query:

- `importedIssues`: one row per imported issue, with `teamId` (it follows the issue when it moves), `source`, the source's id and identifier, the URL, the original creation time and, while the assignee is unmatched, `personId`. It is deleted when the issue is purged and is part of the workspace export.
- `importedPeople`: one row per unmatched assignee and workspace: name, lowercase email, the notice version accepted, who accepted it (`actor`, `onBehalfOf`), `createdAt` and `expiresAt` (12 months later). The row lives while an issue links to it, in any team. It is not part of the workspace export.

The routes:

- `import.record { operationId, teamKey, importSource, issues, people? }` (scope `publish`, at most 50 issues). Every issue must be a live issue of a team the key writes, or the whole call is `NOT_FOUND`. Each person must be named by an issue of the call, and each `personExternalId` must be in `people`. With `people` the consent rule below applies. A repeat updates the rows it finds; an issue sent without a person keeps its link. Answers `{ recorded, people }`.
- `import.people { teamKey, cursor? }` (`people:import`, owner or admin): one page of the people linked to the team's issues as `{ personId, name, issueCount, moreIssues?, member? }`, with a `cursor` while more may wait. `member` is the active member with the same email, as id and display name. Never an email.
- `import.assign { operationId, teamKey, personId, memberId, cursor? }` (`people:import` and `publish`, owner or admin): at most 50 issues a call, with `more` and a `cursor` while some are left to read. It fills an empty assignee only, through the member's own update path (`validateAssignee` refuses a member who cannot read the team), sends no "assigned" notification and unlinks each issue. Archived and trashed issues are `skipped` and stay linked. An unknown person, one of another team and a finished retry all answer zeros.
- `import.forget { operationId, teamKey, personId? }` (`publish`, owner or admin): unlinks the team's issues, 500 a call. A person another team still links stays.

### Large imports

A team can hold thousands of linked issues, so neither route reads them all in one call.

- `import.assign` reads at most 500 links after the cursor and changes at most 50 issues. The cursor matters because skipped issues stay linked: a caller that repeats the call without it reads the same ones again, and with 500 or more of them first it would never reach the rest. A new run without a cursor starts over, so an issue restored from the Trash is found then.
- `import.people` reads at most 2,000 links, ordered by person, and answers at most 100 people. A person whose links are cut by the limit moves to the next page, so counts are exact. A person with more than 2,000 issues fills a page alone, with `issueCount: 2000` and `moreIssues: true`. A page can be empty and still have a cursor (expired people are left out); follow the cursor until there is none. Names are sorted within a page only.

## Consent

People's names and emails are personal data of people who never signed up, so the server stores them only when all three hold at call time, and refuses the whole call otherwise:

1. The key has the scope `people:import`, which is off by default and ticked in the mint dialog next to the notice.
2. The key recorded the current notice version at mint (`agentKeys.peopleNoticeVersion`); `mintAgentKey` refuses the scope without it. After the notice changes, a new key is needed.
3. The person behind the key is an owner or admin now. A key has no role, so this reads the delegator's live membership.

`import.record` checks consent before it looks at anything else in the call, so a refused key learns nothing from it and stores none of it.

Only a signed-in person can mint a key: `agents:mintAgentKey` needs a session, no `/agent/v1` route reaches it, and `model/agents:mintAgentKey` refuses an agent. The server cannot stop a program that drives a signed-in person's own browser or desktop session.

The notice text and its version live in `packages/domain/src/people/importConsent.ts`, in English and Spanish. A key stores the version its owner saw, and the server keeps people only for the current one, so change the version with every change of the text. The web agents page is in English, but the notice follows the reader's language: consent has to be understood. The privacy policy paragraph (`privacy-content.tsx`) says the same.

No email leaves the server: no route answers with one, and no log may hold one.

- Source tools often put the address in the name. Every address is cut from a name; a name that was only an address becomes `Unnamed person`, never the part before the `@`.
- Source ids and identifiers may not contain `@`, so an address cannot be stored or answered as an id.
- The route arguments arrive unchecked and `model/agentImport.ts` validates them; no error message repeats a value.
- `import.record` is marked `personalData` in `lib/agentRoutes.ts`: its handler takes `v.any()` and the action refuses unknown and missing argument names before it calls the handler. Otherwise Convex's validator error carries the whole arguments, emails included, into the function logs. Do the same for any route that takes personal data.
- Only a real backend writes those logs, so `tools/e2e/tests/import-people.e2e.ts` (`bun run test:e2e`) is the check; the in-memory tests cannot see it. Its last call is one the handler itself refuses: its log line shows the earlier calls were written before the test searches for the address.

Retention, erasure and export: [data export and deletion](data-export-and-deletion.md).

## Contracts

- `linearImport:*` functions are `internal`: they cannot be called from a browser, only from the Convex CLI or the dashboard of the deployment owner.
- `describeTarget` and `importBatch` accept only a workspace owner or admin as the acting member (by email, or the only owner when omitted), and that member must also belong to each team it writes in.
- A body travels as `contentJson`, a JSON string: Convex limits value nesting to 16 levels, and a ProseMirror document inside the `items` argument would pass it on a nested list.
- `linearImportMap` is `serverOnly` in the policy table: it is never in a feed and never read by a client. It belongs to the script only and is not related to `importedIssues`.
- `importedIssues` and `importedPeople` are `serverOnly`, written and read only through `ctx.sys.db` in `model/agentImport.ts`, the retention job, the operator functions and the deletion paths. `tests/agentImport.test.ts` searches every response, feed row, console line, other table and export file for a stored email.
- The argument is `importSource` on the wire (`source` is the transport's own argument); the SDK calls it `source`.
- `@rumik/linear-importer/linear` and `/convert` are the package's public surface (`exports`): `createLinearClient`, `fetchLinearReference`, `fetchTeamIssues`, `fetchIssueByIdentifier`, `bodyMarkdown`, `toDocument` (returns `{ content, repairs }`), `KEPT_AS_CODE`, `LEFT_AS_TEXT`. The CLI imports only those; changing a signature there changes `rumik import linear`, and `packages/cli/tests/import.test.ts` fails first.
- The importer never reads the environment except `LINEAR_API_KEY` in `src/cli.ts`; the stage functions take their inputs as arguments and never exit the process.

## Decisions

- **Two stages with a bundle on disk:** the owner can read what will be imported before anything reaches Rumik, a failed upload never refetches Linear, and the stages are what a later `rumik import linear` calls. _Rejected:_ one fetch-and-write pass (nothing to inspect, and a retry rereads Linear). _Reopen when:_ the import must run unattended on a server.
- **An internal mutation that acts as a member, not raw inserts or a user JWT:** reuses scope checks, validation, operations and the sync feed unchanged. _Rejected:_ writing tables directly (skips the feed and scope) and minting a user token (no supported path from a script). _Reopen when:_ a public bulk-import API exists.
- **A mapping table instead of derived ids:** the model needs UUIDv7 ids, so a Linear id cannot be the Rumik id. _Rejected:_ a `linearId` field on each table (touches every schema and feed). _Reopen when:_ a second importer needs the same table, which then moves out of this feature.
- **Dev deployment only, through the logged-in Convex CLI:** the same path as `env:sync-convex`, no deploy key on a laptop. _Rejected:_ a deploy-key client (could reach production). _Reopen when:_ the owner needs to import into production; that needs its own reviewed step.
- **`startedAt` is the issue start date:** Linear has no planned start date on an issue, and the day it moved to a started state is the closest value. _Rejected:_ leaving start dates empty. _Reopen when:_ the owner prefers empty.
- **No sync of later Linear edits:** it is a one-time move, so an issue edited in Linear after the import is not updated. _Reopen when:_ a long parallel run of both tools is needed.
- **Label groups are skipped and states with no category are reported:** Rumik has neither; inventing a mapping would hide the gap. `rumik import linear` keeps a grouped label under its own name and warns that the group is lost (`LinearLabel.parentId`). _Reopen when:_ Rumik adds label groups or a triage category.

- **Consent is a scope ticked next to the notice, checked again on every call (owner requirement):** the scope records that a person agreed, the stored version records what they agreed to, and the live role check covers a demoted admin. _Rejected:_ a separate consent table or a second dialog (the scope and its notice already are the act), a `--yes` flag on the CLI (an agent can type it), and accepting an older notice version. _Reopen when:_ consent must be given or withdrawn without minting a key.
- **Emails only on the server, for at most 12 months:** they exist to match a person who joins later. A later run does not stretch the term. _Rejected:_ a file on the importer's disk (lost, and copied around), hashes of emails (a guessable address is not hidden, and the person could not be told what is held). _Reopen when:_ matching happens automatically on invitation accept.
- **`import.people` is admin-only and needs `people:import`:** a match tells whether an address belongs to a member. It answers id and display name only. _Reopen when:_ a non-admin must finish an import.
- **`import.forget` needs no `people:import`:** removing data must not depend on having agreed to store it. _Reopen when:_ never.
- **`import.assign` and `import.people` page with a cursor:** each call's reads are bounded however large the import is. _Rejected:_ reading every link in one call (passes Convex's read limits on a large import), and marking skipped links so they are not read again (every archive, Trash and restore path would have to keep the mark right). _Reopen when:_ a caller cannot carry a cursor.
- **Imported origins and people are two tables, not issue fields:** they are server-only data with their own retention, and an issue row is synced to every device. _Reopen when:_ members need to see an issue's source link in the app.
- **An import-only repair of the syntax tree; the editor dialect stays strict:** one refused construct used to turn a whole description into plain text. `@rumik/markdown` only exposes its parser and block converter (`parseMarkdownTree`, `mdastToProsemirrorBlocks`). _Rejected:_ relaxing the converter (authors would lose the line-numbered refusal) and editing the source text (an inserted break or a moved mark changes how the neighboring Markdown parses). _Reopen when:_ the editor holds more of GitHub's Markdown.
- **One size budget per description for what repairs add:** inlining copies a definition at each citation, so a few hundred bytes of chained footnotes gave tens of thousands of copies. Text past the budget stays as the author wrote it. _Rejected:_ a limit on nesting depth (a footnote cited often grows without nesting) and refusing the whole description (the rest of it converts). _Reopen when:_ the editor holds footnotes and references, which need no inlining.
- **Only `http`, `https`, `mailto` and relative URLs are imported:** Linear text is outside data. The strict converter accepts `javascript:` and `data:`, and so did the import; in the app they are inert on screen (the link renders with an empty `href`, and an image view never loads a non-web `src`), but they stayed in the stored document and in Markdown exports. The filter runs in the import, on every path, including input the converter accepts. An `attachment:` link is refused too: a Linear text cannot hold a Rumik attachment. _Rejected:_ changing the converter (authors keep the dialect as it is). _Reopen when:_ the import copies Linear files into attachments.
- **A second parse reads HTML as inline:** CommonMark reads a line that opens with a tag as raw HTML up to the next blank line, so a placeholder there would swallow the list under it. Comment-only and unrepairable HTML blocks are set aside first, one line each, so line numbers hold. _Reopen when:_ the parser can report the Markdown inside an HTML block.

## Gotchas

- Nothing matches a person automatically when they accept an invitation, and nothing matches by name: someone runs `import.assign`.
- A 200 KB description with thousands of repairs converts in about half a second on an idle M-series laptop and needs two parses. The test's ceiling is far higher because a loaded runner takes several times longer.
- The repair hides comment blocks and unrepairable HTML behind one-line placeholders, padded so line numbers hold. A code fence that opens only on the second parse can swallow one, so its original text is put back.
- `toDocument` converts `\n` plus the text: without the newline a text that opens with `---` is read as frontmatter. A `<kbd>` that spans lines becomes one line, because a code span with a newline does not survive saving as Markdown.
- `@rumik/markdown` keeps `mdast` out of its bundled types (`tsdown.config.ts`): the exported tree is typed with it, and `mdast.d.ts` augments it, which the bundler refuses to inline.
- A description repair reaches issue bodies only. Comments are stored as text and rendered leniently.
- The CLI's import lists every repair, and warns only for those that lose something: a block or the whole description kept as code, a footnote or reference left as text, a refused URL or a removed comment.
- Hundreds of tables in one description take seconds, and a thousand take minutes: parsing them grows with the square of their number, in the strict converter too.
- Thousands of unclosed `<!--` in one description take seconds: the parser scans to the end for each one, in the strict converter too.
- A comment's Rumik creation time is the import time; the original date is in the header text.
- `convex run` takes the arguments as one command-line argument, so an item over about 90 KB of JSON cannot be sent: the run lists it under failed items without calling Convex, and the rest goes on.
- `bun run import` goes through Varlock, which reads `LINEAR_API_KEY` from the shell or `packages/linear-importer/.env.local` (git-ignored). Only `prepare` needs the key, so the schema does not require it and `upload` runs without it. Never create `.dev.vars`.
- A description that opens with `---` is converted with a leading blank line, because `@rumik/markdown` would otherwise read a `---` ... `---` pair as YAML frontmatter and drop it.
- Real nested-mutation rollback is reasoned from the Convex docs and checked in `convex-test`; the first real run against dev is the end-to-end check.
