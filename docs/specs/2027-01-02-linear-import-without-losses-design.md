# Linear import without losses, and a CLI that explains itself

Status: approved by the owner on 2027-01-02. Nothing here is built yet.

## Why

We ran `rumik import linear --from-team <KEY> --include-closed --dry-run` with `rumik-cli` 0.6.0 on our
own Linear team. It planned all 241 issues with no error, and would still have lost data on most of them.
An agent then told the owner that some of it could not be avoided, because neither the CLI nor its skill
said what was possible. Both are our defects: the import should bring everything by default, and the CLI
should tell an agent what it can do.

Owner's direction (2027-01-02): the import is automatic; people who are not members yet are kept and
matched later; labels and projects are created; the CLI ships its own documentation, as Convex does.

## What failed, and why

Measured on 241 issues and 135 comments. "Possible today" means with the released server.

| What was lost                 | How much                      | Cause                                                                                                              | Possible today                                                                            |
| ----------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------- |
| The target team               | the whole run waits on it     | No `/agent/v1` route creates a team; `createTeam` refuses an agent                                                 | No, a member creates it in the app                                                        |
| Labels                        | 465 assignments, 14 labels    | The importer only matches existing names. `createLabel` refuses an agent, and there is no `labels.create` route    | No, a member creates them in the app                                                      |
| Projects                      | 101 issues, 12 projects       | `projects.create` exists and the importer does not call it                                                         | Yes, one `rumik projects create` per project                                              |
| Assignees                     | 59 issues, 1 person           | `issues.create` accepts `assigneeMemberId`, but no route lists members, and a person who is not a member has no id | Only for the person behind the key: `whoami` returns their id. The CLI has no flag for it |
| Description formatting        | 6 issues                      | One refused construct turns the **whole** description into plain text                                              | Only by editing the text in Linear                                                        |
| Start date                    | 1 issue                       | It started after its due date; the server wants start before due                                                   | Dropped with a warning                                                                    |
| A second Linear team          | 15 issues                     | The connector saw the team and the personal key did not. Likely a key limited to one team; not confirmed           | Yes, with a key that reaches every team                                                   |
| Links between imported issues | 103 issues name another issue | Old keys and Linear URLs stay as they are, although the run knows each new key                                     | No                                                                                        |

The six descriptions come down to two constructs, which the report does not name: `toDocument` catches
the error and drops its `line` and `construct`.

- **Five are `html`.** Four are prose placeholders such as `"from <date>"` read as an HTML tag; one is a
  `<!-- marker -->` comment. A prototype that escapes the placeholders and removes comments converted all five.
- **One is `taskListMixed`:** plain bullets followed by checkboxes, which Markdown reads as one list. The
  prototype did not fix it; it needs the list split in two.

### A second run does not repair the first

The skill says the import is "safe to run twice". It does not duplicate, but it does not repair either: ids
derive from the Linear ids, so `createIssue` finds the earlier operation and returns it without reading the
new labels, project or assignee. The report still says `created`. **Until this is fixed, labels and projects
must exist before the first real run.**

## Proposal

### 1. One command that brings everything

```bash
rumik import linear --from-team ENG --team LEG --create-team "Linear Legacy" --dry-run --plan import.json
rumik import linear --from-team ENG --team LEG --create-team "Linear Legacy" --plan import.json
```

- The dry run writes a plan: every team, status, label, project and person, each marked `create`, `use` or
  `skip`. A person or an agent edits that file and the real run obeys it. This is where a renamed project is
  mapped ("Admin Kit (working name)" to "Admin Kit"); the CLI suggests close names and never merges on its own.
- A real run that would create something without that plan writes nothing, prints the list and exits 2.
- Missing labels (with their color), projects and statuses are created by default. `--no-create` keeps
  today's behavior.
- The dry run checks everything the real run needs: scopes, the issue cap, body sizes, and every conversion.
- Exit 0 means nothing was lost. A run that loses something lists it and says which command fixes it.

### 2. People who are not members yet

Keep who they were, instead of dropping it, and only with consent. Two server-only tables: `importedIssues` holds
the source, external id, URL and original date; `importedPeople` holds the name and email of an unmatched assignee.

**Consent is enforced by the server.** An agent can edit a local file or pass a flag, so neither counts as a yes. Storing
people needs the key scope `people:import`, off by default, which only a signed-in person can tick when they mint the
key, beside a notice that says what is kept, why, where, for how long and how to delete it. The dry run shows the same
notice, and a run with unmatched people and no decision writes nothing. Saying no still imports every issue.

