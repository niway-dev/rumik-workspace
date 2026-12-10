---
title: Docs bank
description: The Markdown dialect and the Markdown to editor round trip that the documents design rests on; today a spike package and a dev screen
lastVerified: 2026-12-09
paths:
  - packages/markdown
  - apps/fullstack-fn-and-convex/src/routes/dev/markdown.tsx
  - apps/fullstack-fn-and-convex/src/components/markdown-round-trip.tsx
---

## What it does

Defines the Markdown dialect that Rumik documents use and proves that a document survives editor to `.md` file to editor. The documents design stores a document as ProseMirror JSON and mirrors it to a `.md` file; if a block did not survive that trip, the mirror would corrupt documents. This is the first spike of that design.

**What is built:** the `@rumik/markdown` package (the editor schema, the two converters, the typed import error and the round-trip suite) and the dev screen `/dev/markdown`. **What is not built:** storing documents and revisions, the mirror that writes the `.md` files, and the classifier that tells an edit made in a file from one made in the editor. None of those exist on this branch; this page describes only the spike.

## How it works

- `packages/markdown` exports `markdownToProsemirror(markdown)`, `prosemirrorToMarkdown(doc)`, the Tiptap `editorExtensions`, the ProseMirror `editorSchema` built from them, and `UnsupportedMarkdownError`. A document is `{ frontmatter: string | null, content: JSONContent }`, where `content` is a ProseMirror `doc`.
- Parsing is `unified` with `remark-parse`, `remark-gfm` and `remark-frontmatter`, plus two small transforms: `remark-callout.ts` turns a GitHub alert blockquote into a `callout` node, and `remark-wiki-link.ts` turns `[[KEY]]` in text into a `wikiLink` node. `from-markdown.ts` maps the resulting tree to ProseMirror JSON. `to-markdown.ts` is the inverse, with fixed `remark-stringify` options (`-` bullets, `_` emphasis, `**` strong, `---` rules, fenced code) so the same document always writes the same bytes.
- Importing does not drop a construct silently: the first construct outside the dialect throws `UnsupportedMarkdownError`, which carries the 1-based `line` and a `construct` (the mdast node type or a specific reason such as `callout:INFO`), and nothing is imported. "First" is by position in the file: a probe put a raw HTML block before and after one example of every other reason in the tables below, and the earlier one was always the one reported. This is about constructs. Some text is changed on purpose or by a known limit, and the Gotchas list each case (an escaped bare address becomes text, a hand-written `- [ ]` becomes an empty task item, a leading `---` pair becomes frontmatter, the `<` and `>` around an email in link text).
- An empty document is exactly one empty paragraph, in both directions: `""` parses to it, and a document that holds only it serializes to `""` (or to the frontmatter block alone). A non-empty document ends with one `\n` when its last block is not an empty paragraph. An empty paragraph is written as a blank line, so `[paragraph("a"), paragraph()]` writes `a\n\n`, and the empty paragraph does not come back (see Gotchas).
- Frontmatter is the raw YAML between the two `---` lines, with LF line endings and trailing newlines trimmed. It is not editor content.

### The dialect

