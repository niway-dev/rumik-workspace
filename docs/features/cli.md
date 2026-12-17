---
title: The rumik CLI
description: The rumik command line over /agent/v1 for people and coding agents, its config and auth, exit codes and --json, issue commands, the Working Session Snapshot and online documents
lastVerified: 2026-12-17
paths:
  - packages/cli/src
  - packages/cli/tests
  - packages/cli/package.json
---

## What it does

`rumik` (`@rumik/cli`, MIT) is a command-line client for the `/agent/v1` API, built first for coding agents that have a shell and usable by people. It adds no server: every command is a call of the typed `@rumik/agent-sdk` client (see [agents](agents.md)). It never prompts, never draws a spinner, prints no ANSI, and with `--json` prints exactly one deterministic JSON value on stdout (keys sorted at every depth), with warnings and notes on stderr.

What is built:

- **Setup and orientation:** `auth login | status | logout`, `whoami`, `context`, `doctor` (URL, key shape, connection, scopes, expiry, context) and `guide` (about 400 tokens: the workflow, real commands and the five rules of Rumik's Markdown dialect). Every command has a `--help` with one runnable example.
- **Issues:** `issues list | get | create | update | start | diff | history`, `comments list | add`, `leases renew | release`, `drafts publish`. Names (`--status "In Review"`, `--labels bug,API`, `--project`, `--team core`) resolve through the SDK's cached context; descriptions go in and out as Markdown, never ProseMirror JSON.
- **Online documents:** `docs list | get | create | update | publish`; `docs create --spec-for CORE-11` creates the document and links it as the issue's `specDocKey`.
- **The Working Session Snapshot:** `issues start` (or `issues get --track`) writes `.rumik/sessions/<KEY>.json`; `issues diff` and `issues history` read it.

_Not built yet:_ `docs checkout`, `status` and `push` (the Git-style file mirror), `import linear` and `@rumik/mcp`; all are in `docs/specs/2026-12-17-rumik-cli-design.md`. Until the SDK is published, the binary runs from the workspace with `bun run rumik -- <args>` in `packages/cli` (the built `dist/bin.mjs` imports the SDK through its source export, which Node cannot load).

## How it works

- **One process, injected world:** `run(argv, runtime)` never throws and returns the exit code. The `Runtime` holds the environment, the working directory, stdout and stderr writers, stdin, a clock and (in tests) `fetch`. `src/bin.ts` wires the real process; the tests wire a temporary home and an in-memory server.
- **Commands are a table:** each `Command` has a path, summary, usage, one example, option specs (parsed strictly by `node:util.parseArgs`, no third-party parser) and a `run`. `--help`, the group help and `guide` are generated from or checked against the table.
- **Config:** `~/.config/rumik/config.json` (or `$XDG_CONFIG_HOME/rumik/`), directory 0700, file 0600, written through a temporary file and a rename. `RUMIK_URL`, `RUMIK_API_KEY` and `RUMIK_PROFILE` win over the file. A file readable by others is refused (exit 3) with the `chmod 600` fix. The context cache is `$XDG_CACHE_HOME/rumik/context-<hash of URL and key>.json` (default `~/.cache/rumik/`), mode 0600, with the SDK's 60-second lifetime; the hash keeps two keys from sharing an answer, and `context --refresh` skips it.
- **The snapshot:** `.rumik/sessions/<KEY>.json` (mode 0600, sorted keys) is looked up from the working directory upward and sits next to the first `.rumik/` or `.git` found. It holds the immutable start state (`startedAt`, `startRev`, `startBodyRev`, `startFields`, `startDescriptionMd`, `lastCommentId`, `branchName`, `leaseToken`) and a mutable `synced` baseline. `issues diff` fetches the issue, its comments and `issues.activity(sinceRev = synced.rev)`, and prints changed fields with actor and time, a line diff of the description and new comments by someone else. The CLI's own writes move `synced` (`update`, `comments add`), so they never come back as someone else's changes; `diff --accept` moves it on demand. A write moves `synced.rev` but not `synced.activityFrom`, the revision activity is read from, and the diff drops this agent's own entries: that way a person's edit that a `--force` write went over is still reported with its author. `issues start` writes a minimal snapshot (the lease token and what `start` returned) right after the claim and then replaces it with the full one, so a failed read-back never loses the token; it refuses a symbolic link in place of `.rumik` or `.rumik/sessions` before it claims anything. Every secret file (config, cache, snapshot) is created by `writePrivateFile`: a new 0600 file renamed over the target, so a symlink at the target is replaced, not followed.
- **Writes protect the reader:** `issues update` compares the live `rev` and `bodyRev` with the snapshot's `synced` values before it writes and refuses with `CONFLICT` (exit 4) when they moved; `--force` writes anyway. A description is always written against a `baseRev` (the snapshot's, else the current one, with a note on stderr), so a stale edit meets the server's `CONFLICT` with `currentRev`.
- **Drafts:** a key without the `publish` scope writes private drafts. `issues create` and `docs create` then print the changeset and how to publish it; follow-up steps that need a published object (`--comments-file`, `--spec-for`) are skipped with a note instead of failing.
- **Self-correcting errors:** `--team` or `--status` missing, empty or unknown is a validation error that lists the valid values from the key's context. Every error prints `error [CODE]: message` and a `hint:` line on stderr, or `{ "error": { code, message, ..., hint } }` on stdout under `--json`.

