# Docs editor — write, connect and rearrange

**Status** Proposed · 15 December 2026 · Web and desktop · Baseline `75c3244`

## Summary (one minute)

A new document should feel like a page from the first keystroke. Align the title, properties and body. Remove both rectangles around the text. Keep the cursor, a quiet keyboard focus cue and contextual controls. Type `## Plan` for a heading, `#launch` for a tag, `@Plan` for a document or person, and `/` to discover actions. Create a separate document without leaving the sentence. Reorder whole blocks once moving them is safe under simultaneous editing. Keep the shared Tiptap editor, ProseMirror JSON, Convex authority and Markdown mirror.

**Owner direction** comes from the eight supplied screenshots and the writing session. The interaction details, release order and defaults below are proposals. No implementation or deployment is implied.

## What changes

| Area       | Current evidence                                                                                                   | Proposed result                                                                                               |
| ---------- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| Page       | The first three captures show a short bordered field, a second blue rectangle on focus and an inset first line.    | Continuous writing surface through the remaining viewport.                                                    |
| Markdown   | A large heading and literal `#dadwd` coexist. The inspector still says “No headings yet”.                          | Explicit rules for typing and paste. Outline follows local headings immediately.                              |
| Commands   | The shared view mounts `editorExtensions`. The reference menus show actions the schema can already represent.      | One searchable menu for keyboard and pointer.                                                                 |
| Tags       | The properties strip writes `doc.tags` through `updateDoc`.                                                        | Suggest tags in prose and make their relationship to properties explicit.                                     |
| References | Wiki nodes already encode document and issue keys. A writer can click a parsed ghost to find or create a document. | Select the exact destination, navigate, or explicitly create and link. Add people as a separate result group. |
| Blocks     | The body is already an ordered tree. The schema disables dropcursor and gapcursor.                                 | Move top-level nodes with a handle or keyboard.                                                               |

### Evidence and limits

- [Shared view](../../packages/web-ui/src/components/rumik/description-editor-view.tsx) uses a 1 px border, 6 px radius, 96 px minimum height, 13.5 px type and 8 × 10 px padding. [Desktop base styles](../../apps/desktop-tauri/src/assets/base.css) apply a 2 px focus-visible outline with a 2 px offset. Check computed styles on the editable element and wrapper in each client before changing selectors. The captures establish the symptom.
- [Web](../../apps/fullstack-fn-and-convex/src/components/docs/docs-screen.tsx) and [desktop](../../apps/desktop-tauri/src/features/docs/docs-screen.tsx) feed saved body data to `extractOutline`. A stale snapshot is one possible explanation. Compare the live node type, saved revision and inspector after blur and reload before diagnosing it.
- [Schema](../../packages/markdown/src/schema.ts), [wiki node](../../packages/markdown/src/wiki-link.ts), [key and title grammar](../../packages/markdown/src/links.ts) and [Docs contract](../features/docs-bank.md) distinguish stored content, imported syntax and interactive input. Parsing a file does not prove that typing or pasting the same characters creates a node. Markdown reference definitions and footnotes are separate from Rumik wiki links.
- On 15 December, `cd packages/markdown && node_modules/.bin/vitest run` passed 161 tests in eight files in the main checkout. The package had no diff against the baseline. This verifies the existing converter suite only. The app session is owner evidence. New interactions, accessibility, timings and concurrent moves remain untested.

## Writing surface

Use the current theme and typography tokens. Keep the explorer, header, inspector and one properties strip. Preserve status, owner, linked ticket, scope and tags. Let properties wrap or collapse before squeezing the text. Avoid a second Properties section. The pink rectangles in the references are annotations.

- Start with a centered 72–80 character measure, 16 px body, 1.6 line height, 8 px between paragraphs, 24 px before sections and 8 px after. Try 32 px title and 28/23/19/17 px H1–H4. Keep H5–H6 distinguishable by weight and spacing. Verify at narrow widths and 200% zoom. Scroll wide code and tables locally.
- Give Docs a dedicated presentation option. Remove frame, radius, inset and focus shadow only on the Docs body wrapper and editable root. Keep other controls and issue descriptions unchanged. Show a visible caret and a short accent line in the active block margin on keyboard focus, with a system-color fallback in forced colors. Keep selection, spellcheck and collaborator cursors visible.
- Clicking blank space below the last line places the caret at the end. Allow a paragraph after a terminal table or rule. Focusing alone must never save an empty revision. On an empty editable page show “Type / for commands” once. Hide it on input, composition or read-only state. Tab from title through properties into the body and back out without a trap.
- Derive the writer’s outline from the current editor document, including undo and remote steps. Update on document changes, skip selection-only changes and avoid a second save. Selecting an entry scrolls to its current heading, even with duplicate names. Clear local state on document switch.

