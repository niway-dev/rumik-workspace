# rumik guide permissions

```bash
rumik capabilities --json
rumik whoami
rumik doctor
```

Run `rumik capabilities` before you tell a person something cannot be done. It lists what this key
can do, which scope each other action needs, and what only a person can do in the app.

## Scopes

- `read` lists and reads. `drafts:write` makes **private drafts**. `publish` writes live, comments
  included. `lease` starts issues. `workflow:write` changes a team's statuses and rules.
- `structure:write` (create labels and teams) and `people:import` (keep the name and email of people
  from an imported tool) are off unless a person ticks them. No `rumik` command uses either yet: a
  person creates labels and teams in the app.
- A person picks the scopes when they mint the key: Settings, then Agents, then Mint key.
- Without `publish`, `issues create` and `docs create` make private drafts; a person publishes them.
- The key never does more than the person behind it: their role and teams are checked on each call.
- Exit 3 is not a retry: say which scope or access is missing and stop. Never work around it with
  the desktop mirror, `npx convex run` or the HTTP API.

## Keys and profiles

The person runs the login themselves. Never ask for a key in chat, print it, log it or commit it.

```bash
rumik auth login --key rmk_...
rumik auth login --url <site URL> --key rmk_... --profile company --default
rumik auth login --url <site URL> --key rmk_... --no-verify
rumik auth status
rumik auth logout --profile company
```

Or set both `RUMIK_URL` and `RUMIK_API_KEY` (`RUMIK_URL=cloud` means Rumik Cloud).

## Which workspace

`rumik.json` names it. `--workspace <slug>` names another, and `--profile <name>` picks a stored key.
In a linked repository pass neither. Outside one, ask which workspace the person means; never try
them one after another. Report the workspace each write prints.

## The agent skill

```bash
rumik skill install --target claude
rumik skill install --path .claude/skills --force
rumik skill print
```
