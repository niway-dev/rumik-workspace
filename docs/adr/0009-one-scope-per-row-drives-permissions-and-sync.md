# ADR-0009: One Scope per Row Drives Permissions and Sync

- **Status:** proposed (2026-12-09). Not implemented: the repository is still the template's Todo starter. Amends the [tiered sync ADR](0002-tiered-local-first-sync-over-convex.md) and the [logical IDs ADR](0001-logical-ids-and-operation-model.md).
- **Decides:** How Rumik decides who may read a row, and how that decision reaches the Convex feed and the SQLite replica.

## Context

The approved [v5 design](../design/v5/README.md) has teams with their own issues, views with
`Private`, `Dev team` and `Workspace` visibility, private drafts, and a documentation tree. The
owner also asked for personal, team and organization documents, and for members to see only what
belongs to their teams.

The existing ADRs know one boundary, the workspace. The [metering and tenancy ADR](0006-zero-write-amplification-metering-and-tenancy.md)
puts `workspaceId` on every table. The tiered sync ADR feeds every client the same workspace-wide
stream (`workspaceSeq > lastSeq`). A member of one team would receive, and store on disk, the rows
of every other team.

Convex has no row-level security and no filter at the sync boundary: access is whatever each
function checks ([Convex's own write-up](https://stack.convex.dev/row-level-security)). The sync
engines surveyed (Zero, Electric, PowerSync) do not document how rows already on a device are
removed when access is revoked, so that part has to be designed here.

## Decision

1. **One scope per root row.** Issues, documents, projects, views, sprints, statuses, labels and
   changesets carry `scopeKey`: `ws`, `team:<teamId>` or `user:<memberId>`. It is always read
   together with `workspaceId`, which stays the tenant key.
2. **Readable set.** A member reads `ws`, their own user scope, every public team and each private
   team they belong to. One guard computes this set per request and every public Convex function
   goes through it. A table missing from the policy is denied.
3. **Children inherit.** Comments, attachments, bodies, revisions, links and relations carry
   `rootId` and no scope. Access to a child is access to its root.
4. **The event carries the audience.** Each operation stores the scope allowed to read it. The feed
   is queried per scope, `(workspaceId, scopeKey, seq > cursor)`, over the single workspace
   sequence. The client keeps one cursor per scope.
5. **A scope change is two events.** Moving a root from A to B writes `exit` in A, with only the
   logical id, and `enter` in B, with the row, in one mutation. Readers of A alone delete the root
   and its children; readers of B alone fetch the children by `rootId`.
6. **Access version.** `members.accessVersion` rises on any change to the member's role, status or
   team membership. The client sends its version on every sync call. On a mismatch it deletes lost
   scopes, bootstraps gained ones from a snapshot, and only then applies or pushes operations.
7. **The server decides at apply time.** A queued write to a scope the member has lost is rejected.

## Alternatives Rejected

- **An access list per object (Notion style).** It allows sharing one document with one outsider,
  which this decision cannot do. It was rejected because every read joins a list, the feed becomes
  per user instead of per scope, and removing revoked rows from a device needs a diff of lists.
- **Workspace-wide visibility with teams as a grouping.** The simplest option, and the one the
  current ADRs imply. It contradicts the requirement, and adding visibility later means rewriting
  the feed and re-auditing every function.
- **A `scopeKey` on every child row.** Simpler queries, but a move then rewrites every comment and
  revision of the root, which has no bound and can exceed a single transaction.
- **Filtering the feed by a row's current scope.** A reader of the old scope would never learn that
  the row left, and would keep it.

## Consequences

- One rule explains team content, the three document levels, view visibility and private drafts.
- The feed costs one indexed range per held scope instead of one per workspace. A member of many
  teams holds many cursors.
- Cross-scope references leak unless designed: a workspace-scoped project stores no counts derived
  from team issues, and the reverse side of a relation is computed on the client.
- A device holds less than the member may read: other public teams are fetched on open.
- Exit events must be retained as long as the log; an older cursor forces a snapshot bootstrap.
- Copies already exported, and devices that never reconnect, cannot be recalled.

## Non-goals

- Sharing one issue or document with a named person or a guest.
- Hiding the existence or name of a private team.
- Sub-team inheritance.
- A second sequence per scope. Cursors per scope use the workspace sequence.

## Reopen Condition

Reopen when a real need appears to share a single object outside its scope (a guest reviewing one
document, a contractor on one issue). The expected answer is an additive `grants` table and a
per-member grant scope, not a change of this rule. Reopen also if the per-scope feed is measured to
cost more than the workspace-wide feed it replaces for a typical member.
