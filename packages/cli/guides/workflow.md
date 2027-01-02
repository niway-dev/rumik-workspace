# rumik guide workflow

A team's statuses and GitHub rules as one document. Applying needs the `workflow:write` scope, and
the person behind the key must lead that team or administer the workspace.

```bash
rumik workflow show --team CORE --json > workflow.json
rumik workflow apply --team CORE --file workflow.json --dry-run
rumik workflow apply --team CORE --file workflow.json
rumik workflow apply --team CORE --preset agentic --dry-run
```

- Edit `workflow.json`: statuses by name and category, rules by `on`, `moveTo`, `repo`, `branch`.
  Pass `--file -` to read it from standard input.
- Missing statuses are added and `renameFrom` renames one. No status is ever deleted.
- When `rules` is present it replaces the team's rules.
- `--dry-run` lists the changes and writes nothing. `agentic` is the only `--preset`.
- Ask the person before you apply: it changes how the whole team works.
