# CLI destination: an agent always writes to the right workspace

Status: proposed. Nothing here is implemented.

## Summary

One machine can hold keys for several Rumik servers: Rumik Cloud, a personal server and a company's
server. The caller of the CLI is always an agent, so a wrong destination must be impossible to miss:
the CLI works out the destination from the repository, checks it before any request, and when it
cannot be sure it stops with an error that says exactly what to run next.

Today a stored profile never sends its key to another server, because it holds its URL and key
together. The gap is choosing the wrong profile. With CLI 0.3.1 and two local fake servers that both
have a team `CORE`, in a repository linked to server B and with A as the default profile:

| Command                     | Today                                    | With this design |
| --------------------------- | ---------------------------------------- | ---------------- |
| `issues create`             | Refused: the key is of another workspace | Goes to B        |
| `issues create --team CORE` | **Created in A, no warning**             | Goes to B        |
| `issues update CORE-11`     | **Written to A, no warning**             | Goes to B        |
| `comments add CORE-11`      | **Written to A, no warning**             | Goes to B        |

## Decisions

| #   | Decision                                                                                                                         | Why                                                                                                                                                                    | Reopen when                                         | Lands in |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- | -------- |
| 1   | The workspace id in `rumik.json` selects the stored profile. The file still holds no URL, key or profile name.                   | The repository knows where its work belongs; the default profile does not. The URL comes only from the user's own config, so a cloned repository cannot collect a key. | One repository regularly serves several workspaces  | `cli.md` |
| 2   | One resolver, used by `creds()`, decides and checks the destination for every command.                                           | Checks placed per command are how `--team` and issue keys escaped the current one.                                                                                     | A command must talk to two workspaces in one run    | `cli.md` |
| 3   | `--workspace <slug or id>` is how an agent names another destination.                                                            | It states where the work goes and means the same on every machine. A profile name is a local nickname an agent can only guess.                                         | Slugs stop being readable                           | `cli.md` |
| 4   | In a linked repository, a `--profile` or environment key of another workspace is refused. Only `--workspace` can leave the link. | An agent retries with whatever flag removes the error. Naming the destination is the one override that cannot be done by accident.                                     | People need a profile override in scripts           | `cli.md` |
| 5   | With no link and keys for several workspaces, the default profile no longer decides, for reads as well as writes.                | An agent that reads `CORE-11` from the wrong server implements the wrong task.                                                                                         | The extra flag proves to cost more than it prevents | `cli.md` |
| 6   | Errors name the candidates and never resend by themselves.                                                                       | Guessing a destination is the failure this design removes.                                                                                                             | Never                                               | `cli.md` |
| 7   | Every result of a write names its workspace, in text and in `--json`.                                                            | The agent can report the destination, and a person can check it.                                                                                                       | Never                                               | `cli.md` |
| 8   | A docs checkout records its workspace id.                                                                                        | `docs push` runs later, possibly from another folder or with another default.                                                                                          | Never                                               | `cli.md` |
| 9   | `RUMIK_URL=cloud` means Rumik Cloud. A key alone in the environment stays an error.                                              | Nobody copies the Convex URL, and the destination is still stated.                                                                                                     | A key format encodes its server                     | `cli.md` |

Decision 4 replaces the recorded rule that an explicit `--team` skips the workspace check. `--team`
still ignores the link's `project` and `queue`. The signals recorded for the `rumik.json` decisions
are not met; the reason to change is the gap shown above.

## Open questions

None blocks the work. Decision 5 is stricter than the version discussed first, where the default
profile still served reads.

## Out of scope

- A browser login (`rumik auth login` with a code approved in the web app).
- A key format that encodes its server.
- `rumik-mcp`, which is frozen.
- Searching an issue key across servers.

## How the destination is chosen

The first source that applies selects the credentials:

1. `--profile <name>`.
2. `RUMIK_URL` and `RUMIK_API_KEY`, both set. One alone is an error, as today.
3. `--workspace <slug or id>`: the stored profile of that workspace.
4. The docs checkout's workspace, for `docs status` and `docs push`.
5. The workspace in `rumik.json`.
6. `RUMIK_PROFILE`, a choice made for the whole shell or container.
7. The stored profile, when all profiles belong to one workspace (the default one if there are several).
8. Otherwise: error `destination_required`.

Then the selected credentials are checked before the command's first request:

- With `--workspace`, they must belong to that workspace.
- Without it, they must belong to the checkout's workspace, or else the link's.

`whoami`, `context`, `doctor`, `link` and `auth *` are how an agent finds its way, so step 8 does not
stop them: they use the default profile and list every workspace available. `link` still needs
`--workspace` when several exist, because it decides where later work goes.

```mermaid
flowchart TD
  A[Agent runs a command] --> B{Destination known?<br/>flag, checkout, rumik.json}
  B -- yes --> C[Select the profile of that workspace]
  B -- no --> D{Keys for one workspace only?}
  D -- yes --> C
  D -- no --> E[Stop: list the candidates]
  C --> F{Key belongs to the destination?}
  F -- yes --> G[Send, and print the workspace]
  F -- no --> H[Stop: nothing was sent]
```

### The link is optional, and binding when it exists

`rumik.json` is never required. Without one:

| Situation                                        | Result                                                                                                          |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Stored keys for one workspace                    | Works with no extra flag                                                                                        |
| A container with `RUMIK_URL` and `RUMIK_API_KEY` | Works: the key already names the destination                                                                    |
| Stored keys for several workspaces               | `--workspace <slug>` (or `RUMIK_PROFILE` for the whole shell); otherwise the CLI stops and lists the candidates |

`issues create` and the other team commands still need `--team` without a link, as today.

## Stored profiles

