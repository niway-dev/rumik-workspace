# 05 — Spike: Markdown round trip

Priority `P0` · Depends on `None` (stacked on 04) · Branch `spike/markdown-round-trip` · Spec layer 1

## Problem

Documents are stored as ProseMirror JSON and mirrored to `.md` files (spec §6). If a block does
not survive editor → `.md` → editor, the mirror corrupts documents, and the whole docs design
(layers 6–7) rests on this. The spec makes it the first spike: AC1.

Verified on `92f921b`:

- No Markdown editor or serializer exists: `git grep -l "tiptap\|prosemirror\|remark" -- packages apps`
  matches only `packages/web-ui/package.json` (`react-markdown ^10.1.0` at `:39`, `remark-gfm ^4.0.1`
  at `:40`), `src/components/markdown-content.tsx` (a renderer; it imports `remark-gfm` at `:3`) and
  `packages/web-ui/vite.config.ts:33` (an `external` list). `src/lib/normalize-markdown.ts` is a string cleaner and
  does not match.
- `packages/application/package.json` and `tsdown.config.ts` are the template for a source-first
  package (`exports` → `src`, `publishConfig.exports` → `dist`, tsdown entry, `devExports: true`).
- Versions confirmed on the registry: `@tiptap/core`, `@tiptap/pm`, `@tiptap/starter-kit`,
  `@tiptap/extension-list`, `@tiptap/extension-table`, `@tiptap/extension-image`,
  `@tiptap/react` `3.35.2`; `unified` `11.0.5`, `remark-parse` and `remark-stringify` `11.0.0`,
  `remark-gfm` `4.0.1`, `remark-frontmatter` `5.0.0`, `fast-check` `4.11.0`.

## Scope

In scope:

- New package `packages/markdown` (`@rumik/markdown`): the editor schema, Markdown ↔ ProseMirror
  JSON conversion, a typed import error, the round-trip suite.
- A dev route `/dev/markdown` in the web app: a Tiptap editor beside its Markdown, both ways.
- `docs/features/docs-bank.md` with the dialect and the spike's result.

Out of scope:

- Storing documents, revisions, the mirror (layers 6–7). The file-edit classifier (issue 06).
- Table cell alignment, footnotes, raw HTML, reference links: they raise the import error.
- Yjs (overview decision: JSON snapshot plus integer revision).

## Design

| Action | Path                                                                             | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------ | -------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create | `packages/markdown/package.json`                                                 | Name `@rumik/markdown`, MIT, copy of `packages/application/package.json` scripts; `exports` `"."` → `./src/index.ts`; dependencies are the Tiptap, unified and remark versions above (exact; `remark-gfm` `4.0.1` satisfies the `^4.0.1` that `web-ui` already declares, so the lockfile keeps one copy), plus `mdast-util-to-string` `4.0.0` (pinned; `bun.lock:1945` holds `4.0.0`; `remarkCallout` reads the first paragraph's text with it), `@types/mdast` `^4.0.4` and `mdast-util-to-markdown` `2.1.2` (pinned; `bun.lock` holds `2.1.2`, and `@types/mdast` `^4.0.4` is already in it) for the custom `callout` and `wikiLink` handlers' types; `fast-check` `4.11.0` and `vitest` `catalog:` in `devDependencies` |
| Create | `packages/markdown/{tsconfig.json,tsdown.config.ts,vitest.config.ts}`            | Copies of `packages/application`'s, entry `{ index: "src/index.ts" }`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Create | `packages/markdown/src/schema.ts`                                                | `editorExtensions` and `editorSchema = getSchema(editorExtensions)`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Create | `packages/markdown/src/callout.ts`, `wiki-link.ts`                               | Two Tiptap nodes (contract)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Create | `packages/markdown/src/from-markdown.ts`                                         | `markdownToProsemirror`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Create | `packages/markdown/src/to-markdown.ts`                                           | `prosemirrorToMarkdown`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Create | `packages/markdown/src/errors.ts`, `index.ts`                                    | `UnsupportedMarkdownError`; re-exports                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Create | `packages/markdown/src/mdast.d.ts`                                               | `declare module "mdast"` augmentation: `interface RootContentMap` / `PhrasingContentMap` gain `callout` (`{ type: "callout"; kind: string; title: string \| null; children: BlockContent[] }`) and `wikiLink` (`{ type: "wikiLink"; key: string; label: string \| null }`)                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Create | `packages/markdown/src/__tests__/round-trip.test.ts`, `__tests__/arbitraries.ts` | Suite below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Create | `packages/markdown/src/__tests__/fixtures/*.md`                                  | One file per schema row plus two extras: `headings-paragraphs.md` (h1-h6, paragraphs, a hard break), `lists.md` (bullet, ordered with `start: 3`, nested to depth 3), `task-list.md` (checked and unchecked, nested), `blockquote.md` (quote holding a list), `callout.md` (all five kinds, one with a title), `code-block.md` (with and without a language), `horizontal-rule.md`, `table.md` (header plus two rows), `image.md` (with alt and title), `wiki-link.md` (`[[RMK-12]]` and `[[RMK-12                                                                                                                                                                                                                         | label]]`, bare pipe; the table row escapes it), `marks.md`(bold, italic, strike, code, link with title),`frontmatter.md`(YAML plus a paragraph),`escaping.md` (`\*`, `\_`, a literal `[[x]]`, lowercase `[[rmk-1]]`) |
| Create | `apps/fullstack-fn-and-convex/src/routes/dev/markdown.tsx`                       | Dev screen at `/dev/markdown`. Decision: it sits outside `_authenticated` (the spike needs no account), and its `beforeLoad` throws `notFound()` when `import.meta.env.PROD` is true so it never ships as a page                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| Modify | `apps/fullstack-fn-and-convex/src/routeTree.gen.ts`                              | Imported by `src/router.tsx:8` and compiled by the app's `tsc -b` (the `check-types` script, part of `verify`), so a stale file fails `verify`. The `tanstackStart()` plugin (`vite.config.ts:17`) regenerates it: run `VITE_CONVEX_URL=https://placeholder.convex.cloud VITE_CONVEX_SITE_URL=https://placeholder.convex.site bun run --cwd apps/fullstack-fn-and-convex build` (the overview's build without a deployment; or `dev` once) after creating the route and commit the result; never hand-edit. The root `build --filter='@rumik/*'` does not cover this app                                                                                                                                                   |
| Modify | `apps/fullstack-fn-and-convex/package.json`                                      | Add `@rumik/markdown` `workspace:*`, `@tiptap/react` `3.35.2`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Create | `docs/features/docs-bank.md`                                                     | Overview outline: `# Docs bank`, summary, `## How it works` (the dialect and the result table), `## Decisions`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

