# The `rumik` CLI and the MCP server (Layer 8b)

- **Status:** proposed (2026-12-17). The owner approved the hybrid model below in conversation; this page writes it down.
- **Parent:** the Layer 8b row and §7 of the approved [scoped data model spec](2026-12-09-scoped-data-model-design.md) (AC12, AC13, AC24). The transport it calls is built: see [agents](../features/agents.md).
- **Coordinates with:** [docs-bank](../features/docs-bank.md) (the Markdown dialect, the desktop mirror, the three-way merge) and [linear-importer](../features/linear-importer.md) (the two-stage script this CLI will wrap).
- **Built so far:** `POST /agent/v1/issues.activity`, `@rumik/agent-sdk` and, in the next PR of the stack, the `@rumik/cli` core (config, issues, comments, leases, drafts, online documents, the session snapshot). On the stack branch after it, the file checkout (`docs checkout`, `status`, `push`) and `import linear` are built too; the MCP package and the document-conflict loop (`docs push --on-conflict draft`, the proposal review in the Offline 3-way merge screen) are built in the fifth PR. What is built is described in [cli](../features/cli.md) and [mcp](../features/mcp.md); where this page and that one differ, the feature doc is right.

## Summary (one minute)

`rumik` is a command-line client for the `/agent/v1` API, for people and for coding agents that have a shell. It does not add a second server: every command is a call the HTTP transport already offers, through one shared typed client, `@rumik/agent-sdk`. The MCP server is the same client behind a different front.

Documents work like Git. `rumik docs checkout` writes real `.md` files; you or your agent edit them with any tool; `rumik docs status` shows what changed; `rumik docs push` sends each changed file with its own idempotent `operationId`. A manifest remembers which server revision each file came from, and a copy of that base text sits outside the file, so a push into a document someone else changed meets a three-way merge instead of a refusal.

Issues, leases and comments are commands, with a short cache of the workspace's names (statuses, labels, projects) so `--status "In Progress"` works. When an agent starts an issue, the CLI saves a snapshot of it under `.rumik/sessions/`; `rumik issues diff` then says exactly what changed on the issue while the agent worked, which the agent needs before it writes back.

Anyone can import their Linear workspace with `rumik import linear`, through the same API and a key, with no `convex run` and no deployment access.