```bash
rumik import people --team LEG            # who is unmatched, how many issues each, suggested member
rumik import people --team LEG --apply    # assign the certain matches
```

- **A verified email equal to the member's is certain** and can be applied alone. **A name is only a suggestion**:
  two people can share one, and a wrong match gives someone another person's work. An agent may propose it; a
  person confirms it in the plan.
- **The person behind both keys is the simplest case.** When the Linear key's own user is the assignee, the CLI can offer
  the Rumik key's person as the match, even when the emails differ. It needs no server change.
- Run the command again when someone joins; nothing is assigned in the background. It only fills an issue that still has no assignee.
- An email is personal data: it is never on the sync feed or in a description, an agent sees name and count
  only, and account export and deletion cover it.

### 3. Repair the Markdown, one block at a time

The strict dialect stays for authors. Only the import repairs, before converting:

| Construct                                  | Repair                                                        |
| ------------------------------------------ | ------------------------------------------------------------- |
| `<date>`, `Promise<User>` in prose         | Escape it, so the text reads the same                         |
| HTML comment                               | Remove it and count it                                        |
| `<br>`, `<kbd>`, `<img>`, `<details>`      | Line break, inline code, image, heading plus its content      |
| Bold or linked inline code                 | Put the mark next to the code; a link keeps its URL           |
| Checkboxes and bullets in one list         | Split into two lists, in the same order                       |
| Table alignment, extra cells               | Drop the alignment; add empty header cells                    |
| Footnotes, reference links                 | Write them inline                                             |
| `[!note]`, `[!INFO]`, a table in a callout | Upper case; `NOTE`; move the table below                      |
| Anything else                              | Keep **that block** as a code block; the rest stays formatted |

The report names the issue, line, construct and repair.

### 4. A run that repairs

Report `existing` instead of `created` for a replay. `--repair` fills what an earlier run left empty (labels,
project, assignee, links) and never changes a field a person edited afterwards.

### 5. The CLI carries its own documentation

Convex ships `docs/` inside its package, and `convex dev` keeps a block in `AGENTS.md` that says what to read
first. `rumik` is usually installed globally, so a `node_modules` path would not be found from a repository.
A command works everywhere and always matches the installed version. Today `rumik guide` is one page and `rumik link`
writes only `rumik.json`; this extends both:

- **`rumik guide <topic>`** prints a short document shipped in the package: `import`, `issues`, `docs`,
  `markdown`, `workflow`, `permissions`, `errors`. `rumik guide` lists them.
- **Every error and warning carries its next step**, in text and in `--json`: `next` (a command) and `guide`
  (a topic). Example: `Label "Bug" does not exist` gives `next: "rumik labels create ..."`.
- **`rumik capabilities --json`** lists what this key can do, what needs another scope, and what only a
  person can do in the app. An agent checks it before it says "impossible".
- **`SKILL.md` becomes an index** that points at those topics. `rumik link --agents-md` writes the same pointer
  as a managed block in `AGENTS.md`, only when asked.
- **A test fails when a command or flag is in no topic.** It would have caught a gap we found today: the skill's
  import section never mentions `--from-team` or `--include-closed`, nor what the import leaves out.

## Edge cases

"Seen" came from our data, "Ran" from a made-up case run through the current converter or mapper, "Read" from the
code only. "Design" has no current behavior to check.