## Input contract

**Example.** In a new Core document, type `## Release plan`, press Enter, then write `Review @Runbook with @Ana #launch`. Choose a specific Runbook by key and Ana from People. The heading appears in Outline, the document opens by key, and the tag filters related docs. A literal email or code sample stays intact.

### Markdown and commands

At the beginning of a paragraph, one to six hashes followed by a space create the matching heading. A single hash waits for the next character. Multiple hashes suppress tag suggestions. Seven hashes stay literal. Enter after a heading starts body text. Shift+Enter adds a soft visual break subject to the [documented export limits](../features/docs-bank.md). Backspace at the start can restore a paragraph. Undo reverses a shortcut in one step.

| Menu entry                     | Typed equivalent or action                                                                               |
| ------------------------------ | -------------------------------------------------------------------------------------------------------- |
| Text                           | Convert the current compatible block to a paragraph                                                      |
| Heading 1–4                    | `# ` through `#### `. Find H5 and H6 by search too                                                       |
| Bulleted list, Numbered list   | `- ` or `* `, and `1. `                                                                                  |
| To-do list                     | `- [ ] ` or `- [x] `. Also recognize the checkbox after the bullet rule has fired                        |
| Quote                          | `> `                                                                                                     |
| Divider                        | `---` then Enter on a line of its own                                                                    |
| Code block                     | Three backticks, optional language, then Enter                                                           |
| Link to document, New document | Open the same picker or creation flow as @                                                               |
| Mention person, Tag, Link      | Open the corresponding picker or edit a safe URL on selected text                                        |
| Table, Callout, Image URL      | Follow-up commands after dialect and URL checks. Keep the first row as header and one paragraph per cell |

Support bold, italic, strikethrough, inline code and inline Markdown links on closing delimiters. Keep platform formatting shortcuts. Enter continues a list, an empty item exits it, Tab and Shift+Tab indent and outdent only in supported list contexts. Never interpret triggers inside code, URLs, emails, escaped text or active IME composition. Test punctuation, accents and multiword queries.

Offer explicit **Paste as Markdown** using the shared parser. Parse the whole fragment before replacing a selection. On unsupported syntax preserve the selection and offer literal paste. Keep ordinary paste for plain text and compatible rich content. Never apply pasted frontmatter as permission, title or tag changes. Canonical Markdown can normalize whitespace. Compare semantic output in tests.

Open `/` at the start of a block. Filter by localized name, aliases and syntax. Display icon, name, shortcut and a restrained selected row. Show an example beside the menu only when space permits. Anchor to the caret, flip above as needed and keep the selected row visible. Use the same behavior for @ and #. Announce groups, active option, loading, empty and error states. Keep focus in the editor. Arrows navigate, Enter or click commits, Escape dismisses and preserves typed text. Ignore stale results after cursor movement, document change or cancellation. Replace only the trigger range. Hide invalid conversions and all write actions in read-only mode.

### Tags, people and documents

1. **#topic** starts after whitespace or at paragraph start with a letter or digit. Allow Unicode letters, numbers, hyphens and underscores. Offer visible tags, deduplicated case-insensitively, then an explicit new value. Leave the token as ordinary Markdown text and decorate matching ranges. Clicking filters readable documents. Derive inline tags from eligible text, union them with manual properties for filtering and distinguish their origin. Removing the last occurrence removes only the derived tag. Never rewrite manual tags from the body. Exclude code, links, colors such as `#ff00aa` and issue-like numeric fragments by default. Test numeric-only tags before adopting that exclusion.
2. **@** groups Documents and People. Prioritize recent readable docs, then title or key matches. Show title, folder, scope and key to distinguish duplicates. Show only permitted members with enough context to disambiguate. A mention grants no access and sends no notification by default. Use a stable member identity. Before enabling People, validate a versioned, reversible Markdown representation with renamed, removed and private members. Plain `@Ana` alone cannot identify a person. Keep literal text if cancelled.
3. **Existing document.** `@Runbook`, `/link` and `[[` share a picker. Selecting DOC-42 inserts a wikiLink with key DOC-42, serialized as `[[DOC-42]]`. Resolve the current title for each reader. Preserve intentional `[[DOC-42|alias]]` text. Click or keyboard activation opens the target and Back restores source position. A rename keeps the link. A missing or inaccessible target gets a neutral unavailable state without fetching or embedding a private title. Respect existing issue keys and backlink permissions.
4. **Create separately.** Offer “Create ‘Runbook’” as a deliberate action, including via `/new`. Preview editable title, scope and folder. Default to the source location when authorized and make visibility explicit. Offer a private draft when supported. Never widen access implicitly. Show exact matches first. Confirm once, create through the existing action, insert the returned key, keep writing and offer Open. Undo removes the reference only. Generating prose with AI requires a separate decision about inputs, permission and cost.
5. **Pending reference.** Preserve existing `[[Some Title]]` ghosts and validate typed titles with `isGhostTitle`. Today the resolver prefers the same scope then lowest number. Ask the writer to choose on ambiguity. Never create on partial input, a search error or a reader click. Offline, retain the unresolved text or ghost and require confirmation after reconnect.