`auth login` already calls `agent.whoami`. It now also stores the answer:

```json
{
  "default": "personal",
  "profiles": {
    "personal": { "url": "https://a.example", "apiKey": "rmk_...", "workspaceId": "...", "workspace": "server-a" },
    "company": { "url": "https://b.example", "apiKey": "rmk_...", "workspaceId": "...", "workspace": "server-b" }
  }
}
```

- `auth login` without `--profile` names the profile after the workspace slug when the name `default`
  is taken by another workspace. If the slug is also taken by another server or workspace id, login
  stores nothing and asks for `--profile`. A login never replaces the key of another workspace unless
  `--profile` names that profile.
- A profile from an older CLI, or one saved with `--no-verify`, has no workspace. The CLI asks that
  profile's own server once, when it needs to know, and saves the answer. If the server does not
  answer, the profile is never selected by workspace and the error names it.
- A slug can be renamed. Matching a link uses the id; each `whoami` refreshes the slug.
- Two profiles of the same workspace on the same server: the default one wins, else the CLI asks for
  `--profile`.
- Two profiles with the same workspace id on different servers: always ask for `--profile`. A server
  can claim any id, so the id alone must not choose between servers.

Credentials from the environment have no stored workspace. They are checked through the existing
`whoami` cache (60 seconds), which adds at most one request.

## What the agent sees

An error is one JSON object under `--json`, with a stable `reason` and the candidates:

```json
{
  "error": {
    "code": "VALIDATION",
    "reason": "destination_required",
    "message": "This machine has keys for 2 workspaces and this folder is not linked to one.",
    "candidates": [{ "workspace": "server-b", "teams": ["TEAM1", "TEAM2"] }],
    "hint": "Repeat with --workspace server-b. If you do not know which one the person means, ask."
  }
}
```

| `reason`               | When                                                                    | Exit |
| ---------------------- | ----------------------------------------------------------------------- | ---- |
| `destination_required` | Several workspaces and nothing names one                                | 2    |
| `unknown_workspace`    | `--workspace` matches no stored profile                                 | 2    |
| `ambiguous_workspace`  | Several profiles match and none can be preferred                        | 2    |
| `team_elsewhere`       | The team is not in this workspace but is in another one on this machine | 2    |
| `link_workspace`       | The key is of another workspace than the link (exists today)            | 3    |
| `no_profile_for_link`  | The link's workspace has no stored profile                              | 3    |

- When `--team` is given, `candidates` holds only the workspaces that have that team. To find out, the
  CLI calls `whoami` on each stored profile, each key to its own server, only on this error path and
  with a short timeout.
- `link_workspace` does not suggest `--workspace`. It says the repository belongs to another
  workspace, and to leave it only if the person named that other workspace.
- `no_profile_for_link` gives the login command and says that a person must mint the key.

A successful write prints `Created TEAM1-1 in server-b.` and adds
`"workspace": { "id", "slug" }` to its JSON.

The bundled skill gets these rules:

1. In a repository with `rumik.json`, pass neither `--workspace` nor `--profile`.
2. Outside one, take the workspace from what the person said. If they did not say, ask.
3. Never try workspaces one after another until a command works.
4. Report the workspace printed by each write.

## Accepted risk

`rumik.json` can arrive in a pull request, so its `workspaceId` is untrusted input. An agent that
works on that branch reads it before anything is merged.

- **An invented id, or one of someone else's workspace:** no stored profile matches, so the CLI stops
  and sends nothing.
- **The id of another workspace the same person holds a key for:** the agent writes there, and reads
  from there. This is the worst case: content of one workspace shows up in another, or the agent reads
  private content and repeats it in the branch or the pull request, where an attacker can see it.
- **The key:** it never leaves its own server, because the URL comes from the user's config.

No extra protection is added. Whoever controls the branch can also change the instructions and scripts
the agent runs, which is worse than a changed id. The printed workspace and the diff of `rumik.json`
make the change visible. Reopen if a real case appears; the next step would be to confirm a changed
link once per machine.

## Delivery

Two stacked pull requests, released as a minor version because decisions 4 and 5 refuse commands that
run today.

1. **Destination:** the resolver, stored workspaces, the docs checkout's workspace, `--workspace`,
   `RUMIK_URL=cloud`, the errors, the workspace in results, and `cli.md`. It closes the whole gap and
   can ship alone.
2. **Agent surface:** the skill and `guide`, the workspace list in `context` and `doctor`, the README,
   and the deletion of this spec.

The protocol becomes permanent documentation with the code, not before it, so the docs never describe
behavior the CLI does not have:

- `docs/features/cli.md`: how the destination is chosen, the link rules, the accepted risk and the
  decisions above.
- `packages/cli/README.md`: several servers on one machine, and the container setup.
- `packages/cli/skills/rumik/SKILL.md`: the four rules for agents.

A checkout made by an older CLI has no workspace id. It follows the other rules, and the next
successful `docs push` or `docs checkout` records it.

## Acceptance

Tests run against two fake servers that share the team key `CORE`, and assert which server received
each request.

1. In a repository linked to B with A as default, every command that sends a request reaches only B,
   with and without `--team`. The test walks the command table, so a new command is covered or fails.
2. In the same repository, `--profile a` and an environment key of A are refused, and neither server
   receives the command's request. `--workspace server-a` reaches A.
3. With no link and two workspaces, reads and writes stop with `destination_required`. With one
   workspace nothing changes.
4. `--team TEAM1` with A selected answers `team_elsewhere` with B as the candidate, and sends no write.
5. No key ever reaches a server other than its own, error paths included.
6. A config file from 0.3.1 keeps working, and gains its workspaces on first need.
7. `docs push` from a checkout of B reaches B whatever the default is.
