# rumik-cli

Command-line client (`rumik`) for [Rumik](https://github.com/niway-dev/rumik-workspace) — manage issues, comments, leases, drafts, Markdown docs, and Linear imports from the terminal or coding agents.

Built first for coding agents with a shell (Claude Code, Codex, Cursor, and scripts) and clean enough for humans:

- **Markdown in and out:** never hand-author ProseMirror JSON; `rumik` validates and converts locally with line-level diagnostics.
- **Zero prompts, zero ANSI, deterministic `--json`:** safe in headless shells and CI.
- **Working Session Snapshot:** `issues start` claims a server lease and tracks `.rumik/sessions/<KEY>.json`, so `issues diff` and `issues history` show what teammates changed while you worked.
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

Credential sources are all or nothing (each provides both URL and key; first match wins):

1. `--profile <name>` uses that stored profile and ignores the environment.
2. Both `RUMIK_URL` and `RUMIK_API_KEY` set use the environment (winning over `RUMIK_PROFILE` and the stored default).
3. A single leftover `RUMIK_URL` or `RUMIK_API_KEY` is now an error (exit `3`) rather than falling through to a profile — set the missing variable, unset the leftover one, or pass `--profile <name>`.
4. With neither variable set, `RUMIK_PROFILE` selects a stored profile, otherwise the stored default profile is used.

With `--key`, login uses Rumik Cloud by default. If `RUMIK_URL` or the destination profile names another server, confirm the destination with `--url`. For another server, run `rumik auth login --url https://your-rumik-site.convex.site --key rmk_...`. Without either flag, login requires both environment variables.

Teach your coding agent the CLI (Claude Code, Codex, Cursor, or `.agents/skills`):

```bash
rumik skill install
```

### Link a repository to a team

```bash
rumik link --team CORE --queue "Ready for Agent work"   # writes rumik.json at the Git root
```

Commit `rumik.json`: it names the workspace and the team and holds no secret. In that repository
`issues list`, `issues create`, `issues next`, `docs create` and `workflow show` then need no `--team`,
and `rumik issues next --start` takes the next issue of the queue. A key of another workspace is
refused before anything is sent. `docs publish`, `workflow apply` and `import linear` still ask for
`--team`.

## Common workflows

### Issues and sessions

```bash
rumik issues list --team CORE --status-category unstarted
rumik issues start CORE-11              # claims lease, saves .rumik/sessions/CORE-11.json, prints issue & comments
rumik issues get CORE-11 --comments     # the same content without claiming it
rumik issues diff CORE-11               # shows teammate edits since you started
rumik issues history CORE-11            # chronological activity log
rumik issues finish CORE-11 --status "In Review" --comment "Implemented in the linked PR."
                                        # updates, comments, releases the lease; exit 4 if people changed it
```

### Online docs and Git-style docs checkout

```bash
# Single document
rumik docs get DOC-3 --md
rumik docs create --team CORE --title "Login design" --file design.md --spec-for CORE-11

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

Re-running the same import is idempotent and replays safely. `LINEAR_API_KEY` stays local and is never stored or sent to Rumik.

## Exit codes

| Code | Meaning                                                                       |
| ---- | ----------------------------------------------------------------------------- |
| `0`  | Success                                                                       |
| `1`  | Runtime / network / not-found / rate-limit error                              |
| `2`  | Validation or usage error (includes valid options or offending Markdown line) |
| `3`  | Authentication, missing credentials, or permission (`FORBIDDEN`) error        |
| `4`  | Conflict (stale revision, active lease, or merge conflict)                    |

## Using an MCP client without a shell?

See [`rumik-mcp`](https://www.npmjs.com/package/rumik-mcp) for the official stdio Model Context Protocol server over the same `/agent/v1` API.

## License

MIT — [niway-dev/rumik-workspace](https://github.com/niway-dev/rumik-workspace)
