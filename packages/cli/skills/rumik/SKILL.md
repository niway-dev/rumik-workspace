---
name: rumik
description: Work with a Rumik workspace from the shell through the rumik CLI. Use when asked to read, start, update or comment on Rumik issues, create or edit Rumik docs (the docs bank), link a spec doc to an issue, import Linear issues, or when a task mentions rumik, rmk_ keys, issue keys like CORE-11 or doc keys like DOC-3.
---

# rumik

`rumik` is the command line of Rumik (issues, comments, leases and docs) over the `/agent/v1`
API. It converts Markdown for you: never write ProseMirror JSON, never call the HTTP API by hand.

## 1. Check the setup (10 seconds)

```bash
rumik doctor                 # URL, key shape, connection, scopes, teams: says what is missing
rumik context --json         # teams, statuses, labels, projects: the names every flag accepts
rumik guide                  # a 400-token reference of every command
```

If `doctor` fails on credentials, the person needs a key: Settings, then Agents, then Mint key
(it starts with `rmk_` and is shown once). Then run `rumik auth login --key rmk_...` for Rumik Cloud
(add `--url <site URL>` for another server)
or set both `RUMIK_URL` and `RUMIK_API_KEY` (a single leftover variable is an error; pass
`--profile <name>` to ignore the environment and use a stored profile). Never print, log or commit a key.

A wrong name is not a dead end: `--team`, `--status`, `--labels` and `--project` errors list
the valid values, so read the error and retry with one of them.

## 2. Work on an issue

The loop with a person: agree the plan in chat, move the issue to the queue status with
`rumik issues update CORE-11 --status "Ready for Agent work"`, then take the next one:

```bash
rumik issues next --team CORE --status "Ready for Agent work" --start  # claims the next unleased issue, saves its snapshot, prints it
rumik leases renew CORE-11              # before the lease ends
rumik issues diff CORE-11               # what people changed since you started: run it before writing back
rumik issues history CORE-11            # who did what, newest first
rumik issues update CORE-11 --status "In Review" --body-file description.md
rumik comments add CORE-11 --body "Done in the linked PR."
rumik leases release CORE-11
```

- `issues next` orders the queue status by priority, then sort order, and skips leased issues.
  `--start` claims the first one; `rumik issues start <KEY>` claims a named issue instead.
  Both print the description and all comments; `issues get <KEY> --comments` only reads.
- Run `issues diff` before every write back. A write against a stale description is refused
  with exit 4 (conflict); read the new text, merge by hand, retry. Never use `--force` unless the
  person asked for it.
- `rumik issues create --team CORE --title T --body-file d.md --comments-file c.json` creates an
  issue with its description and all its comments in one command (`c.json` is a JSON array of strings).

## 3. Work on docs

One document, online:

```bash
rumik docs list --team CORE
rumik docs get DOC-3 --md
rumik docs create --team CORE --title "Login design" --file design.md --spec-for CORE-11
rumik docs update DOC-3 --file design.md
```

`--spec-for CORE-11` creates the doc and sets it as the issue's spec doc. Put `[[CORE-11]]` in
the doc body to link back, so the issue and the doc point at each other.

Many documents, like Git (real `.md` files you edit with your normal tools):

```bash
rumik docs checkout ./docs --team CORE   # writes the files and .rumik-checkout.json
rumik docs status ./docs                 # modified, new, deleted, invalid (with line and construct)
rumik docs push ./docs --dry-run         # check first, then push without --dry-run
```

Edit only the `.md` files. Leave `.rumik-checkout.json` and `.rumik-base/` alone. A new `.md`
file without an id in its frontmatter becomes a new document on push. Exit 4 means a conflict:
nothing was overwritten; read `.rumik-conflicts/<KEY>/`, merge, push again.

## 4. Import from Linear

```bash
LINEAR_API_KEY=lin_api_... rumik import linear ENG-12 --team CORE --dry-run
LINEAR_API_KEY=lin_api_... rumik import linear ENG-12 ENG-13 --team CORE
```

It copies the description, status, labels, project and every comment, and is safe to run twice.
The Linear key stays on this machine.

## 5. The Markdown dialect (five rules)

The editor's dialect is strict. Anything else is refused with its line number and nothing is sent.

1. No raw HTML (`<br>`, `<details>`, comments), footnotes or reference-style links. Write `[text](url)`.
2. Tables are plain GFM: no alignment colons (`:---:`), no row longer than the header.
3. No bold, italic or link around inline code: a code span takes no other mark. Put them side
   by side instead (**Run** then `rumik doctor`), never bold-code or a link whose text is code.
4. Callouts are upper case: `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`.
   `[!note]` and `[!INFO]` fail. No table inside a callout.
5. Link issues and docs with backlinks: `[[CORE-11]]`, `[[DOC-3]]`, or `[[CORE-11|label]]`. Lower case
   keys stay plain text. No YAML frontmatter in an issue body (`docs --file` strips it).

If a push says `unsupported construct`, fix that line; do not try to work around the parser.

## 6. Permissions

- A key has scopes. `read` lists and reads. `drafts:write` makes **private drafts**. `publish`
  writes live. `lease` lets you start an issue. `rumik whoami` shows yours.
- Without `publish`, `issues create` and `docs create` print a changeset id and nothing is live.
  Say so and ask the person to publish it (`rumik drafts publish <changesetId>`). Never look
  for another key or a way around the scope.
- Documents and issues reach the server only through `rumik`. Never edit the desktop app's
  Markdown mirror folder, and never use developer shortcuts such as `npx convex run`
  (or `--identity`) against the deployment: they skip the access checks.
- Every write has an operationId, so retrying a command is safe (except `workflow apply`, which is
  idempotent by state). Exit codes: 0 ok, 1 error, 2 bad input, 3 auth or permission, 4 conflict.
  Add `--json` for one parseable JSON value.

## 7. A team's workflow (statuses and GitHub rules)

With the `workflow:write` scope, on a team the delegator leads or administers:

```bash
rumik workflow show --team CORE --json > workflow.json
rumik workflow apply --team CORE --file workflow.json --dry-run
rumik workflow apply --team CORE --file workflow.json
rumik workflow apply --team CORE --preset agentic
```

Edit `workflow.json` (statuses by name and category, rules by `on`, `moveTo`, `repo`, `branch`)
before applying. The statuses list adds missing statuses and renames with `renameFrom`; nothing is
deleted. When `rules` is present it replaces the team's rules. `--dry-run` lists the changes and
writes nothing; applying the same document again says "No changes".
