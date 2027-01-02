---
title: The Rumik MCP server
description: The rumik-mcp stdio server over @rumik/agent-sdk, its ten task-shaped tools, Markdown in and out, the revision a write needs, document proposals, and the Settings → Agents setup block
lastVerified: 2026-12-31
paths:
  - packages/mcp/src
  - packages/mcp/tests
  - packages/mcp/package.json
  - packages/web-ui/src/components/rumik/settings/agents/connect-blocks.tsx
---

## What it does

**Status: frozen since 2026-12-31.** `rumik-mcp` 0.1.1 stays on npm and keeps working, but the package is out of the Bun workspace: nothing installs, builds, type-checks, tests or releases it, and changes made after 0.1.1 are not published. The source stays in `packages/mcp`, still linted and formatted. See the first bullet of [Decisions](#decisions) for the reason and how to unfreeze it.

`rumik-mcp` (MIT, binary `rumik-mcp`) is a Model Context Protocol server for agents that have no shell, or whose host prefers tools to a command line. It adds no backend: every tool is a call of the typed `@rumik/agent-sdk` client, sent with `Rumik-Client: mcp` (see [agents](agents.md)), so the key's scopes, teams and rate limit apply as for any agent. It speaks over `stdio` and reads `RUMIK_URL` (the Rumik site) and `RUMIK_API_KEY` (a key from Settings → Agents) from its environment; it writes nothing to disk.

Ten tools, named for the task and not for the route:

| Tool                   | Does                                                                                                   | Needs scope                 |
| ---------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------- |
| `rumik_context`        | Who the key is, its scopes, and every team's statuses, labels and projects                             | read                        |
| `rumik_issues_list`    | Issues by team and status category, with a cursor                                                      | read                        |
| `rumik_issue_get`      | One issue as Markdown: fields, description, comments, lease and the revision a description write needs | read                        |
| `rumik_issue_write`    | Creates an issue or updates one; links a spec with `specDocKey` and other documents with `docKeys`     | `drafts:write` or `publish` |
| `rumik_issue_start`    | Claims a lease, moves the issue to started, returns the branch name and the lease token                | `lease`                     |
| `rumik_issue_activity` | What changed on an issue since a revision                                                              | read                        |
| `rumik_comment_add`    | Adds a comment                                                                                         | `drafts:write` or `publish` |
| `rumik_doc_get`        | One document as Markdown with its body revision                                                        | read                        |
| `rumik_doc_write`      | `create`, `update` or `publish` a document; can park a change as a proposal                            | `drafts:write` or `publish` |
| `rumik_lease`          | Renews or releases a lease held by the key                                                             | `lease`                     |

Everything an agent sends or reads is Markdown and readable keys (`CORE-11`, `DOC-3`, status and label names): never ProseMirror JSON, never an internal id. A person sets the server up in Settings → Agents, in the closed "Connect an MCP client" section beside the CLI one: a `claude mcp add rumik ...` command and an `mcp.json` entry, both with the placeholder `rmk_...`, and the same two filled with the key in the mint dialog (the only place a key is shown).

## How it works

- **A table of tools, a thin server.** `src/tools.ts` holds one entry per tool (name, title, description, a zod input shape, a `readOnly` flag and a `run(client, args)`); `src/server.ts` registers each with `McpServer.registerTool`, sets the `readOnlyHint` and `openWorldHint` annotations and a short `instructions` text, and `src/bin.ts` connects the `stdio` transport. `createServer(client)` takes a client, so the tests connect it to an in-memory transport.
- **Output is rendered Markdown.** `src/render.ts` turns SDK results into text an agent reads once: `contextMarkdown`, `issueListMarkdown`, `issueMarkdown`, `activityMarkdown`, `docMarkdown`, `leaseMarkdown`. A read prints the revision a later write must pass (`Description revision: N`, `Body revision: N`).
- **Errors are results, not protocol errors.** `runTool` turns a `RumikApiError` into `{ isError: true }` with `errorMarkdown`: the code, the message, the valid values for an unknown name (`Valid values: Backlog, In Progress`), `Current revision: N` for a stale write, and the Markdown line that was refused. The agent corrects itself in the next call.
- **A publish-mode document saves the edit as a proposal.** When `docs.update` answers `FORBIDDEN` with `reason: "PUBLISH_MODE"`, `rumik_doc_write` parks the change, properties included, with no `onConflict` needed, and says so. `rumik_doc_get` shows the mode.
- **A write names the revision it was read at.** `rumik_issue_write` needs `descriptionBaseRev` to change a description, and `rumik_doc_write` needs `baseBodyRev` to change a body, so a stale write meets the server's `CONFLICT` instead of overwriting a newer edit. A missing revision is a local error that says which tool to read with first.
- **A document change can become a proposal.** `rumik_doc_write` with `onConflict: "propose"` retries a `CONFLICT` as a proposal, and `propose: true` skips the attempt: both go through `client.drafts.proposeDocUpdate`, so the change reaches the member as a changeset (`source: mcp`) to review in the Offline 3-way merge screen (see [docs-bank](docs-bank.md)). A key without `drafts:write` gets the `FORBIDDEN` error as usual.
- **Credentials come from the environment.** `clientFromEnv(env)` needs `RUMIK_URL` and `RUMIK_API_KEY` and fails with a message that says where to get each. The key is never printed or logged; diagnostics go to stderr, because stdout belongs to the protocol.

## Contracts

- **Tool names are `rumik_` plus a snake-case task**, ten of them, each with a description long enough to say when to call it. A test fails when the list changes without the docs.
- **No tool returns ProseMirror JSON or an internal id.**
- **Enforced by:** `packages/mcp/tests/tools.test.ts` (the list and its annotations, the header, the Markdown output of reads, create and update with names resolved, the revision rules, the proposal path through `drafts.create`, errors as results) and `tests/env.test.ts`, both over an in-memory MCP transport and a fake `/agent/v1` (these two do not run while frozen); `packages/web-ui/src/components/rumik/settings/agents/agents-view.test.tsx` (the setup blocks and that a stored key never appears); `scripts/check-license-boundary.ts`.

## Decisions

- **Frozen, not deleted:** an agent with a shell is better served by the [CLI](cli.md), and a local `stdio` server does not reach the hosts without one (claude.ai, ChatGPT), which need a hosted HTTP server with OAuth. Until then its releases are not worth their upkeep: each one is a release pull request and a full run of every check. The time saved on each `verify` is small, about 2 s without cache (build 1.07 s, tests 0.94 s, types 0.20 s). The freeze is [the pull request that took it out of the build and releases](https://github.com/niway-dev/rumik-workspace/pull/467): `"!packages/mcp"` in the root `workspaces` plus its removal from `publish-npm.yml`, `release-please-cli-config.json`, `.release-please-cli-manifest.json` and `scripts/check-npm-pack.ts`; reverting that commit unfreezes it, and the package must then be built and tested against the current `@rumik/agent-sdk`, because nothing checks it meanwhile. Check `SECURITY.md` and the UI again when unfreezing it. _Rejected:_ deleting the package (the tools and their tests are the base of a hosted server), and only skipping its release (it would still be built and tested on every `verify`). _Reopen when:_ users without a shell ask for Rumik, or 0.1.1 needs a security fix.
- **Ten task-shaped tools, not one tool per route:** an agent picks a tool by what it wants to do, and a host that lists every tool in the prompt pays for each one. The SDK already does the conversion and the name resolution, so a tool is a few lines. _Rejected:_ a tool per `/agent/v1` route (around thirty, most of them plumbing) and a single `rumik` tool with an `action` argument (the model loses the schema per action). _Reopen when:_ a task needs a tool of its own, or a host cannot show ten tools.
- **No file checkout in MCP:** a host has no working directory to hold `.md` files, so a document is read with `rumik_doc_get` and written with `rumik_doc_write`. _Rejected:_ exposing `docs checkout` as tools. _Reopen when:_ MCP hosts offer a workspace folder.
- **A body or description write needs the revision it was read at:** an agent that "just writes" overwrites a person. The tool refuses locally, naming the read tool, instead of passing `baseRev` through as optional. _Rejected:_ defaulting to the current revision (silently the last writer wins). _Reopen when:_ never.
- **A conflict can become a proposal, never an overwrite:** `onConflict: "propose"` and `propose: true` park the change for a person to merge. The default is to report the conflict. _Rejected:_ merging on the agent's behalf (a person must decide a real conflict). _Reopen when:_ proposals pile up faster than people review them.
- **`stdio` only, credentials in the environment:** every MCP host can launch a process with an environment, and the server itself never takes the key on its command line or from a file. (The setup block does put it in the `claude mcp add --env` command and in `mcp.json`, which the person pastes once; those can reach shell history or a config file.) _Rejected:_ HTTP transport (needs hosting, auth and an origin, and the key travels only in `Authorization: Bearer`) and a config file (a second place for a secret). _Reopen when:_ a hosted MCP endpoint is wanted.
- **The SDK is the only dependency on Rumik:** the package imports `@rumik/agent-sdk` and the MCP SDK, nothing from `convex/`, so it stays MIT and cannot reach a route the key could not. `@modelcontextprotocol/sdk` is pinned exactly. _Rejected:_ calling `fetch` in the package. _Reopen when:_ the MCP SDK breaks its API in a minor release.

- **A publish-mode refusal becomes a proposal on its own:** only a person publishes such a document (see [docs-bank](docs-bank.md#decisions)), so there is no other way for the edit to arrive. _Rejected:_ returning the error and asking for `propose: true` (one more round that can only end the same way). _Reopen when:_ the server lets an agent publish such a document.

## Gotchas

- **The source is ahead of npm:** the `rumik-mcp` 0.2.0 release was [closed unpublished](https://github.com/niway-dev/rumik-workspace/pull/312) with the freeze. `packages/mcp` has `docKeys` and linked documents in `rumik_issue_get` (added while frozen: never built, type-checked or tested), publish-mode documents, the pagination fixes and the built `exports` fix, and a new build would bundle the timeout hardening of `@rumik/agent-sdk`; people on 0.1.1 have none of them.
- **The UI still offers the frozen server:** the onboarding setup snippet starts on MCP, and Settings → Agents keeps "Connect an MCP client" and the MCP tab of the mint dialog. `npx -y rumik-mcp` installs 0.1.1. Moving new members to the CLI is tracked in [the issue about offering the CLI instead](https://github.com/niway-dev/rumik-workspace/issues/470).
- **Packaging and release (when not frozen):** `bun run build` in `packages/mcp` bundles internal `@rumik/*` packages and pure-JS runtime deps into a self-contained `dist/bin.mjs` (Node 20+ and Bun) for `npx -y rumik-mcp` (see [ci-and-release](ci-and-release.md)); inside the workspace it also runs via `bun run rumik-mcp`.
- **`claude mcp add` needs the `--` before the command**, or its own flags swallow `-y`.
- **A changed tool list needs the docs and the Settings text to change with it:** the Settings blurb says "ten tools".
- **A retried proposal lands in the same changeset:** its changeset id and operation id derive from the document, the base revision, the body and the metadata. After a member rejects it, the same call replays into the discarded changeset and still answers "proposed"; change the text to propose again.
- **stdout is the protocol:** any `console.log` in the package corrupts the stream; use stderr.