Contract:

```ts
export type MarkdownDocument = { frontmatter: string | null; content: JSONContent }; // content.type === "doc"
export class UnsupportedMarkdownError extends Error {
  readonly line: number;        // 1-based, from the mdast node position
  readonly construct: string;   // e.g. "html", "footnoteDefinition", "tableAlign", "callout:INFO"
}
/** Throws UnsupportedMarkdownError on the first construct outside the schema. Never drops content. */
export function markdownToProsemirror(markdown: string): MarkdownDocument;
/** Output ends with exactly one "\n", except the empty doc, which serializes to `""`. Empty-doc rule (one rule, both directions): an empty
 *  document is stored and rendered as exactly one empty paragraph, because the doc node needs
 *  `block+`. `""` parses to it; a doc whose content is that single empty paragraph (or has no
 *  content) serializes to `""` with no frontmatter, or to the frontmatter block alone. */
export function prosemirrorToMarkdown(doc: MarkdownDocument): string;
export const editorExtensions: Extensions;
export const editorSchema: Schema;
```

Imports: `Schema` from `@tiptap/pm/model`; `Extensions`, `JSONContent`, `getSchema` from
`@tiptap/core`.

Schema (`editorExtensions`): `StarterKit.configure({ underline: false, link: { openOnClick: false,
autolink: false }, dropcursor: false, gapcursor: false })`, `TaskList`, `TaskItem.configure({ nested: true })`
(`@tiptap/extension-list`), `TableKit` (`@tiptap/extension-table`), `Image.configure({ inline: true })`,
`Callout`, `WikiLink`.

