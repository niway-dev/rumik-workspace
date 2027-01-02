# rumik guide issues

## The repository link

```bash
rumik link --team CORE --queue "Ready for Agent work"
rumik link --project "Atlas"
rumik link --agents-md
```

`rumik link` writes `rumik.json` (workspace, team, default `--project`, default `--queue`; no
secret, commit it). In that repository omit `--team`. Alone, it shows the link. `--agents-md` also
writes a short block in `AGENTS.md`, between markers, that points agents at `rumik guide`; only that
block is ever replaced. Ask the person before you add it.

```bash
rumik context --team CORE --refresh
```

`context` lists the statuses, labels and projects every flag accepts. It is cached for 60 s;
`--refresh` skips the cache.

## Read and find

```bash
rumik issues list --team CORE --status "In Progress" --limit 20
rumik issues list --team CORE --status-category started --text "login" --all
rumik issues list --team CORE --cursor <nextCursor>
rumik issues get CORE-11 --comments --track
rumik issues get CORE-11 --md
rumik issues history CORE-11 --since-rev 4 --limit 50
rumik issues history CORE-11 --since-snapshot
rumik comments list CORE-11
```

## Work on an issue

```bash
rumik issues next --team CORE --status "Ready for Agent work" --start --ttl 30 --run-url <url>
rumik issues start CORE-11 --ttl 30 --run-url <url>
rumik issues diff CORE-11 --accept
rumik leases renew CORE-11 --ttl 30 --run-url <url> --lease-token <token>
rumik leases release CORE-11 --keep-snapshot --lease-token <token>
rumik issues finish CORE-11 --status "In Review" --comment "Done in the linked PR."
rumik issues finish CORE-11 --comment-file note.md --body-file description.md
rumik issues finish CORE-11 --body "## Result" --force
```

- `next` takes the queue status by priority and skips leased issues.
- `finish` writes nothing and exits 4 when a person changed the issue since you started: run
  `issues diff`, act on it, finish again. Use `--force` only when the person asked.

## Create and change

```bash
rumik issues create --team CORE --title T --body-file d.md --comments-file c.json
rumik issues create --team CORE --title T --body "text" --status Backlog --priority high --labels bug,API
rumik issues create --team CORE --title T --project "Atlas" --spec DOC-3 --docs DOC-4,DOC-5
rumik issues update CORE-11 --title T --status "In Review" --priority 2 --labels bug
rumik issues update CORE-11 --project "Atlas" --spec DOC-3 --docs DOC-4
rumik issues update CORE-11 --clear-spec --clear-docs
rumik issues update CORE-11 --body-file d.md --base-rev 3 --force
rumik issues update CORE-11 --body "Replaced description"
rumik comments add CORE-11 --body "Blocked: which provider?"
rumik comments add CORE-11 --body-file note.md --reply-to <commentId>
rumik drafts publish <changesetId>
rumik projects list --team CORE
rumik projects create --team CORE --name "Atlas"
```

Search before you create. Title: the outcome, in a few words. Description: `## Problem`,
`## Findings`, `## Proposal`, `## Acceptance`. A comment has one purpose and stands alone: lead with
the outcome, and separate what you verified from what you did not. A project or label the person
named that does not exist: stop and ask, never drop it. The CLI has no command for labels.