## What counts as a movable line?

**Owner direction, 15 December.** Preserve existing editing and synchronization behavior. Treat even a one-line paragraph as a block and account for concurrent changes at that size.

Enter in ordinary prose creates another paragraph with its own handle. A line wrapped by screen width or separated by Shift+Enter stays inside its paragraph. Resizing the window must never change what moves. A list item belongs to its list in the first release. Moving a single item within a list needs separate nesting and numbering tests.

## Should blocks move?

**Yes, starting with whole top-level blocks.** A writer can move a checklist above a paragraph without losing checks, links or indentation. The existing JSON already expresses this order. Separate database rows would add ordering, permission, merge and mirror work without improving that operation.

Hang the controls in a 68px margin before the column, so the title, properties, body, empty hint and focus cue share one left edge and the host's scroller keeps that margin as start padding (read-only keeps it too, so the page never shifts). Reveal + and a six-dot handle on hover or keyboard focus. + inserts below and opens commands. Clicking the handle opens Move up/down, Duplicate and Delete. Support a keyboard menu and announced destination. During drag show a drop line, auto-scroll near edges and cancel with Escape. Provide menu actions on touch. Move lists, quotes, tables and code as units. A heading moves alone. Label this clearly before adding section moves.

A move can be encoded as deletion and insertion. A concurrent edit inside the removed range can disappear even when both clients converge. Validate against current content before commit, map selection and pending anchors, and use one undoable transaction. Cancel on changed source or invalid destination. If the existing OT protocol cannot preserve both edits, disable moves during collaboration and test a second writer joining mid-drag. Start with keyboard moves to validate semantics before adding pointer gestures.

## Decisions under review

| Proposal                              | Reason                                                                          | Reopen when                                                                | Owner doc                              |
| ------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | -------------------------------------- |
| Shared editor with Docs presentation  | Reuse save, collaboration and schema. A global outline reset harms other fields | Another surface needs the page treatment                                   | [UI](../features/web-ui-and-tokens.md) |
| Reuse wikiLink and derive inline tags | Markdown stays readable. Large banks may need a server projection for filters   | Measured reads or stale filters justify indexing                           | [Docs](../features/docs-bank.md)       |
| Keep one body and move nodes          | Avoid per-block persistence and migration                                       | Independent block permissions or durable block references become necessary | [Docs](../features/docs-bank.md)       |

## Execution order

Start with a regression baseline and a two-client experiment before building any move controls. These checks can run alongside the page styling work. Keep the other editor improvements independently releasable if the move experiment fails.

1. Save fixtures with duplicate one-line paragraphs, nested tasks, links, headings and a table. Record current JSON, canonical Markdown, undo behavior, offline recovery and collaboration results. Open and close each fixture without editing. Require zero new revisions and no implicit migration.
2. In two clients open three paragraphs A, B, C. One user moves B after C while the other changes B to B2. Exercise both arrival orders, including a local edit still awaiting server acknowledgement. Accept A, C, B2 or a visibly cancelled move with A, B2, C. Reject a lost edit, duplicate paragraph, silent cancellation or divergent clients. Reload and check the persisted body and exported order.
3. Repeat with two identical paragraphs, a deleted destination, competing moves, a second writer joining, reconnect and undo after a remote edit. Track the original range through changes. Never identify it by text alone. Undo must preserve the other writer's text. A deleted source must stay deleted.
4. Inspect the server version check and client handling of pending steps. A stale-version rejection alone cannot protect an edit that has yet to arrive. If safe transformation cannot be demonstrated, defer collaborative moves. Ship solo moves only if the transition to live editing and offline reconciliation also pass. Keep ordinary editing available in every case.

## Layers and acceptance criteria