| Case                                                  | Today                                                                                                      | Evidence | Wanted                                                            |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- | -------- | ----------------------------------------------------------------- |
| The Linear key reaches only some teams                | "Linear has no team with key X"                                                                            | Seen     | Add that the key may be limited, and where to change it           |
| Import first, create labels later, run again          | Nothing changes, report says `created`                                                                     | Read     | `existing`, and `--repair`                                        |
| `Bug` in Linear, `bug` in Rumik                       | Matched                                                                                                    | Ran      | Keep                                                              |
| `Bugs` in Linear, `bug` in Rumik                      | Left off                                                                                                   | Ran      | Suggest it in the plan                                            |
| A label id the reference does not hold                | Dropped with **no warning**                                                                                | Ran      | Warn                                                              |
| Label groups                                          | The group is lost, its labels are flat                                                                     | Read     | Offer `group: label` names in the plan                            |
| More than 25 labels on an issue                       | The server refuses the issue                                                                               | Read     | Found by the dry run                                              |
| Status `QA`, no such status in Rumik                  | First started status, with **no warning**                                                                  | Ran      | Create it, or show the mapping                                    |
| `Triage` or `Duplicate` state types                   | The team's default status, so a duplicate is open again                                                    | Ran      | `Duplicate` to canceled; `Triage` asked in the plan               |
| Two projects with one name                            | The server answers `ambiguous_name`                                                                        | Read     | The plan asks which one                                           |
| Half-point estimates (0.5)                            | Dropped with a warning                                                                                     | Ran      | The plan offers rounding or a scale                               |
| Two people with one name, or a changed email          | Not handled                                                                                                | Design   | Never applied alone; shown with issue counts                      |
| The assignee left the company, or is a bot            | Not handled                                                                                                | Design   | Kept as the original assignee; never invited                      |
| A member exists and is not in the target team         | Not handled                                                                                                | Design   | Say so; an import never changes team membership                   |
| Near the issue cap (500 on trial workspaces)          | Fails partway through                                                                                      | Read     | Stop at the cap and say how to continue; agents cannot read caps  |
| A sub-issue whose parent is in another team or closed | The link is dropped with a warning                                                                         | Read     | Linked when the parent arrives, through `--repair`                |
| Parents that form a cycle                             | Does not hang; one link is dropped                                                                         | Ran      | Keep                                                              |
| A key with no `publish` scope                         | Drafts with no comments; a description over 64 KiB is refused                                              | Read     | The dry run says so first                                         |
| The run is stopped, or the key expires                | Running it again continues                                                                                 | Read     | Keep, and print where it stopped                                  |
| An issue edited in Rumik, then `--repair`             | Not handled                                                                                                | Design   | Edited fields are never touched                                   |
| An imported issue deleted in Rumik, then a second run | The replay reports it as `created`                                                                         | Read     | Report `deleted in Rumik`; do not bring it back                   |
| Files hosted by Linear                                | The link stays, and needs a Linear login to open                                                           | Read     | Count them; copying files is a later project                      |
| Comments                                              | Posted by the agent, with author and date as text. An assigned or mentioned member is notified of each one | Read     | Assign after the comments, so nobody is notified once per comment |
| One person, different emails in Linear and Rumik      | Not handled                                                                                                | Design   | `import people` lets a person confirm it once                     |

## Decisions

1. **An agent may create labels and teams with the opt-in scope `structure:write`**, off by default. It never deletes,
   renames, invites or changes roles. The person behind the key must be an admin for teams, or lead that team for labels,
   when the call runs. A key limited to some teams cannot create one. _Accepted risk:_ an agent misled by a prompt could
   add unwanted labels or teams. _Rejected:_ a page where a person approves each plan (no longer automatic).
2. **Emails of people who are not members are kept only with consent**, on the server, until matched or 12 months.
   _Rejected:_ a yes in the plan file alone, because an agent could write it.
3. **The import creates what is missing by default**, after showing the list.

## Backlog

One stack, server first, because an older server refuses arguments it does not know.

| #   | Step                                                                                            | Done when                                                                       |
| --- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| 1   | `structure:write`, `labels.create`, `teams.create`; a replay is reported                        | A key without the scope is refused; a test covers each limit in decision 1      |
| 2   | `people:import`, origins and people on the server                                               | Nothing is stored without the scope; no response, feed or export holds an email |
| 3   | `guide <topic>`, `capabilities`, next steps in errors, the skill as an index, the coverage test | Every command and flag is in a topic                                            |
| 4   | Markdown repairs                                                                                | The six descriptions convert, and every construct in section 3 has a fixture    |
| 5   | Honest reports: construct and line, silent losses, `existing`, the limited-key hint             | Every "no warning" row above has a test that expects one                        |
| 6   | The plan file, and creating what is missing                                                     | Editing one mapping changes the run; no plan, nothing created                   |
| 7   | `import people`, `--repair`, links between imported issues                                      | A name alone never assigns; an edited field survives a repair                   |

## Validation

Import our own team into an empty test team. Compare counts per status, label, project, assignee and comment with
Linear, and expect no unexplained difference. Run it again and expect no write. Delete one label from ten issues
in a copy, run `--repair`, and expect only the issues nobody edited to change.