| #   | Decision                                                                                                                                                   | Why                                                                                                                                      | Reopen when                                                                                          | Lands in                                                      |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| 1   | One typed client, `@rumik/agent-sdk` (MIT), under both the CLI and the MCP server; neither calls `fetch` itself                                            | Ids, retries, Markdown conversion and name resolution are written and tested once; a second front costs a thin layer                     | An MCP host needs a transport the SDK cannot give (a streaming call)                                 | [agents](../features/agents.md)                               |
| 2   | Documents are a Git-style checkout of real `.md` files, not a command per edit                                                                             | An agent edits files with the tools it already has; a person uses an editor. A command per edit would re-teach every agent a mini-editor | Files prove too slow for a very large workspace (then add a partial checkout, never a second format) | `docs/features/cli.md` (new)                                  |
| 3   | A push is per file, with an `operationId` derived from the file's content hash and base revision, so a retry replays                                       | A half-finished push of 40 files must be safe to run again                                                                               | A server-side batch route exists and a per-file call becomes the bottleneck                          | `docs/features/cli.md`                                        |
| 4   | The base snapshot lives in `.rumik/base/<DOC-n>.json`, never in the file's frontmatter                                                                     | Frontmatter is the file's own YAML, and the SDK refuses it on a body write; a hidden base in it would be edited, copied and diffed       | A file must travel alone to another machine and still merge                                          | `docs/features/cli.md`                                        |
| 5   | A push into a changed document runs `mergeDocuments` from `@rumik/domain` locally, and on a clash writes a partial report and pushes nothing for that file | The server merges only into a live editing session; for a quiet doc it answers `CONFLICT` with `currentRev`, and the CLI holds the base  | The server grows a merge route for quiet documents                                                   | `docs/features/cli.md`, [docs-bank](../features/docs-bank.md) |
| 6   | A new `.md` file without an id in its frontmatter creates a new document; a copy of a live document's id is refused                                        | Matches the desktop mirror's classifier (`newDocument`, `unknownBase`), so one mental model covers both folders                          | Never                                                                                                | `docs/features/cli.md`                                        |
| 7   | Issues, leases and comments are plain commands over the routes, plus a cache of the key's context with a 60 s TTL                                          | They are small, structured records; a file would add nothing                                                                             | Teams edit issues in bulk from files                                                                 | `docs/features/cli.md`                                        |
| 8   | `issues start` and `issues get --track` write a Working Session Snapshot to `.rumik/sessions/<KEY>.json`; `issues diff` and `history` read it              | An agent that wrote a description an hour ago must know whether a person changed it since, field by field, before it writes back         | The server offers a per-reader "since last seen" cursor                                              | `docs/features/cli.md`                                        |
| 9   | `rumik import linear` goes through `/agent/v1` with a key; the importer's stage functions move behind new routes                                           | `convex run` needs the deployment owner's CLI login; a user of a hosted workspace has only a key                                         | The importer must run against a deployment the key cannot reach                                      | [linear-importer](../features/linear-importer.md)             |
| 10  | The MCP server is `@rumik/mcp` (built in the fifth PR) and exposes the same operations as tools, not the file checkout                                     | An MCP host has no working directory to check out into; its natural unit is a call                                                       | MCP hosts get a stable file-system capability                                                        | `docs/features/mcp.md` (new)                                  |
| 11  | Config lives in `~/.config/rumik/config.json` (mode 0600), overridden by `RUMIK_URL` and `RUMIK_API_KEY`, with named profiles                              | A key is a secret; the environment wins so CI and agents never write it to disk                                                          | An OS keychain is available on every supported platform                                              | `docs/features/cli.md`                                        |
| 12  | Exit codes: 0 ok, 1 error, 2 validation, 3 auth or permission, 4 conflict; `--json` output is deterministic                                                | A script and an agent branch on the code, and compare output byte for byte                                                               | A fifth class of failure a caller must tell apart                                                    | `docs/features/cli.md`                                        |
| 13  | Distribution as `@rumik/cli` on npm (a Bun-built Node-compatible bundle), `rumik` as its binary                                                            | Agents already run `npx`; a standalone binary can follow without changing the contract                                                   | Users without Node are the majority                                                                  | `docs/features/ci-and-release.md`                             |

## Open questions

1. **Where the local merge's base comes from for a file checked out before this ships.** A checkout made by the desktop mirror has `synced_body_rev` but no base text. Proposal: the CLI treats such a file as `unknownBase` and asks for a fresh checkout. The alternative, fetching the base from `docRevisions`, needs a new read route and only the latest 50 revisions exist.
2. **Whether `docs push` may publish a draft.** A key with only `drafts:write` already makes a private draft; with `publish` it writes live. Proposal: the CLI never raises a draft to live by itself, and prints which of the two it did.
3. **How `import linear` proves ownership of the Linear key, and its cost at scale (the command is built; this stays open).** The key is read on the user's machine and never sent to Rumik, so only converted items cross the wire. The open part is the server cost: an import writes thousands of items, and the 60 writes a minute bucket of a key would take hours. Proposal: an import key class with a larger bucket, minted by an owner or admin. As built, `rumik import linear` writes one issue and its comments per call and honors `Retry-After`, so a team of a few hundred issues takes minutes and thousands take hours; that is the signal to build the bulk routes.
4. **Whether the session snapshot belongs in the repository.** `.rumik/sessions/` holds issue text. Proposal: `rumik init` adds `.rumik/` to `.git/info/exclude`, never to `.gitignore`.

## Out of scope

- The CLI and MCP packages themselves. This PR ships their spec, the one new route they need and the SDK.
- Playbook and skill approval gates, service accounts, saved views, sprints (Layers 5 and 6).
- A file watcher or background daemon: every command runs once and exits.
- Writing the member's desktop mirror folder. The agent rule stands: an agent reaches documents only through `/agent/v1/docs.*` ([agents](../features/agents.md) decision on the mirror).
- Server-side Markdown conversion. `packages/convex-api` imports only `@rumik/markdown/schema`; the SDK converts (AC20).

## What is built, and what is not

