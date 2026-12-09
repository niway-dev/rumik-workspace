# 06 — Spike: classify a mirrored file edit

Priority `P1` · Depends on `05` · Branch `spike/file-edit-classifier` · Spec layer 1

## Problem

The mirror must turn a changed `.md` file into the right kind of draft without ever losing an
edit or deleting a document (spec §6, AC11). The rules are subtle (stale base, unknown base,
rename, delete) and must be settled as a pure function before any desktop or CLI code depends on
them. This issue builds that function; the changeset it feeds arrives in issue 12, the mirror
itself in spec layer 7.

Verified on `92f921b`:

- Spec `docs/specs/2026-12-09-scoped-data-model-design.md:433-450` (§6) gives the manifest
  (`path`, document id, exported revision, content hash), "the manifest, not the path or the
  frontmatter, identifies a file", rename by frontmatter id, "deleting a file never deletes a
  document", unknown base → unresolved draft, unsupported constructs → import error.
- Issue 05 creates `packages/markdown` with `markdownToProsemirror` and `UnsupportedMarkdownError`.

## Scope

In scope:

- A pure `classifyMirrorScan` in `packages/markdown/src/mirror/` with its tests.
- A "File mirror classification" section in `docs/features/docs-bank.md`.

Out of scope:

- Reading the file system, SQLite, the manifest store, writing changesets (spec layer 7).
- Path sanitizing on export, the conflicts folder, `rumik docs checkout`.
- A web screen (the layer 1 screen is `/dev/markdown` from issue 05).
- Where a `newDocument` or `unknownBase` file lands: its folder and scope are decided by the consumer (spec layer 7); the classifier returns only the path and the parsed document.

## Design

| Action | Path                                                       | Change                                                                                                                                                                                                                                                                                                                                        |
| ------ | ---------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create | `packages/markdown/src/mirror/classify.ts`                 | Contract below                                                                                                                                                                                                                                                                                                                                |
| Create | `packages/markdown/src/mirror/frontmatter-id.ts`           | `readFrontmatterId(content: string): string \| null` (takes the whole file text; it splits the frontmatter itself, rules below)                                                                                                                                                                                                               |
| Modify | `packages/markdown/src/index.ts`                           | Re-export both                                                                                                                                                                                                                                                                                                                                |
| Create | `packages/markdown/src/__tests__/classifyFileEdit.test.ts` | Tests below                                                                                                                                                                                                                                                                                                                                   |
| Modify | `docs/features/docs-bank.md`                               | Section "File mirror classification" (under `## How it works`) with the rules table below; Decisions bullets for the two plan rules (`head < exportedRev`, first claimant) and one for the `conflict` name: it is this plan's reading of spec §6 ("never write a newer revision over unimported changes"), and the spec is silent on the name |

Contract:

```ts
export type ManifestEntry = { path: string; documentId: string; exportedRev: number; contentHash: string };
export type ScannedFile = { path: string; content: string };
export type MirrorScanInput = {
  manifest: readonly ManifestEntry[];
  files: readonly ScannedFile[];           // every .md file found under the mirror root
  heads: ReadonlyMap<string, number>;      // documentId -> current head revision on the server
  hash: (content: string) => string;       // caller supplies SHA-256 hex
};
export type FileEditResult =
  | { kind: "unchanged"; path: string; documentId: string }
  | { kind: "edit"; path: string; documentId: string; baseRev: number; doc: MarkdownDocument }
  | { kind: "conflict"; path: string; documentId: string; baseRev: number; headRev: number; doc: MarkdownDocument }
  | { kind: "rename"; fromPath: string; toPath: string; documentId: string; baseRev: number; doc: MarkdownDocument; changed: boolean }
  | { kind: "deleted"; path: string; documentId: string }          // action: warn and restore; never delete
  | { kind: "unknownBase"; path: string; claimedId: string; doc: MarkdownDocument } // unresolved draft
  | { kind: "newDocument"; path: string; doc: MarkdownDocument }
  | { kind: "importError"; path: string; line: number; construct: string };
/** Pure; results sorted by path with the default JavaScript string comparison (`a < b`, not `localeCompare`; rename by toPath). One result per input, except a rename: its two
 *  inputs (the missing old path and the new untracked path) yield one `rename` result. */
export function classifyMirrorScan(input: MirrorScanInput): FileEditResult[];
```

