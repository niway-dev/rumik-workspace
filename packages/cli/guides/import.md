# rumik guide import

Copies Linear issues and their comments into one Rumik team. Linear is only read. Rumik is written
through your key, so its scopes and write limit apply (a large team takes minutes).

Set `LINEAR_API_KEY` to a Linear personal API key in the environment. It is never stored or sent to
Rumik; never ask for it in chat. A key limited to some Linear teams may not see the others.

## Commands

```bash
rumik import linear ENG-12 ENG-13 --team CORE --dry-run
rumik import linear ENG-12 ENG-13 --team CORE
rumik import linear --from-team ENG --team CORE --dry-run
rumik import linear --from-team ENG --team CORE --include-closed --dry-run
```

- Name the issues, or take a whole Linear team with `--from-team`. Not both.
- `--from-team` leaves completed and canceled issues out unless you add `--include-closed`.
- `--team` is the Rumik team that receives them. It is always required, also in a linked repository.
- `--dry-run` reads Linear, prints what would be written and writes nothing. Run it first and read
  every warning.

## Reading the report

The report starts with what is lost or changed, counted by kind, then one line per issue.

- `--json` has `lossless`, `summary` (`code`, `count`, `issues`) and, on each issue, `warnings`
  (`code`, `message`, `field`, `next`, `guide`) and `repairs` (`line`, `construct`, `action`).
- A dry run lists the scopes the real run needs and the key lacks (`missingScopes`).
- `result` is `created`, `existing` (an earlier run wrote it; nothing changed), `deleted` (an
  earlier run wrote it and it was deleted in Rumik; it stays deleted), `draft`, `failed`,
  `not_written`, or `created_or_existing` from a server that does not say which.

## Before the first real run

The first run decides what an issue gets. A second run adds nothing and **does not repair** an issue
that already exists: it reports it as `existing` and `lossless: false`, because it did not check it.
So settle the warnings first:

1. The Rumik team must exist. A person creates it in the app.
2. Missing labels: a person creates them in the app. Names are matched ignoring case.
3. Missing projects: ask the person, then `rumik projects create --team CORE --name "Atlas"`.
4. Dry run again until the warnings left are ones the person accepts. Tell them what is left out.

## What is copied

Title, description (ending with a link to the Linear issue), status (same name, else the first status
of the same kind), priority, labels and project (matched by name), whole-number estimate, due date,
the day work started, the parent when both issues are part of the run, and every comment with its
author and date written in its text.

A description is repaired where Rumik's Markdown is stricter than Linear's (`rumik guide markdown`),
one block at a time: a `<placeholder>` stays as text, a few HTML tags become Markdown, and bullets
mixed with checkboxes become separate bullet and task lists. A block that cannot be repaired arrives as a code block with
its original text, with a warning. Footnotes and reference links are written inline up to a size
limit; past it they stay as written, their definitions in a code block, also with a warning.
Every change is listed with its line.

## What is left out

- Assignees: every imported issue arrives unassigned, with a warning.
- Label groups: the label is kept under its own name, with a warning.
- Files hosted by Linear: the links stay and need a Linear login to open.
- Labels and projects with no match in Rumik.
- Cycles, relations between issues, history and reactions are not read.
- HTML comments in a description are removed, with a warning.
- A link or image whose URL is not `http`, `https`, `mailto` or relative keeps only its text, with a
  warning.
- An estimate that is not a whole number, a start date after the due date, and a sub-issue link
  whose parent is not part of the run are dropped, each with a warning.

## When it does not finish

A key without the `publish` scope makes private drafts and posts no comments; the server refuses a
draft whose description is over 64 KiB, and the dry run marks those.

## Exit codes

- 0: nothing was lost, or a dry run with no failure.
- 1: an issue or a comment failed, or a real run lost or changed something (`lossless: false`). After
  a failure, run the same command again: it continues without duplicating. A loss stays lost.
- 3: a permission problem, or a workspace cap. At a cap the run stops at once and says how many
  issues were written; a person frees room, then the same command continues.
