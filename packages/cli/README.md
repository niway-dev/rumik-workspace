# rumik-cli

Command-line client (`rumik`) for [Rumik](https://github.com/niway-dev/rumik-workspace) — manage issues, comments, leases, drafts, Markdown docs, and Linear imports from the terminal or coding agents.

Built first for coding agents with a shell (Claude Code, Codex, Cursor, and scripts) and clean enough for humans:

- **Markdown in and out:** never hand-author ProseMirror JSON; `rumik` validates and converts locally with line-level diagnostics.
- **Zero prompts, zero ANSI, deterministic `--json`:** safe in headless shells and CI.
- **Working Session Snapshot:** `issues start` claims a server lease and tracks `.rumik/sessions/<workspace id>/<KEY>.json`, so `issues diff` and `issues history` show what teammates changed while you worked.
- **Git-style local docs:** `docs checkout` / `status` / `push` lets agents read and edit real `.md` files with three-way merge protection and optional draft proposals (`--on-conflict draft`, `--draft`).
- **Bundled agent skill:** `rumik skill install` teaches your coding agent the full CLI workflow in one command.

## Install

Requires Node.js `>= 20` or Bun.

```bash
bun add -g rumik-cli
# or
npm install -g rumik-cli
```

## Quick start

1. In Rumik, open **Settings → Agents → Mint key** to create an `rmk_...` key (shown once).
2. Connect the CLI and verify your setup:

```bash
rumik auth login --key rmk_...
rumik doctor
rumik context
```

For CI or ephemeral agent shells without writing `~/.config/rumik/config.json`:

```bash
export RUMIK_URL=https://your-rumik-site.convex.site
export RUMIK_API_KEY=rmk_...
rumik doctor
```

Every command goes to one workspace. The CLI chooses the destination first, then a key for it.

Destination (first match wins):

1. `--workspace <slug or id>` names a workspace explicitly.
2. The workspace in the repository's `rumik.json`.
3. The workspace recorded in a docs checkout, for `docs push` and `docs checkout` into it.
4. Otherwise none: nothing names a workspace.

Key (first match wins):

1. `--profile <name>` uses that stored profile and ignores the environment.
2. Both `RUMIK_URL` and `RUMIK_API_KEY` set use the environment (`RUMIK_URL=cloud` means Rumik Cloud). A single leftover `RUMIK_URL` or `RUMIK_API_KEY` is an error (exit `3`): set the missing variable or unset the other.
3. With a destination, the stored profile of that workspace; `RUMIK_PROFILE` only breaks a tie between several profiles of it.
4. Without a destination, `RUMIK_PROFILE`, then the stored profile when every stored profile is one workspace on one server (the default one if there are several).
5. Otherwise the command stops with `destination_required` and lists the candidate workspaces (with `--team`, only those that have the team). `--workspace`, `--profile`, an environment key or `RUMIK_PROFILE` names the one to use.

A `--profile` or environment key of another workspace is refused before any request, and so is a docs checkout pushed to another workspace. The CLI never skips an environment key to use a stored profile; unset `RUMIK_URL` and `RUMIK_API_KEY` to use one.

With `--key`, login uses Rumik Cloud by default. If `RUMIK_URL` or the destination profile names another server, confirm the destination with `--url`. For another server, run `rumik auth login --url https://your-rumik-site.convex.site --key rmk_...`. Without either flag, login requires both environment variables.

Teach your coding agent the CLI (Claude Code, Codex, Cursor, or `.agents/skills`):

```bash
rumik skill install
```

The CLI carries its own documentation, which always matches the installed version:

```bash
rumik guide                  # a short reference
rumik guide import           # also: issues, docs, markdown, workflow, permissions, errors
rumik capabilities           # what this key can do, what needs a scope, what only a person can do
```

Every error names the topic to read and, when there is one, the command to run next (`next` and
`guide` under `--json`).

### Link a repository to a team

```bash
rumik link --team CORE --queue "Ready for Agent work"   # writes rumik.json at the Git root
rumik link --agents-md                                  # also writes a short block in AGENTS.md
```

Commit `rumik.json`: it names the workspace and the team and holds no secret. In that repository
`issues list`, `issues create`, `issues next`, `projects list`, `projects create`, `docs create` and `workflow show` then need no `--team`,
and `rumik issues next --start` takes the next issue of the queue. A key of another workspace is
refused before anything is sent. `docs publish`, `workflow apply` and `import linear` still ask for
`--team`.

### Several servers on one machine

Log in once per server, one stored profile each:

```bash
rumik auth login --url https://your-rumik-site.convex.site --key rmk_... --profile personal
rumik auth login --url https://company-rumik.convex.site --key rmk_... --profile company
```

In a repository, link it to its workspace once:

```bash
rumik link --workspace server-a --team CORE
```

That writes `rumik.json` with the workspace, so every command in the repository reaches it with no flag, and a `--profile` or environment key of another workspace is refused before anything is sent. To send one command to another workspace without changing the link, pass `--workspace server-b`. Outside a linked repository, when the machine has keys for several workspaces, name the one you mean with `--workspace <slug>` or `RUMIK_PROFILE`; otherwise the CLI stops with `destination_required` and lists the candidates. `rumik auth status` lists the workspaces stored on this machine.

### In a container

Neither the web app nor the desktop app is needed on that machine, but a person must first mint the key in the web app (**Settings → Agents → Mint key**). For Rumik Cloud, set both variables — a key alone is an error:

```bash
export RUMIK_URL=cloud
export RUMIK_API_KEY=rmk_...
rumik doctor
```

For a self-hosted server, set `RUMIK_URL` to your own site URL instead of `cloud`, for example `https://your-rumik-site.convex.site`.

## Common workflows

### Issues and sessions

```bash
rumik issues list --team CORE --status-category unstarted
rumik issues start CORE-11              # claims lease, saves its session, prints issue & comments
rumik issues get CORE-11 --comments     # the same content without claiming it
rumik issues diff CORE-11               # shows teammate edits since you started
rumik issues history CORE-11            # chronological activity log
rumik issues finish CORE-11 --status "In Review" --comment "Implemented in the linked PR."
                                        # updates, comments, releases the lease; exit 4 if people changed it
```

### Projects

```bash
rumik projects list --team CORE
rumik projects create --team CORE --name "Trip Planner"    # needs the publish scope
rumik issues create --team CORE --title "Places first" --project "Trip Planner"
```

`--project` takes a project that exists: an unknown name writes nothing and exits 2. Creating a name
the team or the workspace already has returns that project and creates nothing. Documents belong to a
team, not to a project, so `docs create` has no `--project`.

### Online docs and Git-style docs checkout

```bash
# Single document
rumik docs get DOC-3 --md
rumik docs create --team CORE --title "Login design" --file design.md --spec-for CORE-11

# An issue's documents: one spec (read first) and up to 20 attachments
rumik issues update CORE-11 --spec DOC-3 --docs DOC-4,DOC-5

# Local Markdown checkout (edit with your normal tools, then push)
rumik docs checkout ./docs --team CORE
rumik docs status ./docs
rumik docs push ./docs --dry-run
rumik docs push ./docs --on-conflict draft
```

### Import from Linear

```bash
LINEAR_API_KEY=lin_api_... rumik import linear ENG-12 ENG-13 --team CORE --dry-run
LINEAR_API_KEY=lin_api_... rumik import linear ENG-12 ENG-13 --team CORE
```

Use `--from-team ENG` for a whole Linear team, with `--include-closed` for completed and canceled
issues too. Running the same import again does not duplicate anything, and does not repair an issue
it already wrote: read `rumik guide import` before the first real run. The report says what is lost
or changed; a real run that loses anything exits 1. `LINEAR_API_KEY` stays local and
is never stored or sent to Rumik.

## Exit codes

| Code | Meaning                                                                       |
| ---- | ----------------------------------------------------------------------------- |
| `0`  | Success                                                                       |
| `1`  | Runtime / network / not-found / rate-limit error, or a lossy Linear import    |
| `2`  | Validation or usage error (includes valid options or offending Markdown line) |
| `3`  | Authentication, missing credentials, or permission (`FORBIDDEN`) error        |
| `4`  | Conflict (stale revision, active lease, or merge conflict)                    |

## Using an MCP client without a shell?

See [`rumik-mcp`](https://www.npmjs.com/package/rumik-mcp) for the official stdio Model Context Protocol server over the same `/agent/v1` API.

## License

MIT — [niway-dev/rumik-workspace](https://github.com/niway-dev/rumik-workspace)
