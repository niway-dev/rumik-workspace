# ADR-0011: Convex Holds a Document's Truth and the Desktop Mirrors It to Files

- **Status:** proposed (2026-12-09). Not implemented, and gated by a spike: layer 1 of the [scoped data model spec](../specs/2026-12-09-scoped-data-model-design.md) must show the Markdown round trip works. Amends the [agent interface ADR](0004-shared-core-sdk-cli-mcp-and-playbooks.md) and the [frontend and editor ADR](0008-frontend-desktop-mobile-editor-and-sqlite-drivers.md).
- **Decides:** Where the authoritative copy of a document lives, and how an agent or an external editor changes a document through a file.

## Context

The owner wants a documentation bank (personal, team and organization) that works as the team's
repository of knowledge and that AI agents can read and modify as files, "backed up with Convex".
Read literally, that makes the file the truth and Convex the backup.

The existing decisions point the other way. Document bodies are collaborative editor state in the
[tiered sync ADR](0002-tiered-local-first-sync-over-convex.md). Unpublished work is a private
changeset in the [drafts ADR](0003-confluence-style-private-drafts-and-changesets.md).
[The architecture](../architecture.md) rejects auto-publishing agent mutations. Markdown appears as
an export format in the agent interface ADR and as a "future local `.md` folder sync" in the
frontend ADR. The web client has no disk.

Two products mark the ends of the range: Obsidian keeps the file as the truth and merges text
([Obsidian's sync notes](https://obsidian.md/help/sync/troubleshoot)); AFFiNE keeps collaborative
state as the stored form and exports Markdown ([AFFiNE's write-up](https://affine.pro/blog/next-chapter-of-affine)).
No source was found for reconciling a collaborative editor with an automated file writer.

## Decision

1. Convex holds the truth: a `docs` row with a logical id and a scope, its body, and its revisions.
2. The desktop app and the CLI mirror readable documents to a folder of `.md` files, one folder per
   scope.
3. A manifest in SQLite records, for each path, the document id, the exported revision and a
   content hash. The manifest identifies a file; the path and the frontmatter do not.
4. A changed file is imported as an operation in a **private changeset** whose base is the
   manifest's revision. The mirror does not overwrite a file that has unimported changes.
5. Nothing a file writer does becomes live by itself. Publishing is the explicit action it is for
   any draft, performed by the member or by an agent whose key has the publish scope.
6. A file with an unknown base becomes an unresolved draft. The latest revision is never assumed to
   be the base.
7. An agent on a long task uses an explicit checkout with its own manifest.

## Alternatives Rejected

- **The file is the truth and Convex is a backup.** It is the literal request and the simplest
  model for agents. Rejected because the web has no files, and drafts, per-scope permissions and
  simultaneous editing need structured data; conflicts would be resolved by merging text.
- **Database only, agents through the API or MCP.** No file handling at all. Rejected because the
  owner asked for files, and agents and editors already work well on a folder of Markdown.
- **Publish automatically when the file edit merges cleanly.** This was the first proposal. An
  agent allowed only to draft would become a live writer by editing a file the desktop publishes
  with the human's session. A clean merge says nothing about who may publish.

## Consequences

- An agent with nothing but file access can propose changes to any document its human can read, and
  every proposal passes through the review the design already has.
- The mirror is a second representation that must not lose information. Callouts, properties, issue
  links and block identity have to survive the trip, or be rejected on import.
- A stale save shows as a conflict in the review diff instead of silently reverting a newer edit,
  because the manifest pins the true base.
- Mirroring costs disk and bandwidth, so the mirror holds a chosen set of scopes.
- Path handling is a security surface: traversal, symlinks and case collisions are sanitized.

## Non-goals

- Live two-way sync where a keystroke in a file appears in the editor.
- A git repository as the store.
- A mirror on mobile or on the web.

## Reopen Condition

Reopen if the layer 1 spike shows the editor's schema cannot round-trip through Markdown without
loss for the supported block types. The alternative to evaluate then is a narrower editor schema
with Markdown as the stored form, which also reopens the editor choice of the frontend ADR.
