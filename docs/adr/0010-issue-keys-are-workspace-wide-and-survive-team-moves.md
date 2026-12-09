# ADR-0010: Issue Keys Are Workspace-Wide and Survive Team Moves

- **Status:** proposed (2026-12-09). Not implemented. Amends the [logical IDs ADR](0001-logical-ids-and-operation-model.md), which indexes human keys "per workspace/project".
- **Decides:** What an issue's human key is made of, and what happens to it when the issue moves to another team.

## Context

The logical IDs ADR already separates the stable logical id from the human key and says the key is
a display alias, never a foreign key. It did not have teams, so it did not say whether a key
belongs to a team.

The [v5 design](../design/v5/README.md) shows keys as `RMK-<n>` for every team (Dev, Design,
Marketing). It names spec files after them (`RMK-11-tiered-sync.md`) and links documents to issues
with `[[RMK-N]]`. Moving an issue between teams is a required case.

Linear uses a key per team and gives a moved issue a new key, with the old one redirecting
([Linear's page on moving issues](https://linear.app/docs/move-to-new-team), read through a search
summary, not opened).

## Decision

1. The key is `<issuePrefix>-<number>`. The prefix belongs to the workspace and the number comes
   from one counter per workspace, `workspaces.nextIssueNumber`.
2. The number is assigned by the server the first time the issue is published. Before that the
   issue shows `DRAFT`, as the design already draws it. Allocation is idempotent per logical id.
3. A team move changes `teamId` and `scopeKey` and nothing about the key.
4. `issueKeyAliases` maps a retired key to a logical id. It is written only when a key stops being
   the display key: a prefix rename or a merge of duplicates. Resolving an alias checks access to
   the issue it points to.
5. Numbers are never reused, including those of deleted issues.

## Alternatives Rejected

- **A key per team with a redirect on move (Linear).** The key tells the reader which team owns the
  issue. Rejected because documents and file names here are built from the key: every move would
  rename a spec file and leave `[[...]]` links pointing at redirects.
- **A random short id.** No counter and no contention, but people say and type these keys.
- **Blocks of numbers reserved per device for offline creation.** It gives a final key offline at
  the price of gaps and of numbers that no longer follow creation order. The `DRAFT` state already
  covers offline creation.

## Consequences

- A key identifies an issue for its whole life; links and file names never break on a move.
- The key does not show the team. The team chip does.
- Every publish of a new issue writes the workspace row's counter. This is the same exposure the
  logical IDs ADR accepted for `workspaceSeq`.
- Key lookups are a workspace-level index and must still apply the scope rule of the
  [scope ADR](0009-one-scope-per-row-drives-permissions-and-sync.md): a key that points to an
  unreadable issue answers as if it did not exist.

## Non-goals

- Moving an issue between workspaces.
- Importing keys from another tracker.
- Per-team prefixes as a display option.

## Reopen Condition

Reopen when measured contention on the workspace counter delays publishes, together with the
`workspaceSeq` reopen condition of the logical IDs ADR. Reopen also if teams ask for their own
prefix strongly enough to accept renamed files.