| Node or mark                                                                                                                                                      | Markdown                                                                                                                |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| heading 1–6, paragraph, hardBreak                                                                                                                                 | `#`…`######`; hard break is `\` + newline                                                                               |
| bulletList, orderedList (`start` attr), taskList (`checked`)                                                                                                      | `- `, `1. `, `- [ ] ` / `- [x] `                                                                                        |
| blockquote                                                                                                                                                        | `> `                                                                                                                    |
| callout `{ kind: "note" \| "tip" \| "important" \| "warning" \| "caution", title: string \| null }` (defaults `note`, `null`), content: see the expressions below | `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]`, `> [!CAUTION]` on the first line, the title after the marker |
| codeBlock `{ language: string \| null }`                                                                                                                          | fenced with backticks and the language                                                                                  |
| horizontalRule                                                                                                                                                    | `---`                                                                                                                   |
| table, tableRow, tableHeader, tableCell (first row is the header)                                                                                                 | GFM table, no alignment                                                                                                 |
| image `{ src, alt, title }` (inline)                                                                                                                              | `![alt](src "title")`                                                                                                   |
| wikiLink `{ key, label: string \| null }` (inline atom, `key` matches `/^[A-Z][A-Z0-9]*-\d+$/`)                                                                   | `[[KEY]]`, or `[[KEY                                                                                                    | label]]` with a bare pipe (escaped here only because this is a table cell) |
| marks bold, italic, strike, code, link `{ href, title }`                                                                                                          | `**`, `_`, `~~`, backticks, `[text](href "title")`                                                                      |
| frontmatter                                                                                                                                                       | leading `---\nYAML\n---`, kept as the raw YAML string                                                                   |

Content expressions (the schema, and the grammar the arbitraries follow): `blockquote` `block+`
(StarterKit default); `listItem` and `taskItem` `paragraph block*` (StarterKit default; a `codeBlock`
inside a list item is allowed by the schema and not generated, so no fixture covers it); `callout`
`(paragraph | heading | bulletList | orderedList | taskList | blockquote | codeBlock | horizontalRule)+`
(no table, no callout); `codeBlock` `text*` with no marks. The arbitraries stay inside this grammar and
exclude more only where listed in "Arbitrary documents" below.

`MarkdownDocument.frontmatter` is the YAML between the fences: it excludes the two `---` lines,
line endings are normalized to LF, and trailing newlines are trimmed (`"title: A\nid: x"`). On
output the serializer writes `---\n` + frontmatter + `\n---\n` before the body.

mdast (`remark-parse` + `remark-gfm` + `remark-frontmatter`) to ProseMirror, in `from-markdown.ts`
(`to-markdown.ts` is the inverse):

| mdast node                                                                                                                    | ProseMirror                                                                                                                                     |
| ----------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `yaml`                                                                                                                        | `MarkdownDocument.frontmatter` (not a node)                                                                                                     |
| `paragraph`, `heading` (`depth`)                                                                                              | `paragraph`, `heading { level: depth }`                                                                                                         |
| `list` (`ordered`, `start`) with `listItem`                                                                                   | `bulletList` / `orderedList { start }` with `listItem`; when every item has `checked !== null`, `taskList` with `taskItem { checked }`          |
| `blockquote`                                                                                                                  | `blockquote`, or `callout { kind }` when the first text matches the callout pattern below                                                       |
| `code` (`lang`)                                                                                                               | `codeBlock { language: lang ?? null }`                                                                                                          |
| `thematicBreak`                                                                                                               | `horizontalRule`                                                                                                                                |
| `table` / `tableRow` / `tableCell`                                                                                            | `table` / `tableRow` / first row `tableHeader`, others `tableCell`; each cell holds one `paragraph`; `align` not all `null` raises `tableAlign` |
| `image`                                                                                                                       | inline `image { src: url, alt, title }`                                                                                                         |
| `link`, `emphasis`, `strong`, `inlineCode`, `delete`                                                                          | marks `link { href, title }`, `italic`, `bold`, `code`, `strike` on the text inside                                                             |
| `break`                                                                                                                       | `hardBreak`                                                                                                                                     |
| `text` containing `[[KEY]]`                                                                                                   | `text` and `wikiLink { key }` nodes                                                                                                             |
| `html`, `footnoteDefinition`, `footnoteReference`, `linkReference`, `imageReference`, `definition`, `math` and any other type | `UnsupportedMarkdownError` with `construct` = the mdast `type`                                                                                  |

Callout pattern: a blockquote whose first paragraph's text starts with `[!X]` (`^\[!([^\]\n]+)\]`). `X` must be exactly one of
`NOTE|TIP|IMPORTANT|WARNING|CAUTION` (uppercase, case-sensitive; the editor `kind` is its lower-cased form); any
other `X`, such as `[!note]` or `[!INFO]`, is the `callout:X` import error. The first line `> [!KIND] title` gives the
`title` (the rest of that line, trimmed; empty means `null`). The first paragraph is split at its first line break: the
text after it is the callout body's first paragraph (none when there is no break), and the blockquote's later children
are the following body blocks. A callout left with no body block (`> [!NOTE]` alone, or a title line only) gets one empty
paragraph, because its content expression needs at least one block; the serializer writes a callout whose only child is an
empty paragraph as the marker line alone (`> [!KIND] title`, no `> ` body line). The serializer writes `> [!KIND] title`, then each body line prefixed `> `.
In this document `\|` appears only as table-cell escaping; the Markdown itself uses a bare pipe, `[[KEY|label]]`.

Custom nodes (`callout.ts`, `wiki-link.ts`):

- `Callout`: `Node.create` with `group: "block"`, `content` = the callout expression above,
  `defining: true`; `addAttributes` for `kind` (default `note`) and `title` (string or null, default
  null); `parseHTML` matches `div[data-callout]` and `renderHTML` writes it.
- `WikiLink`: `group: "inline"`, `inline: true`, `atom: true`; `addAttributes` for `key` (required
  string) and `label` (string or null); `parseHTML` matches `span[data-wiki-link]` and `renderHTML`
  writes it.

Pipelines (`remark-gfm` is a plugin in both): parse
`unified().use(remarkParse).use(remarkGfm).use(remarkFrontmatter)`; stringify
`unified().use(remarkGfm).use(remarkFrontmatter).use(remarkStringify, options)`.

Fixed `remark-stringify` options: `bullet: "-"`, `emphasis: "_"`, `strong: "*"`, `rule: "-"`,
`fences: true`, `listItemIndent: "one"`, `incrementListMarker: true`. Callout markers and wiki links
are custom mdast node types (`callout`, `wikiLink`) so the brackets are never escaped.

- Parse, callout: a `remarkCallout` transform turns a blockquote whose first paragraph's text content
  (`mdast-util-to-string` of that paragraph, not one text node) starts with `[!KIND]` into a
  `callout` node per the callout pattern above (title from the first line, body split at the first line break).
  Stringify: a `handlers.callout` entry in the `toMarkdown` options.
- Parse, wiki link: a text transform on `/\[\[([A-Z][A-Z0-9]*-\d+)(?:\|([^\]]+))?\]\]/g`, applied to
  `text` nodes anywhere except inside `link`, `inlineCode` and `code`, makes
  `wikiLink` nodes. Stringify: `handlers.wikiLink`, plus an `unsafe` entry for `[`. In a GFM table cell the pipe is
  escaped: the handler writes `[[KEY\|label]]` when `state.stack` includes `"tableCell"` (mdast-util-to-markdown's
  construct stack), and a bare `|` everywhere else. On parse, GFM removes the backslash of `\|` inside a cell before
  inline text is built, so the text transform always sees a bare pipe. If the cell text still holds `\|` after
  parsing, stop (library behaviour differs from this rule).

Arbitrary documents (`arbitraries.ts`, fast-check 4.11.0) follow this grammar: the doc has 1-6
blocks; a block is paragraph, heading, bulletList, orderedList, taskList, blockquote, callout,
codeBlock, horizontalRule or table. Never two adjacent blocks of the same kind among `bulletList` or `taskList` (one kind: both
serialize with `-`), `orderedList`, `blockquote` and `callout` (adjacent lists merge in Markdown, a known limit in the edge table; adjacent
blockquotes and callouts are left out too, so the property never depends on the serializer's join rule). Lists nest lists inside list items (depth at most 3) and may hold
paragraphs; blockquote and callout contain only paragraphs and lists (exclusion: no headings, code
blocks, rules or nested quotes inside them), and callouts never contain a table
or another callout; a table is 1-3 rows by 1-3 columns of one-paragraph cells with no marks beyond
code and bold; inline content is text with the marks above, wikiLink and image atoms, and hardBreak (never the first or last inline of a paragraph or heading: CommonMark keeps a trailing `\` literal).
Nothing else is generated. Generators: image `src` from `["https://example.com/a.png",
"https://example.com/b.jpg"]`, `alt` from ASCII words (may be empty), `title` optional ASCII words;
link `href` = `https://example.com/<word>`, `title` optional; `codeBlock` `language` from
`["", "ts", "rust", "json"]` (`""` maps to `null`); wikiLink `key` matching `[A-Z]{2,5}-[1-9][0-9]{0,3}`,
`label` optional ASCII words; callout `kind` from the five kinds, `title` optional ASCII words;
`orderedList.start` 1..20. "ASCII words" use the text alphabet below.

Round-trip definitions used by the tests:

- **File direction** (each fixture): `j1 = from(md)`, `md2 = to(j1)`, `j2 = from(md2)`; assert
  `normalize(j1)` deep-equals `normalize(j2)` and `to(j2) === md2`.
- **Editor direction** (fast-check, 500 runs): for an arbitrary doc `d` from `arbitraries.ts`,
  `normalize(from(to(d)).content)` deep-equals `normalize(d.content)`. `normalize(doc)` (a helper in
  `arbitraries.ts`) (1) drops any attribute equal to its schema default (`orderedList.start === 1`,
  `callout.kind === "note"`, `callout.title === null`, `wikiLink.label === null`,
  `codeBlock.language === null`, `taskItem.checked === false`, `link.title === null`,
  `image.title === null`), (2) merges adjacent text nodes with equal marks, (3) sorts marks by
  schema order: the order the marks are listed in `schema.ts` (`editorExtensions`). Arbitrary
  text: 1–40 characters from exactly `[a-zA-Z0-9 .,;:()-]` (letters, digits, space, `. , ; : ( ) -`;
  no markdown-significant character such as `[ ] ! > * _ # \``), the first character a letter, no
trailing or double space; code-mark text uses the same alphabet. Callouts exclude tables in the
schema itself (the content expression lists the block types minus `table`), so schema, fixtures
  and arbitraries agree: GFM does not round-trip a table behind a blockquote line prefix reliably.
  Stop if a fixture needs one.

| Edge case                                                                          | Expected behavior                                                                                                                                                |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `""`                                                                               | `{ frontmatter: null, content: { type: "doc", content: [{ type: "paragraph" }] } }` (the empty-doc rule), and back to `""`; the editor shows one empty paragraph |
| `> [!NOTE]` alone (empty callout)                                                  | Parses to a `callout` holding one empty paragraph and serializes back to `> [!NOTE]`                                                                             |
| Frontmatter only                                                                   | Round-trips; body is one empty paragraph                                                                                                                         |
| `<div>x</div>` at line 3                                                           | `UnsupportedMarkdownError { line: 3, construct: "html" }`                                                                                                        |
| `> [!INFO]` or `> [!note]`                                                         | Error `construct: "callout:INFO"` or `"callout:note"` (kinds are case-sensitive)                                                                                 |
| Table with `:---:`                                                                 | Error `construct: "tableAlign"`                                                                                                                                  |
| `[[rmk-1]]` (lowercase)                                                            | Stays plain text, escaped on output as needed, round-trips as text                                                                                               |
| Task list nested three levels                                                      | Round-trips                                                                                                                                                      |
| Two adjacent lists (or quotes, or callouts) of the same kind in an editor document | Known limit: Markdown merges them, so the file direction cannot restore the split; the arbitraries never generate it                                             |
| A `bulletList` directly followed by a `taskList` (both `-`)                        | Same known limit as the row above: Markdown merges them; the arbitraries treat the two as one kind and never generate it                                         |
| `hardBreak` as the first or last inline of a paragraph or heading                  | Not generated: CommonMark keeps a trailing `\` literal, so it does not round-trip; known limit                                                                   |
| Text `*not bold*` typed in the editor                                              | Serialized escaped (`\*not bold\*`), parsed back as plain text                                                                                                   |

## Acceptance criteria

- [ ] **AC1** (judgment) Every row of the schema table has a fixture in `__tests__/fixtures/` that
      passes the file direction — test `file direction round-trips <fixture>` (one `it.each` row per file).
- [ ] **AC2** (judgment) The editor direction holds for 500 fast-check runs — test
      `editor direction round-trips arbitrary documents`.
- [ ] **AC3** (judgment) Each unsupported construct in the edge-case table throws with its `line` and
      `construct` — test `unsupported constructs raise a typed import error`.
- [ ] **AC4** (judgment) `/dev/markdown` renders the editor and the Markdown side by side; editing
      either side updates the other; an unsupported paste shows `line` and `construct` — screenshot in
      the PR (a manual end-to-end check, so `judgment` per the overview).
- [ ] **AC5** (judgment) `docs/features/docs-bank.md` lists the dialect (this doc's schema table),
      the decisions (GitHub alerts for callouts, no block ids, `[[KEY]]`, JSON + integer revision), the
      unsupported list and a result table: one row per row of the schema table with the fixture that
      covers it and pass or fail from the suite. The builder decides the table's columns and wording.

## Verification

```sh
bun install
bun run --cwd packages/markdown test
VITE_CONVEX_URL=https://placeholder.convex.cloud VITE_CONVEX_SITE_URL=https://placeholder.convex.site \
  bun run --cwd apps/fullstack-fn-and-convex build   # regenerates routeTree.gen.ts; commit it
bun run format
bun run verify
```

Commit `bun.lock` with the new package and dependencies.

Before the change `packages/markdown` does not exist (O4 baseline: fails); after it the suite passes.

## Stop and escalate if

- `@tiptap/extension-list@3.35.2` does not export `TaskList`/`TaskItem`, or `@tiptap/extension-table`
  does not export `TableKit`.
- `getSchema` from `@tiptap/core` needs a DOM in Vitest (`environment: "node"`).
- Any schema row cannot pass the file direction without changing the dialect: report the row
  and the failing fixture; the dialect is an owner decision.