| Piece                                                                                                                  | State                  | Where                                                                |
| ---------------------------------------------------------------------------------------------------------------------- | ---------------------- | -------------------------------------------------------------------- |
| `/agent/v1` routes (21 before this PR)                                                                                 | Shipped                | [agents](../features/agents.md)                                      |
| `POST /agent/v1/issues.activity`                                                                                       | Built in this PR       | `packages/convex-api`, `tests/agentIssueActivity.test.ts`            |
| `@rumik/agent-sdk`                                                                                                     | Built in this PR       | `packages/agent-sdk`, contract test `tests/agentSdkContract.test.ts` |
| `@rumik/cli`: config, issues, comments, leases                                                                         | Built in the next PR   | [cli](../features/cli.md), `packages/cli`                            |
| `rumik docs checkout`, `status`, `push`                                                                                | Built in the third PR  | [cli](../features/cli.md)                                            |
| Session snapshot, `issues diff`, `history`                                                                             | Built in the next PR   | [cli](../features/cli.md)                                            |
| `rumik docs list`, `get`, `create`, `update`, `publish`                                                                | Built in the next PR   | [cli](../features/cli.md)                                            |
| `rumik import linear` (through `/agent/v1`, no routes)                                                                 | Built in the third PR  | [cli](../features/cli.md), open question 3                           |
| `rumik skill install`, `skill print`, the Connect the CLI blocks in the web and desktop UI, the first-minute benchmark | Built in the fourth PR | [cli](../features/cli.md), [agents](../features/agents.md)           |
| `@rumik/mcp` (ten tools over `stdio`), the Connect an MCP client block in Settings → Agents                            | Built in the fifth PR  | [mcp](../features/mcp.md), [agents](../features/agents.md)           |
| `publishChangeset` for doc `update` ops, `docs push --on-conflict draft`, the proposal review in the merge screen      | Built in the fifth PR  | [docs-bank](../features/docs-bank.md), [cli](../features/cli.md)     |

## Detail

### The SDK, as built

`@rumik/agent-sdk` exports `RumikClient`, `RumikApiError`, the route manifest `ROUTES`, `exitCodeFor`, the id helpers and the Markdown helpers. What it does is recorded in [agents](../features/agents.md) (the SDK bullet and its decisions); the points the CLI relies on are these.

- Every write method returns the `operationId` it used, so a CLI can print it and a later run can pass the same one to replay.
- `RumikApiError.code` is one of the server's codes, or `NETWORK` when no answer came. `origin` tells a server refusal from a local check, and `exitCodeFor(error)` maps it to the exit code below, so the CLI has no second table.
- A name that does not resolve fails before any request with `reason: "unknown_name"` and the list of valid names in `options`; an ambiguous one lists ids. The CLI prints the list.
- `ROUTES` is compared with the server's `AGENT_ROUTES` by a test, so a route added on the server fails CI until the SDK follows.

### Config and authentication

| Source                                   | Wins over          | Notes                                                                                  |
| ---------------------------------------- | ------------------ | -------------------------------------------------------------------------------------- |
| `--profile <name>` and `RUMIK_PROFILE`   | the file's default | Names a profile in the config file                                                     |
| `RUMIK_URL`, `RUMIK_API_KEY`             | the file           | For CI and agents; nothing is written to disk                                          |
| `~/.config/rumik/config.json`, mode 0600 | built-in defaults  | `{ "default": "work", "profiles": { "work": { "url": "...", "apiKey": "rmk_..." } } }` |

The CLI refuses to read a config file that other users can read (mode wider than 0600) and says how to fix it. `rumik login` stores a pasted key; `rumik whoami` calls `agent.whoami` and prints the agent, the delegating member, the scopes and the teams, so a person can check which key a shell holds. The URL is the Convex site (`https://<deployment>.convex.site`); the SDK refuses plain `http:` except for localhost and a key that is not `rmk_` plus 43 characters.

### Exit codes and `--json`

| Code | Meaning            | Server codes                                                                                             |
| ---- | ------------------ | -------------------------------------------------------------------------------------------------------- |
| 0    | Done               |                                                                                                          |
| 1    | Error              | `NOT_FOUND`, `RATE_LIMITED`, `INTERNAL`, `NETWORK`, and anything unmapped                                |
| 2    | Validation         | `VALIDATION`, and every local check (bad key, unsupported Markdown, unknown name)                        |
| 3    | Auth or permission | `UNAUTHENTICATED`, `MEMBER_REVOKED`, `FORBIDDEN`, `ACCESS_LOST`, `TRIAL_LIMIT_REACHED`, `QUOTA_EXCEEDED` |
| 4    | Conflict           | `CONFLICT`, `LAST_OWNER`, `ALREADY_MEMBER`                                                               |