`contentHash` is computed over the whole file content, frontmatter included: exactly the string
passed to the `hash` callback. Before hashing and parsing, `classifyMirrorScan` normalizes CRLF to LF
and strips one leading UTF-8 BOM (`\uFEFF`) on the whole file, so the hash never sees a BOM (an editor that rewrites line endings is not an edit); the exporter writes LF, so
the stored hash is over LF text.

`readFrontmatterId` is a splitter, not a parser (no YAML library). Rules: normalize CRLF to LF
first; the file must start with a line that is exactly `---` (no leading blank line or space, else
`null`); the block ends at the next line that is exactly `---`; with no closing line (unterminated)
the result is `null`, whatever the body says. Inside the block it returns the value of a top-level
`id:` line matching
`/^id:[ \t]*(?:"(<uuid>)"|'(<uuid>)'|(<uuid>))[ \t]*$/m`, where `<uuid>` is
`[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}` (the id is whichever group
matched); quotes must match, so `id: "<uuid>'` returns `null`. No match gives `null`. Two top-level `id:` lines in the block are malformed and give `null`. A leading UTF-8 BOM (`\uFEFF`) is stripped before parsing (with CRLF normalization). An `id:` line in the body, or indented under another key, never counts.

Order of work for each file: (1) hash check for a tracked path; (2) read the frontmatter id with
`readFrontmatterId` (a regex, no parsing) for an untracked path, to find its rename or unknown-base
case; (3) only then call `markdownToProsemirror`. A parse failure always gives `importError`,
whatever the id says; any exception from `markdownToProsemirror` (an `UnsupportedMarkdownError`
gives its `line` and `construct`; any other error gives `line: 1, construct: "parse"`) becomes
`importError`, and the classifier never throws on a file (only on a corrupt manifest, see the rules table). If a claimant of a missing path's id parses, the result is a `rename`
(the first claimant by path order that parses); the missing path is `deleted` (warn and restore)
only when no claimant of its id parses. `baseRev` of an `edit` or a `rename` is the manifest's
`exportedRev`; a `rename` is never a `conflict`, and the consumer compares `baseRev` with the head
when it publishes.

Rules, in order, for each path:

| Case                                                                                                                                                           | Result                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tracked path, `hash(content) === contentHash`                                                                                                                  | `unchanged`                                                                                                                                                                                                                                                                                            |
| Tracked path, content does not parse                                                                                                                           | `importError` (file left untouched)                                                                                                                                                                                                                                                                    |
| Tracked path, changed, `heads.get(id) === exportedRev` (or the id is absent from `heads`)                                                                      | `edit`, `baseRev = exportedRev`                                                                                                                                                                                                                                                                        |
| Tracked path, changed, `head > exportedRev`                                                                                                                    | `conflict` with `baseRev = exportedRev`, `headRev = head`                                                                                                                                                                                                                                              |
| Tracked path, changed, `head < exportedRev` (the manifest is ahead of the server, for example after a server restore). **Plan rule (spec §6 is silent on it)** | `conflict` with `baseRev = exportedRev`, `headRev = head`: the base the file was edited from does not exist on the server, so publishing it as an `edit` would claim a revision the server lacks                                                                                                       |
| Tracked path missing, an untracked file that parses has a frontmatter id equal to its `documentId`                                                             | One `rename` for both paths, `baseRev = exportedRev` (`changed` = hash differs); the frontmatter's other fields are ignored                                                                                                                                                                            |
| Tracked path missing, no untracked file that parses with that id                                                                                               | `deleted`                                                                                                                                                                                                                                                                                              |
| Untracked file that parses, frontmatter id present but not the `documentId` of any missing tracked path                                                        | `unknownBase` with `claimedId` (never assume the latest revision)                                                                                                                                                                                                                                      |
| Untracked file that parses, no frontmatter id                                                                                                                  | `newDocument`                                                                                                                                                                                                                                                                                          |
| Untracked file whose frontmatter has a malformed id (for example `id: abc`) that parses                                                                        | `readFrontmatterId` returns `null`, so the file is a `newDocument` (the row above)                                                                                                                                                                                                                     |
| Two untracked files that parse claim the id of one missing path                                                                                                | Only files that parse are claimants. The first by path order is the `rename`; each other one is `unknownBase` with `claimedId` (its id was consumed by a rename). A file that does not parse is never a claimant: it is an `importError` (next row) and the next claimant by path becomes the `rename` |
| Untracked file that does not parse, with or without a frontmatter id                                                                                           | `importError` (never `newDocument`, never `unknownBase`)                                                                                                                                                                                                                                               |
| Untracked file that parses, whose frontmatter id equals the `documentId` of a tracked path that is present (not missing)                                       | `unknownBase` with `claimedId` (a copy of a live document is not a rename)                                                                                                                                                                                                                             |
| Manifest with a duplicate `path` or a duplicate `documentId`                                                                                                   | Throws `new Error("Invalid manifest: duplicate <path\|documentId> <value>")` before any classification (the one case where the classifier throws: the input is corrupt, not a file)                                                                                                                    |