| Node or mark                                                                                                | Markdown                                                                                                                                                   |
| ----------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| heading 1 to 6, paragraph, hardBreak                                                                        | `#` to `######`; a hard break is `\` plus a newline                                                                                                        |
| bulletList, orderedList (`start`), taskList (`checked`)                                                     | `- `, `1. `, `- [ ] ` and `- [x] `                                                                                                                         |
| blockquote                                                                                                  | `> `                                                                                                                                                       |
| callout `{ kind, title }` (`kind` is note, tip, important, warning or caution; `title` is a string or null) | `> [!NOTE]`, `> [!TIP]`, `> [!IMPORTANT]`, `> [!WARNING]` or `> [!CAUTION]` on the first line, the title after the marker                                  |
| codeBlock `{ language }`                                                                                    | fenced with backticks and the language                                                                                                                     |
| horizontalRule                                                                                              | `---`                                                                                                                                                      |
| table, tableRow, tableHeader, tableCell                                                                     | GFM table; the first row is the header; no alignment                                                                                                       |
| image `{ src, alt, title }` (inline)                                                                        | `![alt](src "title")`                                                                                                                                      |
| wikiLink `{ key, label }` (inline atom; `key` matches `/^[A-Z][A-Z0-9]*-\d+$/`)                             | `[[KEY]]`, or `[[KEY\|label]]` with a bare pipe (escaped only inside a table cell); an empty label is written as `[[KEY]]` and reads back as `label: null` |
| marks bold, italic, strike, code, link `{ href, title }`                                                    | `**`, `_`, `~~`, backticks, `[text](href "title")`                                                                                                         |
| frontmatter                                                                                                 | a leading `---`, the YAML, then `---`, kept as the raw YAML string                                                                                         |

Content rules that the schema enforces: a callout holds paragraphs, headings, lists, quotes, code blocks and rules, but no table and no nested callout; a code block holds plain text with no marks; a list item starts with a paragraph. A callout whose only child is an empty paragraph is written as the marker line alone (`> [!NOTE]`).

A callout is a blockquote whose first line is `[!KIND]`. The kind is case-sensitive: `[!note]` and `[!INFO]` are import errors. The rest of the marker line is the title (plain text only); the lines after it are the body.

### Unsupported constructs

These raise `UnsupportedMarkdownError` and nothing is imported. The first group is the dialect's own list; the second group is constructs the importer also rejects because accepting them would silently drop or change content.

| `construct`                                     | Markdown that raises it                                                                                |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `html`                                          | raw HTML, such as `<div>x</div>`                                                                       |
| `footnoteDefinition`, `footnoteReference`       | footnotes (`[^1]: note` and a `[^1]` that has a definition; without one, `[^1]` is plain text)         |
| `linkReference`, `imageReference`, `definition` | reference links and images, and their definitions (`[c]: http://x`)                                    |
| `tableAlign`                                    | a table with any aligned column (`:---:`)                                                              |
| `tableExtraCell`                                | a table row with more cells than the header (a shorter row is padded with empty cells, as GFM says)    |
| `callout:X`                                     | an alert whose kind `X` is not one of the five, or is lowercase (`callout:INFO`, `callout:note`)       |
| any other mdast type                            | the `construct` is the node type                                                                       |
| `callout:markup`                                | a callout title that has marks, links or images                                                        |
| `taskListMixed`                                 | a list where some items have a checkbox and some do not                                                |
| `orderedTaskList`                               | an ordered list of checkbox items (a task list has no numbering)                                       |
| `listItemStart`                                 | a list item that starts with anything but a paragraph, such as `- # h`                                 |
| `codeMeta`                                      | a code fence with an info string after the language (` ```js title=x `)                                |
| `codeWithMarks`                                 | inline code inside bold, italic, strike or a link (the schema's `code` mark excludes every other mark) |
| `emptyLink`                                     | a link with no text (`[](https://x.com)`): a link is a mark on text, so the url has nowhere to go      |
| `tableInCallout`, `calloutInCallout`            | a table or another alert inside an alert (the callout schema holds neither)                            |

### Result table

One row per row of the schema table. "Fixture" is the file in `packages/markdown/src/__tests__/fixtures/`; the result is the test `file direction round-trips <fixture>` from `bun run --cwd packages/markdown test --reporter=verbose`, run on this branch (76 tests in the file, all passing: the 13 file direction tests below, the fixture coverage check, the property test, the typed import error tests, the empty paragraph tests and the regressions). The file direction parses the fixture, writes it, parses it again and checks that both documents are equal, that the written text equals the fixture, and that the fixture produces the node and mark types its row names. The editor direction, `editor direction round-trips arbitrary documents`, also passes: 500 generated documents survive editor to file to editor.

| Schema row                                                                      | Fixture                  | Result |
| ------------------------------------------------------------------------------- | ------------------------ | ------ |
| heading, paragraph, hardBreak                                                   | `headings-paragraphs.md` | pass   |
| bulletList, orderedList (`start: 3`, nested three deep)                         | `lists.md`               | pass   |
| taskList (checked and unchecked, nested)                                        | `task-list.md`           | pass   |
| blockquote (a quote holding a list)                                             | `blockquote.md`          | pass   |
| callout (all five kinds, one with a title)                                      | `callout.md`             | pass   |
| codeBlock (with and without a language)                                         | `code-block.md`          | pass   |
| horizontalRule                                                                  | `horizontal-rule.md`     | pass   |
| table, tableRow, tableHeader, tableCell                                         | `table.md`               | pass   |
| image (alt and title)                                                           | `image.md`               | pass   |
| wikiLink (`[[RMK-12]]`, `[[RMK-12\|label]]`, and the table-cell escape)         | `wiki-link.md`           | pass   |
| marks bold, italic, strike, code, link with title                               | `marks.md`               | pass   |
| frontmatter (YAML plus a paragraph)                                             | `frontmatter.md`         | pass   |
| not a schema row: escaped `*` and `_`, a literal `[[x]]`, lowercase `[[rmk-1]]` | `escaping.md`            | pass   |

The typed import error has its own tests, `unsupported constructs raise a typed import error` (every construct in the table above, checked for `line` and `construct`) and `reports the first unsupported construct in document order`; both pass. Three small cases the property test found are kept as regressions: an ordered list that does not start at 1 after a paragraph, a strike-through that closes after punctuation, and a leading rule with no closing frontmatter fence.

### The dev screen

`/dev/markdown` (the route is `apps/fullstack-fn-and-convex/src/routes/dev/markdown.tsx`, the screen is `src/components/markdown-round-trip.tsx`) shows a Tiptap editor beside a Markdown text area. Editing either side updates the other; an unsupported paste shows the error's `line` and `construct`. It needs no account, so it sits outside `_authenticated`, and its `beforeLoad` throws `notFound()` when `import.meta.env.PROD` is true, so a production build answers 404. The route loads the screen through `lazy(() => import(...))` behind `import.meta.env.DEV`, so a production build drops the editor: before this, `dist` held `markdown-*.js` chunks of 1.4 MB (server) and 592 KB (client); now they are 195 B and 68 B. `@rumik/markdown` and `@tiptap/react` stay in the app's `dependencies`, because the dev server and the type-check resolve them from there. To open it, run `bun run dev` in `apps/fullstack-fn-and-convex` and visit `http://localhost:3004/dev/markdown`.

## Decisions

- **GitHub alerts for callouts (`> [!NOTE]`):** the file stays plain Markdown. GitHub and other renderers show an alert or, at worst, an ordinary quote with a visible marker, and no extra syntax needs a parser of its own. _Rejected:_ an HTML wrapper such as `<div data-callout>` (the importer rejects raw HTML, so a file could not carry it), and any custom block syntax (every other Markdown reader would show it as text). _Reopen when:_ the product needs a callout feature the five alert kinds and a one-line plain-text title cannot express, such as a rich title or an icon.
- **No block ids in the file:** a block has no identity in the `.md` text, so a person editing the file sees only their own words. Anything that must point at a block does it from the stored JSON. _Rejected:_ an HTML comment before each block (`<!-- id -->`), which clutters the file and is lost when someone retypes or moves the block. _Reopen when:_ a feature must link or comment on a block and the stored JSON cannot give the block a stable identity.
- **Wiki links are `[[KEY]]` or `[[KEY|label]]`:** a key like `RMK-12` is short, readable in the file and typable in any editor, and one pattern (`[A-Z][A-Z0-9]*-\d+`) finds them. A lowercase or malformed key stays plain text instead of becoming a dead link. _Rejected:_ a Markdown link to an internal id URL (unreadable in the file, easy to break when copied). _Reopen when:_ links must point at something that has no key.
- **Documents are stored as a ProseMirror JSON snapshot plus an integer revision, not a Yjs document:** one writer at a time needs no merge algebra, and the JSON is what this package converts. _Rejected:_ Yjs (a second document format, and a binary state that cannot be read or diffed as text). _Reopen when:_ concurrent editing of one document body is needed. This decision records the design; nothing stores documents yet.
- **Import fails loudly instead of dropping content:** a file with a construct outside the dialect raises a typed error with its line, so the mirror can refuse the file rather than corrupt the document. _Rejected:_ keeping unknown constructs as raw text or HTML nodes (the editor could not show them, and a later edit could lose them). _Reopen when:_ a construct that people write often needs to be supported.
- **Output is canonical, not a copy of the input:** the serializer fixes the markers and spacing, so two writes of the same document are identical, and fixtures are written in that form. A hand-written file may change in whitespace and markers after its first save. _Rejected:_ preserving the original text byte for byte (needs a source map beside the JSON). _Reopen when:_ file diffs from the mirror turn out too noisy for the people who edit files.

## Gotchas

- **The `code` mark excludes every other mark:** the editor cannot make bold code, and an import of inline code inside bold, italic, strike or a link raises `codeWithMarks`.
- **An empty paragraph is written but not read back:** an empty paragraph next to other blocks writes as blank lines, and the importer reads blank lines as nothing, so `[paragraph("a"), paragraph(), paragraph("b")]` comes back as two paragraphs, and a trailing one leaves the file ending in `\n\n`. A document that is only one empty paragraph is fine (`""`). The property test generates no empty paragraph, heading or code block (except the first paragraph of a task item), so this is a known limit, not fixed.
- **A wiki link label cannot contain `]`:** the label pattern is `[^\]]+` and runs on text after the parser removed backslash escapes, so `[[RMK-1|a]b]]` (escaped or not) comes back as plain text. Importing never produces such a label; only one set from code or the editor attributes does. Known limit; not fixed.
- **An escaped bare address is text, not a link:** the serializer writes plain text such as `https://x.com`, `www.x.com` or `a@b.com` with a backslash (`https\://x.com`), and the GFM autolink transform would link the unescaped text again; the importer turns a link that has no source position back into text. A bare address written without a backslash is still read as a link, as before. A file that escapes one on purpose now gets text.
- **`- [ ]` and `- [x]` with no text are empty task items:** GFM has no empty task item (the parser reads `- [ ]` as a bullet whose text is `[ ]`), and remark-gfm writes an empty one as a bare `-`, which came back as a bullet. The serializer now writes the raw marker and the importer reads a marker the file wrote unescaped as an empty task item; typed text `[ ]` is escaped and stays text. A hand-written `- [ ]` bullet therefore becomes an empty task item, and that makes two hand-written files fail that used to import as text: `1. [ ]` (an ordered list of only such items) raises `orderedTaskList`, and `- a` next to `- [ ]` raises `taskListMixed`.
- **A table's header row is always its first row, and a cell holds one paragraph:** the file has no way to mark a header column or a header that is not on top, so the serializer writes row 0 as the header and every other cell as a plain cell (the importer reads it back that way). The editor schema allows one paragraph per cell, so a cell never holds a list or a second paragraph.
- **Some marks are not written on a node that is not text:** a line break has no formatting, `code` cannot wrap an image or a wiki link, and a link around a wiki link is dropped (a wiki link already is a link). The serializer leaves those marks out instead of writing something the importer reads back as a different document.
- **Two text patterns the property test does not generate, because upstream writes them wrong:** a backslash in text followed by a letter that the serializer must write as a character reference (`aa\a` next to a bold wiki link comes back as `aa&#x61;`), and `<1@a>` as the text of a link (`[<1@a>](https://example.com/a)` reads back as the text `1@a`, because `remark-stringify` does not escape it there and the parser reads an email autolink; in plain text, headings, cells and marks the serializer writes `<1\@a>` and it survives). Both are rare and neither is fixed: a fix needs an `unsafe` pattern in the stringify options.
- **A valid key typed as plain text becomes a wiki link after a round trip:** the serializer writes the text as `\[\[RMK-1]]`, the parser removes the backslash, and the wiki-link transform then sees `[[RMK-1]]`. Text such as `[[rmk-1]]` (not a valid key) and `[[x]]` stays text. Known limit; not fixed.
- **A leading `---` followed by a later `---` line is read as frontmatter:** `---\n\ntext\n\n---\n\nmore` parses with the frontmatter `\ntext`, and the rule at the top is gone. A `---` that never closes is a rule, as expected. Owner decision pending: write a leading rule as `***`, or treat a `---` followed by a blank line as not frontmatter, or accept it as a limit.
- **`hardBreak` survives in a level 1 or 2 heading but not in a heading from level 3 to 6 or in a table cell:** the first two are written as a setext heading (`a\` then `b` then `=`), which keeps the break; in the others it is written as a space. Writing `<br>` would be a change to the dialect.
- **Adjacent blocks of one kind are not generated by the property test:** two bullet lists, two ordered lists, two quotes or two callouts in a row are kept out of the generated documents. A direct check on this branch showed the serializer keeps each pair apart (it alternates the list marker, and a blank line separates quotes), but no test covers it, so treat it as unverified. A leading rule followed by another rule is not a pair of blocks that fails here: it is the frontmatter case above.
- **`/dev/markdown` is a 404 in a production build, on purpose:** run it with `bun run dev`. The screen is not in the production bundle (see The dev screen), so nothing there needs to be removed before a deploy.