## Contracts

- **Exit codes:** 0 ok; 1 error (`NOT_FOUND`, `RATE_LIMITED`, `INTERNAL`, `NETWORK`); 2 validation (`VALIDATION` and every local check: bad flag, bad key shape, unsupported Markdown with its line, unknown name); 3 auth or permission (`UNAUTHENTICATED`, `FORBIDDEN`, quota and access codes, a missing or too-open config); 4 conflict (`CONFLICT`, including a stale snapshot). The mapping is the SDK's `exitCodeFor`.
- **Output:** `--json` is byte-identical for the same state; human output never carries ANSI because no color is ever emitted. The key is never printed (a 12-character prefix at most).
- **Enforced by:** `packages/cli/tests/*.test.ts` run every command through `run()` against `tests/fakeServer.ts`, an in-memory `/agent/v1` that applies the SDK's own route-to-scope table, `baseRev` conflicts, leases and drafts: `auth`, `orientation` (including that `guide` only names real commands), `issues`, `work` (comments, leases, drafts), `docs`, `errors` (exit codes, error shapes, `--help` of every command and that each example's flags exist) and `units`. The fake mirrors the server's behavior by hand; the SDK's contract test (`tests/agentSdkContract.test.ts` in convex-api) is what ties the routes to the real server.

## Decisions

- **Config in `~/.config/rumik/config.json` (0600), environment first, named profiles:** a key is a secret, and CI and agents set `RUMIK_URL` and `RUMIK_API_KEY` and write nothing to disk. A file readable by others is refused rather than warned about. _Rejected:_ an OS keychain (not on every platform an agent runs on). _Reopen when:_ a keychain is available everywhere the CLI runs.
- **Exit codes 0 to 4 and one JSON value per `--json` call, errors included:** a script branches on the code and compares bytes; an agent parses the error object for `options`, `field` and `currentRev`. _Rejected:_ a code per server error (callers cannot branch on 20 values). _Reopen when:_ a fifth failure class must be told apart.
- **No third-party CLI framework, no prompts, no color:** `util.parseArgs` covers the flags, and an agent must never block on a question or parse an escape code. _Rejected:_ commander, yargs, an interactive `init` (a prompt hangs a headless run). _Reopen when:_ nested subcommands outgrow a table.
- **The snapshot keeps the start state immutable and a separate `synced` baseline:** `startRev` and `startDescriptionMd` answer "what did I begin with", while `synced` lets the CLI's own writes pass without being reported as other people's. _Rejected:_ one baseline (the agent's own update would show up in its next diff). _Reopen when:_ the server offers a per-reader "since last seen" cursor.
- **`issues update` refuses a stale snapshot unless `--force`:** an agent that wrote an hour ago must see what a person changed first; the refusal costs one `issues diff`. _Rejected:_ warning only (an agent does not read warnings before it writes). _Reopen when:_ the server can merge description edits for issues the way it does for live documents.
- **Secret files are created as new 0600 files and renamed into place, and a symlinked session folder is refused:** `writeFileSync` on an existing path follows a link and keeps the old mode, so a pre-planted link in a repository could redirect the lease token. _Rejected:_ `chmod` after the write (the secret is readable in between). _Reopen when:_ the CLI stores secrets in an OS keychain.
- **The snapshot is found from the working directory upward and lives next to `.rumik/` or `.git`:** an agent that `cd`s into a subfolder still finds its session. _Reopen when:_ sessions need to be shared between checkouts.
- **A draft result skips what needs a published object, with a note:** a private draft has no key to comment on or link as a spec, so `--comments-file` and `--spec-for` print the exact follow-up command instead of failing. _Reopen when:_ a changeset can carry comments and links.
- **`docs create --spec-for` links after creating, and keeps the document if linking fails:** the two calls cannot be one transaction (the issue route and the doc route are separate), so a failed link says how to retry it. _Reopen when:_ `docs.create` accepts an issue key.
- **The workspace runs the binary through Bun (`bun run rumik`):** every workspace package exports its TypeScript source, which Node cannot import without extensions; the published package maps its exports to `dist` (`publishConfig`). _Reopen when:_ the CLI bundles the SDK.

## Gotchas

- **`dist/bin.mjs` only runs from an npm install:** inside the workspace it imports `@rumik/agent-sdk` through the source export and Node answers `ERR_MODULE_NOT_FOUND`. Use `bun run rumik -- <args>`.
- **The fake server is hand-written:** it applies scopes from the SDK's `ROUTES`, but its handlers are a simplified copy of the server's. A route that changes shape needs a change in `tests/fakeServer.ts` too.
- **`--body` and `--body-file` are exclusive, and `-` reads stdin:** nothing else reads stdin, so a command never waits for input unless the caller asked for it.