| Layer | Deliverable                              | Criteria | Risk   | Depends on                     |
| ----- | ---------------------------------------- | -------- | ------ | ------------------------------ |
| 1     | Docs surface and live outline            | AC1–2    | Low    | —                              |
| 2     | Markdown typing, paste and command menu  | AC3–4    | Medium | 1                              |
| 3     | Document picker, navigation and creation | AC5–6    | High   | 2                              |
| 4     | Tags and member mentions                 | AC7–8    | High   | 2 and approved identity format |
| 5     | Move menu, then drag                     | AC9–10   | High   | 1 and concurrency proof        |

- [ ] **AC1** Capture empty, focused, filled and read-only states on web and desktop. No body rectangle, shifted text or lost keyboard cue. Issue fields retain focus styling.
- [ ] **AC2** Create two identically named headings, rename, move and undo. Outline tracks both immediately and after reload.
- [ ] **AC3** Exercise each shortcut and menu equivalent. Compare normalized JSON after save, Markdown export and import. Unsupported paste leaves the body intact.
- [ ] **AC4** Complete and dismiss each menu by keyboard and pointer near both viewport edges. Code, email, URL, IME and escaped examples stay literal.
- [ ] **AC5** Select between same-title docs in different teams. Rename, revoke and reopen as a second user. Verify picker, title, navigation and backlinks respect access.
- [ ] **AC6** Double submit, lose the response, retry, then undo. Exactly one target survives. A failed insertion exposes a recovery link to the created doc.
- [ ] **AC7** Remove duplicate inline tags across paragraphs. Preserve manual tags through undo, offline reconciliation and mirror edits.
- [ ] **AC8** Two people named Ana remain distinct after export, rename and reimport. No grant, notification or unauthorized directory disclosure.
- [ ] **AC9** Move each supported block first and last, cancel, undo, reload and export. Two clients must retain both the move and concurrent content or safely reject the move.
- [ ] **AC10** A one-line paragraph moves independently. Wrapping or Shift+Enter keeps it intact. Every race in the execution plan preserves the accepted edits across both clients, reload and Markdown export.

## Failures this must protect against

- Creation and insertion are separate writes. Existing action wrappers allocate new IDs per call. Reuse the operation and document IDs for one retryable intent. Recheck permission and anchor before replacement. If the originating text disappeared, never replace a nearby identical phrase.
- A shared source may point into a private scope. A stored alias is itself shared text. Never copy a restricted title into an automatic alias, export, search snippet or cached suggestion. Clear results on scope or membership changes.
- [Snapshot validation](../../packages/convex-api/convex/model/children.ts) and [live editing](../../packages/convex-api/convex/docsCollab.ts) have different checks. Exercise both, including older clients, before emitting any new node. Preserve the 512 KiB body limit and recovery flow. Avoid silent truncation.
- Desktop drafts, remote merges and agent edits can invalidate a menu position. Dismiss on document switch, loss of write access, conflict or publish. Never trigger creation from replayed text.

## Validation plan

Run the acceptance cases on a disposable local workspace with two teams, a private draft, a shared document, a reader and two writers. Cover web and desktop, light and dark, keyboard, screen reader and 200% zoom. Save before/after captures and a recording of creation and concurrent reorder. Test the Markdown package, shared view, both Docs screens, guarded Convex reads and writes, OT, offline merge and desktop mirror. Verify server checks with forged IDs and stale permissions.

Measure input-to-paint and suggestion latency at p50/p95 on small and near-limit bodies. Record Convex calls, rows and bytes per search, creation and reorder against baseline. Prefer already authorized metadata, bounded remote results and cancellation. Avoid full-body scans per keystroke and writes on hover. Validate derived tag discovery for unopened docs before promising workspace filters. Record results and approve any indexing cost before rollout.

## Open questions and scope

- Should inline tags affect the properties strip? Default to a separate derived group with a combined filter. A manual-only model is simpler but hides prose tags from discovery.
- Does “generate” include AI-authored text? Default to creating a separate empty linked document. Extraction of selected content and AI drafting remain separate.
- Should mentions notify people? Default to silent references until delivery and privacy rules are approved.

Dates, reminders, invitations, executable buttons, nested drag, columns and block databases are outside this proposal. Their appearance in a reference image alone does not establish a requirement.

## Design references

[Notion shortcuts](https://www.notion.com/help/keyboard-shortcuts) illustrate heading prefixes, page mentions and block actions. [Obsidian tags](https://help.obsidian.md/tags) illustrate inline discovery and [internal links](https://help.obsidian.md/links) illustrate title-based linking. Tiptap’s [Suggestion utility](https://tiptap.dev/docs/editor/api/utilities/suggestion) and [Drag Handle](https://tiptap.dev/docs/editor/extensions/functionality/drag-handle) are candidates for a compatibility check against the pinned editor. No new dependency is assumed.