`--json` prints one JSON value on stdout and nothing else (progress and warnings go to stderr). Object keys are sorted, arrays keep the server's order, timestamps stay as the numbers the server sent, and nothing is pretty-printed, so two runs on the same state compare equal. An error under `--json` is `{ "error": <RumikApiError.toJSON()> }` on stdout with the exit code set.

### Documents: checkout, status, push

```
rumik docs checkout [--team RMK | --scope ws] [DOC-3 ...]   # write files, manifest and bases
rumik docs status                                            # unchanged, modified, conflicted, new
rumik docs push [PATH ...]                                    # send each changed file
rumik docs pull [PATH ...]                                    # fast-forward unmodified files
```

**As built:** the commands are `docs checkout <dir> [--team KEY] [--doc DOC-KEY]`, `docs status <dir>` and `docs push <dir> [--team KEY] [--dry-run]`; there is no `docs pull` (check out again), no `--scope` and no per-path push. A checkout folder holds the files, `.rumik-checkout.json` (the manifest) and `.rumik-base/<KEY>.md` (the text each file was written from, as Markdown rather than a JSON snapshot); the conflict flow writes `.rumik-conflicts/<KEY>/`. The manifest fields are `docId`, `key`, `scopeKey`, `teamKey`, `path`, `baseBodyRev` and `baseHash`. Where this section and [cli](../features/cli.md) differ, the feature doc is right.

| Field of a manifest entry | Meaning                                        |
| ------------------------- | ---------------------------------------------- |
| `docKey`, `docId`         | The document the file stands for               |
| `path`                    | Relative path, from the title and folder       |
| `baseBodyRev`             | The server revision the file was written from  |
| `contentHash`             | Hash of the normalized Markdown at that moment |

A file is `modified` when its normalized content hash differs from `contentHash`, which is the same test the desktop mirror uses (`classifyMirrorScan`). The CLI reuses the classifier's vocabulary: `unchanged`, `edit`, `conflict`, `newDocument`, `unknownBase`, `deleted`, `importError`.

**Push, one file at a time.**