`it.each` row names, one per rule row in order: `unchanged`, `tracked parse failure`, `edit at head`,
`conflict head ahead`, `conflict head behind`, `rename`, `deleted`, `unknownBase unclaimed id`,
`newDocument`, `malformed id`, `two claimants`, `untracked parse failure`, `unknownBase live id`,
`duplicate manifest entry`.

Fixtures: the content that does not parse is the unsupported callout from issue 05, `> [!INFO] x` (`UnsupportedMarkdownError` with `construct: "callout:INFO"`); parsing content is any plain paragraph.

The frontmatter id of a tracked path is never read: the manifest identifies the file.

| Edge case                                                                         | Expected behavior                                                                    |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Tracked file whose frontmatter id was edited to another document's id             | Still classified by its manifest entry (`edit` or `conflict`)                        |
| Manifest path differs only by case from a scanned file                            | Treated as different paths (sanitizing is the exporter's job)                        |
| Head missing from `heads` (document not readable any more)                        | `edit` with `baseRev = exportedRev`; publishing later answers `ACCESS_LOST`          |
| Untracked file with a frontmatter id of a missing path but unparseable body       | `importError`; the missing path is `deleted`                                         |
| Empty manifest and no files                                                       | `[]`                                                                                 |
| File starts with a UTF-8 BOM before `---`                                         | The BOM is stripped, so the frontmatter id is read as usual                          |
| Frontmatter block with two top-level `id:` lines                                  | Malformed: `readFrontmatterId` returns `null` (an untracked file is a `newDocument`) |
| Tracked file whose only change is CRLF line endings                               | `unchanged` (the content is normalized to LF before hashing)                         |
| Two untracked files claim one missing path and the first (by path) does not parse | First is `importError`, second is the `rename`, the tracked path is not `deleted`    |

## Acceptance criteria

- [ ] **AC1** (judgment) Each row of the rules table has a test that builds the smallest
      `MirrorScanInput` for it and checks the exact result — test `classifyFileEdit <case>` (one
      `it.each` row per rule) in `packages/markdown/src/__tests__/classifyFileEdit.test.ts`; Vitest's positional filter matches that file name, which is how outcome O5 selects it. The `describe`
      is also named `classifyFileEdit`.
- [ ] **AC2** (judgment) No input ever yields a result that deletes a document: a fast-check property
      over random manifests and file sets (generators use unique paths, for example `fc.uniqueArray` keyed by path, so manifests and scans have no duplicate paths) asserts every missing tracked path yields `deleted` or
      `rename` and the output has one entry per manifest path and per file, where a `rename` counts for both its paths — test
      `classifyFileEdit never loses a path`.
- [ ] **AC3** (judgment) Each edge-case row passes — test `classifyFileEdit edge cases`.
- [ ] **AC4** (mechanical) `docs/features/docs-bank.md` has the rules table under "File mirror
      classification".

## Verification

```sh
bun run --cwd packages/markdown test -- classifyFileEdit
bun run format
bun run verify
```

Red: the new test file fails to import `../mirror/classify` (the module does not exist yet), or, after a stub,
its `it.each` rows fail on the wrong result; after the change every case passes.

## Stop and escalate if

- A rule cannot be decided without file-system metadata (mtime, inode): report the case.
- The spec's §6 and this table disagree on any row, except the rows marked "plan rule" and the
  `conflict` name, which the spec does not cover (both are recorded as Decisions).
