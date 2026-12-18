---
title: Linear importer (one-shot migration from Linear)
description: A developer script that copies the owner's Linear teams, labels, projects, statuses, issues and comments into a Rumik workspace in two stages, a local bundle and a batched upload, through the guarded model functions. Not a product feature.
lastVerified: 2026-12-17
paths:
  - packages/linear-importer
  - packages/cli/src/linear-import
  - packages/convex-api/convex/linearImport.ts
  - packages/convex-api/convex/model/linearImport.ts
  - packages/convex-api/convex/schema.ts
  - packages/convex-api/tests/linearImport.test.ts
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
- **Bodies**: the Linear description is converted with `@rumik/markdown` and ends with a footer, `Imported from Linear: [ENG-12](url)`. Imported issues get new Rumik keys.
- **Comments** keep their order and thread parent. An author who is a member that can write in the issue's scope posts as themselves; anyone else is posted by the acting member with the header `Imported from Linear. Originally posted by <name> on <date UTC>.`.
- **Writes**: `importBatch` calls `importOne` per item in its own nested mutation, so one bad item rolls back alone and is reported as `failed` while the rest commit. `importOne` builds the guarded context of a real member (the acting owner or admin) and calls the same model functions the app uses (`createIssue`, `saveBody`, `addComment`, `createStatus`, `createLabel`, `createProject`), so scope checks, validation and the sync feed behave as for a person.
- **Idempotency**: the server-only `linearImportMap` table stores `(workspaceId, kind, linearId) -> rumikId`. A re-run, or a retried batch, finds the mapping and reports `existing`; before sending, the client also asks `mappedIds` and leaves those items out.
- **Batch size**: at most 25 items and 90 KB of JSON per call. An issue writes about 8 documents and a comment about 4, so a full batch is near 200 writes, far inside Convex's 16,384 documents and 8 MiB per mutation. The byte cap is really the command-line argument size, because the client runs `bunx convex run --deployment dev <fn> '<json>'`.
- **Target guard**: `refuseTarget` stops the run when `CONVEX_DEPLOY_KEY` is set (it would override `--deployment dev`) or `packages/convex-api` has no `dev:` deployment configured.
- **Reports**: a dry run and a real run build the same plan, and a dry run also says which statuses, labels and projects the server would adopt because a same-name one exists. Error gaps block a real run: an unknown team on either side, a Linear team that `prepare` did not fetch, or an importing member who is not in a mapped Rumik team (an owner or admin writes team items only in teams they belong to). Warnings (an unknown assignee, a triage state, a label or project that is not imported, a reversed date) are listed with counts and the value is left empty. Two values are replaced by a named default, and the report says so: `#808080` for a label color that is not `#rrggbb`, and `planned` for an unknown project state.

## Contracts

- `linearImport:*` functions are `internal`: they cannot be called from a browser, only from the Convex CLI or the dashboard of the deployment owner.
- `describeTarget` and `importBatch` accept only a workspace owner or admin as the acting member (by email, or the only owner when omitted), and that member must also belong to each team it writes in.
- A body travels as `contentJson`, a JSON string: Convex limits value nesting to 16 levels, and a ProseMirror document inside the `items` argument would pass it on a nested list.
- `linearImportMap` is `serverOnly` in the policy table: it is never in a feed and never read by a client.
- `@rumik/linear-importer/linear` and `/convert` are the package's public surface (`exports`): `createLinearClient`, `fetchLinearReference`, `fetchTeamIssues`, `fetchIssueByIdentifier`, `bodyMarkdown`, `toDocument`. The CLI imports only those; changing a signature there changes `rumik import linear`, and `packages/cli/tests/import.test.ts` fails first.
- The importer never reads the environment except `LINEAR_API_KEY` in `src/cli.ts`; the stage functions take their inputs as arguments and never exit the process.

## Decisions

- **Two stages with a bundle on disk:** the owner can read what will be imported before anything reaches Rumik, a failed upload never refetches Linear, and the stages are what a later `rumik import linear` calls. _Rejected:_ one fetch-and-write pass (nothing to inspect, and a retry rereads Linear). _Reopen when:_ the import must run unattended on a server.
- **An internal mutation that acts as a member, not raw inserts or a user JWT:** reuses scope checks, validation, operations and the sync feed unchanged. _Rejected:_ writing tables directly (skips the feed and scope) and minting a user token (no supported path from a script). _Reopen when:_ a public bulk-import API exists.
- **A mapping table instead of derived ids:** the model needs UUIDv7 ids, so a Linear id cannot be the Rumik id. _Rejected:_ a `linearId` field on each table (touches every schema and feed). _Reopen when:_ a second importer needs the same table, which then moves out of this feature.
- **Dev deployment only, through the logged-in Convex CLI:** the same path as `env:sync-convex`, no deploy key on a laptop. _Rejected:_ a deploy-key client (could reach production). _Reopen when:_ the owner needs to import into production; that needs its own reviewed step.
- **`startedAt` is the issue start date:** Linear has no planned start date on an issue, and the day it moved to a started state is the closest value. _Rejected:_ leaving start dates empty. _Reopen when:_ the owner prefers empty.
- **No sync of later Linear edits:** it is a one-time move, so an issue edited in Linear after the import is not updated. _Reopen when:_ a long parallel run of both tools is needed.
- **Label groups are skipped and states with no category are reported:** Rumik has neither; inventing a mapping would hide the gap. _Reopen when:_ Rumik adds label groups or a triage category.

## Gotchas

- A comment's Rumik creation time is the import time; the original date is in the header text.
- `convex run` takes the arguments as one command-line argument, so an item over about 90 KB of JSON cannot be sent: the run lists it under failed items without calling Convex, and the rest goes on.
- `bun run import` goes through Varlock, which reads `LINEAR_API_KEY` from the shell or `packages/linear-importer/.env.local` (git-ignored). Only `prepare` needs the key, so the schema does not require it and `upload` runs without it. Never create `.dev.vars`.
- A description that opens with `---` is converted with a leading blank line, because `@rumik/markdown` would otherwise read a `---` ... `---` pair as YAML frontmatter and drop it.
- Real nested-mutation rollback is reasoned from the Convex docs and checked in `convex-test`; the first real run against dev is the end-to-end check.
