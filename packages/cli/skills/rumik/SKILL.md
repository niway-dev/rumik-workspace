---
name: rumik
description: Work with a Rumik workspace from the shell through the rumik CLI. Use when asked to read, start, update or comment on Rumik issues, create or edit Rumik docs (the docs bank), link a spec doc to an issue, import Linear issues, or when the repository has a rumik.json, or a task mentions rumik, rmk_ keys, issue keys like CORE-11 or doc keys like DOC-3.
---

# rumik

`rumik` is the command line of Rumik (issues, comments, leases and docs) over the `/agent/v1`
API. It converts Markdown for you: never write ProseMirror JSON, never call the HTTP API by hand.

## 1. Check the setup (10 seconds)

```bash
rumik doctor                 # URL, key shape, connection, scopes, teams: says what is missing
rumik context --json         # teams, statuses, labels, projects: the names every flag accepts
rumik capabilities           # what this key can do, what needs a scope, what only a person can do
rumik guide                  # a short reference; rumik guide <topic> for one subject
```

Run `rumik capabilities` before you tell a person that something cannot be done.

Topics, each printed by the installed CLI: `rumik guide import`, `rumik guide issues`,
`rumik guide docs`, `rumik guide markdown`, `rumik guide workflow`, `rumik guide permissions`,
`rumik guide errors`. Read the one for your task before you start it. Every error names the topic
to read and, when there is one, the command to run next.

If `doctor` fails on credentials, the person needs a key: Settings, then Agents, then Mint key
(starts with `rmk_`, shown once). Ask them to run `rumik auth login --key rmk_...` themselves
(Rumik Cloud; add `--url <site URL>` for another server), or to set both `RUMIK_URL` and
`RUMIK_API_KEY` (`RUMIK_URL=cloud` means Rumik Cloud; one variable alone is an error). Never ask
for the key in chat and never print, log or commit it; use a harness secret prompt when it has one.

If a command or flag here is missing, or `auth login --key` asks for `--url`, the CLI is old:
compare `rumik --version` with `npm view rumik-cli version`, suggest `bun add -g rumik-cli@latest`,
then `rumik skill install --force`.

**Which workspace?** `rumik.json` names the workspace, or `--workspace <slug>` names another.

1. In a repository with `rumik.json`, pass neither `--workspace` nor `--profile`.
2. Outside one, take the workspace from what the person said; if they did not say, ask.
3. Never try workspaces one after another until a command works.
4. Report the workspace printed by each write.

On `destination_required`, name a candidate with `--workspace` only if the person named it, else ask.
On `team_elsewhere`, name a candidate with `--workspace` only if the person named it, else ask.
On `link_workspace`, use the repository's own key; leave the link with `--workspace` only if the person named that workspace, never `--profile`.

**Which team?** A `rumik.json` names the workspace, team, default project and queue: omit `--team`.
Without one, when the person says which team the repository belongs to, run
`rumik link --team CORE --queue "Ready for Agent work"` once and commit it (no secret). The examples
below show `--team CORE` without a link. `docs publish`, `workflow apply`, `import linear` need `--team`.

A wrong name is not a dead end: errors list the valid values, so fix a typo and retry. But when the
person named a project or label that is not in `rumik context --json`, **stop before you write**. Say
it does not exist and ask: create it, or go on without it? Never drop it in silence, pick another
one or fake it with a `[Project]` title prefix. `rumik projects create --team CORE --name "Trip Planner"`
makes the project (needs `publish`). There is no `rumik` command for labels or teams yet: a person
creates them in the app.

## 2. Work on an issue

The loop with a person: agree the plan in chat, move the issue to the queue status with
`rumik issues update CORE-11 --status "Ready for Agent work"`, then take the next one. In a
repository whose `rumik.json` has a `queue`, it is two commands (without a queue, add `--status`):

```bash
rumik issues next --start                # claims the next unleased issue, saves its snapshot, prints it
rumik issues finish CORE-11 --status "In Review" --comment "Done in the linked PR."
```

While you work, only when needed:

```bash
rumik leases renew CORE-11               # before the lease ends
rumik issues diff CORE-11                # what people changed since you started
rumik issues history CORE-11             # who did what, newest first
rumik issues update CORE-11 --body-file description.md
rumik comments add CORE-11 --body "Blocked: which provider?"
rumik leases release CORE-11             # give it back without finishing
```

- `issues next` orders the queue status by priority, then sort order, and skips leased issues.
  `--start` claims the first one; `rumik issues start <KEY>` claims a named issue instead.
  Both print the description and all comments; `issues get <KEY> --comments` only reads.
- `issues finish` checks first: when people changed the issue since you started it writes nothing and
  exits 4 (conflict). Run `rumik issues diff <KEY> --accept`, act on what you read, then finish again.
  Never use `--force` unless the person asked for it.
- `rumik issues create --team CORE --title T --body-file d.md --comments-file c.json` creates an
  issue with its description and all its comments in one command (`c.json` is a JSON array of strings).

## 3. Find before you ask

Read what Rumik already knows before asking the person, in this order:

1. `rumik issues get CORE-11 --comments`: the description, every comment, the spec doc and attachments.
2. `rumik issues history CORE-11`: who changed what, and when.
3. `rumik docs get DOC-3 --md`: the spec first, then attachments as needed; `rumik docs list --team CORE`.
4. `rumik issues list --text "login"`: issues that already cover the topic.

Ask the person only what these do not answer, one focused question at a time, and say what you
already read. A question the team should see later (a decision, a blocker) also goes on the issue
with `comments add`, so the answer stays with the work, not only in the chat.

## 4. Write issues and comments people can act on

Search with `rumik issues list --text login` first; if an issue exists, comment on it instead.

- **Title:** the outcome, in a few words ("Reduce desktop memory at launch"), not the activity.
- **Description:** short sections: `## Problem`, `## Findings` (evidence), `## Proposal` (with the
  alternative you rejected), `## Acceptance` (how anyone checks it is done).
- **Status and priority:** an idea goes to `Backlog`. Move an issue into the agent queue only when
  the person agreed the plan.
- **Live or draft:** with `publish`, `issues create`, `issues update` and `comments add` are live at
  once for the whole team. A key without `publish` is the only way to keep a private draft.
- **Comments:** one purpose each, outcome first ("Done in the linked PR", "Blocked: which
  provider?"), standing alone. Separate what you verified from what you did not. Link with
  `[[CORE-11]]` or `[[DOC-3]]` instead of pasting. Correct a mistake in a new comment.

## 5. Work on docs (`rumik guide docs`)

```bash
rumik docs get DOC-3 --md
rumik docs create --team CORE --title "Login design" --file design.md --spec-for CORE-11
rumik docs update DOC-3 --file design.md
rumik docs checkout ./docs --team CORE   # many documents as real .md files
rumik docs status ./docs                 # modified, new, deleted, invalid
rumik docs push ./docs --dry-run         # then push without --dry-run
```

A doc belongs to a team, **never to a project** (no `--project`): say so when the person wants docs
in one, and link them to its issues. `issues update CORE-11 --docs DOC-4,DOC-5` replaces an issue's
attachments. Exit 4 means a conflict: nothing was overwritten, read `.rumik-conflicts/<KEY>/`.

## 6. Import from Linear (read `rumik guide import` first)

```bash
rumik import linear --from-team ENG --team CORE --include-closed --dry-run   # a whole Linear team
rumik import linear ENG-12 ENG-13 --team CORE --dry-run                      # or named issues
```

It needs `LINEAR_API_KEY` in the environment; never ask for it in chat. `--from-team` leaves
completed and canceled issues out without `--include-closed`. Run the dry run, tell the person what
it says is lost (start of the report, or `summary` with `--json`) and what is never read (Linear
files, cycles, relations, history), and create the missing projects **before** the first real run:
a second run adds nothing and repairs nothing. A real run that loses anything exits 1.

## 7. The Markdown dialect (five rules)

In a description or a document, anything else is refused with its line number and nothing is sent:
fix that line, never work around it. Comments are sent as written, without this check.

1. No raw HTML (`<br>`, `<details>`, comments), footnotes or reference-style links. Write `[text](url)`.
2. Tables are plain GFM: no alignment colons (`:---:`), no row longer than the header.
3. No bold, italic or link around inline code: a code span takes no other mark. Put them side
   by side instead (**Run** then `rumik doctor`), never bold-code or a link whose text is code.
4. Callouts are upper case: `> [!NOTE]`, `[!TIP]`, `[!IMPORTANT]`, `[!WARNING]`, `[!CAUTION]`.
   `[!note]` and `[!INFO]` fail. No table inside a callout.
5. Link issues and docs with backlinks: `[[CORE-11]]`, `[[DOC-3]]`, or `[[CORE-11|label]]`. Lower case
   keys stay plain text. No YAML frontmatter in an issue body (`docs --file` strips it).

## 8. Permissions

- A key has scopes. `read` lists and reads. `drafts:write` makes **private drafts**. `publish`
  writes live, comments included. `lease` lets you start an issue. `rumik whoami` shows yours.
  No `rumik` command uses `structure:write` (labels, teams) or `people:import` yet.
- Exit 3 (auth or permission) is not a retry: say which scope is missing and stop.
- Without `publish`, `issues create` and `docs create` print a changeset id and nothing is live;
  ask the person to publish it (`rumik drafts publish <changesetId>`); never work around the scope.
- Documents and issues reach the server only through `rumik`. Never edit the desktop app's
  Markdown mirror folder or use shortcuts like `npx convex run`: they skip access checks.
- Every write has an operationId, so retrying a command is safe (except `workflow apply`, which is
  idempotent by state). Exit codes: 0 ok, 1 error, 2 bad input, 3 auth or permission, 4 conflict.
  Add `--json` for one parseable JSON value.

## 9. A team's workflow (`rumik guide workflow`)

`rumik workflow show --team CORE --json` and `rumik workflow apply` read and replace a team's
statuses and GitHub rules. Applying needs the `workflow:write` scope on a team the person leads or
administers; run it with `--dry-run` first and ask before you apply.