1. Parse the file with the SDK. An unsupported construct stops that file with its line and construct; the others continue. YAML frontmatter is stripped from what is sent, and only `title` is applied (the mirror's rule: `id`, `key`, owner and icon are never applied).
2. `docs.update` with `baseBodyRev` from the manifest and `operationId` derived from the file's content hash and base revision, so the same file at the same base replays.
3. On `merged: true` or a new `bodyRev`: write the new base and manifest entry.
4. On `CONFLICT` with a stale revision (no `MERGE_CONFLICT`): read the current document, run `mergeDocuments(base, mine, theirs)`. A clean merge is pushed against the new head, and the merged text replaces the file. A clash writes a **partial report**: the document key, the blocks that merged, the blocks in conflict with all three versions, and the path of a `<name>.conflict.md` holding both sides. Nothing is pushed for that file and the exit code is 4.
5. On `CONFLICT` with `MERGE_CONFLICT` (the live-session merge the server ran): the same report, because the server already tried.

A push never aborts on the first conflict: it reports every file, then exits with the highest-priority code (4 over 2 over 1). A file with no id is created with `docs.create` (draft unless the key has `publish`) and its manifest entry is written from the answer, so a second push does not create it again.

### Issues, leases and comments

```
rumik issues list --team RMK [--status-category started] [--text ...] [--all]
rumik issues get RMK-12 [--md | --json] [--comments] [--track]
rumik issues create --team RMK --title ... [--status ...] [--labels a,b] [--spec DOC-3] [--body-file f.md] [--comments-file c.json]
rumik issues update RMK-12 [--title ...] [--status ...] [--spec DOC-3 | --clear-spec] [--body-file f.md] [--base-rev N] [--force]
rumik issues start RMK-12 [--ttl 30]      # claims the lease, writes the snapshot, prints the branch
rumik issues diff RMK-12 | issues history RMK-12 [--since-rev N] [--limit N]
rumik leases renew|release RMK-12
rumik comments list|add RMK-12
rumik drafts publish <changesetId>
```

Names resolve through the SDK's cached context. `issues start` generates the lease token, keeps it in `.rumik/sessions/<KEY>.json` (mode 0600), and `leases renew` and `leases release` read it from there, so an agent does not carry it between commands.

### The Working Session Snapshot

`.rumik/sessions/<KEY>.json` holds, as of the moment the session began: the issue's fields, its description as Markdown with `bodyRev`, the comment ids with their authors and times, the highest activity `rev` seen, and the lease (token, expiry, branch).

- `rumik issues diff RMK-12` reads the issue again and prints what changed since the snapshot, field by field: the changed fields, a description diff when `bodyRev` moved, and the comments added or edited by someone other than this agent.
- `rumik issues history RMK-12` prints `issues.activity` with `sinceRev` set to the snapshot's revision, newest first, with who and what. `truncated: true` means more than the `limit` happened; the CLI says so and shows how to page by lowering `sinceRev`.
- `issues update --body-file` without `--base-rev` takes it from the snapshot, so an agent that edits a stale description meets `CONFLICT` with `currentRev` instead of overwriting a person's change.
- `leases release` deletes the snapshot after the lease is released (`--keep-snapshot` keeps it). A snapshot whose lease expired is kept, and `issues diff` reports the lease as expired, because its diff is still useful.

### `rumik import linear`

```
rumik import linear <ISSUE>... --team CORE [--dry-run]
rumik import linear --from-team ENG --team CORE [--include-closed] [--dry-run]
```

**As built**, the command needs no new routes: it reads Linear on the user's machine with `LINEAR_API_KEY` and writes each issue with `issues.create` and each comment with `comments.create`, with ids derived from the Linear ids so a second run replays the first. The paragraph below is the alternative the first design chose for bulk migrations (open question 3); it is not built.

The existing importer has two stages, `prepareBundle` (reads Linear) and `uploadBundle` (writes Rumik). `prepare` stays on the user's machine with their `LINEAR_API_KEY`. `upload` today calls `bunx convex run linearImport:importBatch`, which needs the deployment owner's login. To serve any user, the upload stage calls two new `/agent/v1` routes instead (`import.describe` and `import.batch`, a `publish`-scoped pair that reuse `linearImport:describeTarget` and `importBatch`'s model functions and keep the `linearImportMap` idempotency). Batches stay at 25 items; with the byte cap now the 64 KiB request body rather than a command line, large items split the way they already do. The write-rate question is open question 3.

### MCP

`@rumik/mcp` registers one tool per SDK operation that suits a call (`issues_list`, `issues_get`, `issues_activity`, `issues_start`, `issues_update`, `comments_add`, `docs_get`, `docs_update`, ...), with the SDK's `Rumik-Client: mcp` header. It has no checkout: a document is read with `docs_get` (Markdown) and written with `docs_update` (Markdown plus the revision read). Because the SDK does the conversion and the name resolution, the MCP package stays small, and a self-correcting error (the list of valid names) reaches the model as the tool result.

### The Markdown dialect, as the CLI shows it

The CLI adds no dialect: `@rumik/markdown`'s ([docs-bank](../features/docs-bank.md)). Two rules matter to the person at the keyboard. An unsupported construct names its 1-based line and its kind (`html`, `footnoteDefinition`, `tableAlign`, `callout:INFO`, `orderedTaskList`, ...) and the CLI prints that line with a caret; nothing is sent for that file. And a body write refuses leading YAML frontmatter (`reason: "frontmatter"`), because the server stores only the body.

### Testing

- The SDK has unit tests with a fake `fetch` (retries, `Retry-After`, ids, resolution, errors) and a contract test in `convex-api` that compares its manifest with `AGENT_ROUTES` and runs it through `t.fetch`.
- The CLI will test command parsing and output against the SDK with a fake transport, the checkout and push flows against a temporary directory, and one end-to-end run against `convex-test` the way the contract test does.
- Invariants kept: no `ctx.auth` in the transport (AC6), `AGENT_ROUTES` equals `http.getRoutes()` (AC7), no Markdown conversion under `convex/` (AC20), and `scripts/check-mit-boundary.ts`.

### Risks

- **A key on disk.** The config file holds a secret. Mitigation: mode 0600 enforced on read, the environment wins, and the key never prints (`rumik whoami` shows the prefix).
- **An agent overwrites a person's edit.** Mitigation: every document write carries `baseBodyRev`, every description write carries `baseRev`, and the snapshot gives the base without the agent having to remember it.
- **A rate limit on a large push.** 60 writes a minute per key. A push of 200 files takes about four minutes; the SDK waits on `Retry-After` and the CLI shows progress on stderr.
