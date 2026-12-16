# Rumik design v7 (creation flows, notes and board drag and drop)

## 1. One-minute block

v7 adds interaction design on top of the v6 baseline. It covers the four ways a person writes into Rumik (a doc page, the issue composer, notes and comments, a `.md` import), cross-column drag and drop on the board, and one matrix that gives every input surface the same rules. It changes no token and no screen layout from v5 or v6.

- **Status:** approved (owner GO 2026-12-16). v5 and v6 stay frozen in [`../v5/`](../v5/README.md) and [`../v6/`](../v6/README.md).
- **Artifact:** [`artifact.html`](artifact.html) is one self-contained file: inline CSS and JavaScript, no dependencies and no network. Open it in a browser. It has five tabs (Docs page, Issue composer, Notes & uploads, Kanban, Input matrix), the three v5 themes (Obsidian, Pitch, Paper) and the four accents. Every tab has a notes rail that tags each rule with where it comes from.
- **Companion spec:** [`../../specs/2026-12-16-board-drag-and-drop-and-notes-design.md`](../../specs/2026-12-16-board-drag-and-drop-and-notes-design.md) turns the Kanban tab into an implementation plan, with acceptance criteria. It also holds a layered backlog for notes and `.md` upload.
- **Design language, unchanged:** "Calm Technical Craft", Obsidian × Linear × Superhuman Docs. Tokens come from [`packages/tokens/stylex/v5.stylex.ts`](../../../packages/tokens/stylex/v5.stylex.ts) and [`packages/tokens/css/theme.css`](../../../packages/tokens/css/theme.css), copied by value into the artifact. The repository has no `design-brief`, so the v5 code is the reference.

Every rule in the notes rails carries one of five tags. The tag says where the rule comes from, so a proposal is never mistaken for a decision.

| Tag | Meaning                                                                                                                                                 |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S   | Shipped on `main`.                                                                                                                                      |
| B   | Built or specced on an open branch (the docs editor on `feat/docs-editor`, the issue composer on `design/issue-composer` and `feat/issue-composer-ui`). |
| O   | Owner direction, given in the request for this package.                                                                                                 |
| P   | v7 proposal, made here and not yet accepted.                                                                                                            |
| ?   | Open question for the owner.                                                                                                                            |

### What changed from v6

| Area           | v6                                    | v7                                                                                                                                         |
| -------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Doc page       | Static editor mockup in a desktop tab | Live mock: `/` menu with preview, `@`, `#`, `[[`, Markdown shortcuts, solo block moves, `/new` with a live duplicate warning, derived tags |
| Issue creation | Not drawn                             | Composer modal from `+ New issue`, `C` or ⌘K: chip pickers, framed description, image chips, Private draft switch, Create more             |
| Comments       | Bare textarea on `main`               | Framed composer with Markdown, triggers, edit and delete, offline and read-only states                                                     |
| `.md` import   | Not drawn                             | Dropzone, typed frontmatter preview, destination, strict validation by line and construct, private draft by default                        |
| Board          | Static columns                        | Pointer and keyboard drag and drop, insertion line, Draft mode moves, leases, offline queue, peek with description and notes               |
| Input surfaces | Per-screen styling                    | One matrix: seven surfaces, their anatomy, states and save, undo and trigger contract                                                      |

### Decisions

Owner direction and proposals are separate tables. Nothing in the second table is decided until the owner accepts it.

**Owner direction (given):**

| #   | Decision                                                                                                                                                                                                                                                                                                 | Why                                                                                                                               | Rejected                                                                                   | Reopen when                                                                    | Lands in                             |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ | ------------------------------------ |
| O1  | A doc body is a **page** (Notion style): no border, no focus ring, and no vertical blue bar in normal themes; hovering or focusing a block reveals only the subtle `+` and `⋮⋮` controls plus the caret (forced-colors keeps a high-contrast `Highlight` cue).                                           | Writing feels calm like Notion; a vertical blue bar collided visually with the 6-dot handle.                                      | A boxed editor, a focus ring, or a permanent vertical accent bar in light/dark themes      | High-contrast accessibility audit requires an extra cue outside forced-colors. | `docs/features/docs-bank.md`         |
| O2  | An issue description in the **Composer modal** is borderless compact Markdown + images (shared `DescriptionEditorView`, live Markdown shortcuts, terminal code snippets, paste/drop/attach images, **no** draggable block handles and **no** heavy `/` menu). In the **Peek**, it stays a compact field. | Fast issue capture needs live Markdown and screenshots without modal clutter or a 68px block gutter.                              | Plain raw textarea in the composer, or full draggable block handles inside a compact modal | Issue modals grow into full-page document editors.                             | `docs/features/issues.md`            |
| O3  | Amber dashed means private; green means live and Publish; cyan means agent; orange means Urgent only.                                                                                                                                                                                                    | v5 colour grammar; each colour has one meaning.                                                                                   | Accent-coloured draft states                                                               | A new state needs a colour none of these covers.                               | `docs/features/web-ui-and-tokens.md` |
| O4  | The accent never fills a button; the main action is ink.                                                                                                                                                                                                                                                 | v5 rule; the accent stays for focus and selection.                                                                                | Accent primary buttons                                                                     | Never, unless the token set changes.                                           | `docs/features/web-ui-and-tokens.md` |
| O5  | Board moves in Draft mode are private until Publish; the docked bar shows the count.                                                                                                                                                                                                                     | Matches v5 private drafts: try a plan, review the diff, publish once.                                                             | Moves always live                                                                          | Teams never use Draft mode for board planning.                                 | `docs/features/issues.md`            |
| O6  | Code blocks show a compact header with a language selector (`bash`/`sh` first for terminal commands) and a hover/focus Copy button; Docs `/` adds `/terminal`, `/bash`, `/shell` aliases inserting a `bash` code block.                                                                                  | Human + AI agent teams paste and run terminal snippets constantly; keeps existing `@rumik/markdown` `codeBlock` schema unchanged. | Plain `<pre>` without language picker or copy action                                       | Executable cells or embedded terminals are requested.                          | `docs/features/docs-bank.md`         |

**Proposals (v7, not yet accepted):**

| #   | Decision                                                                                                                                                   | Why                                                                                                                 | Rejected                                                                          | Reopen when                                                         | Lands in                             |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------ |
| P1  | With manual order, a cross-column move is **one** `updateIssue` patch carrying `statusId` and `sortKey`, the key generated between the visible neighbours. | `updateIssue` already accepts both; one write keeps the outbox, the changeset and undo to one step.                 | A status-only first version (the insertion line would lie); a separate rank table | `sortKey` strings grow long, or two writers collide often.          | `docs/features/issues.md`            |
| P2  | With any other order (priority, due date, updated, created), a move changes the status only; no insertion line is drawn.                                   | The card lands at its sorted place, so a slot would be a false promise.                                             | Writing a `sortKey` that the view ignores                                         | Users expect a manual override inside a sorted view.                | `docs/features/issues.md`            |
| P3  | Drag uses pointer events, not the HTML5 drag API; one shared `IssueBoard` in `@rumik/web-ui` serves web and desktop.                                       | Tauri's file-drop handler breaks HTML5 drag and drop on Windows; one board avoids two behaviours.                   | HTML5 DnD; separate boards per app                                                | Tauri fixes the conflict and a library is needed for other reasons. | `docs/features/web-ui-and-tokens.md` |
| P4  | Every pointer action has a keyboard path: Space lifts, arrows move, Space drops, Esc cancels; `M` opens Move to… with keys 1–5.                            | WCAG 2.1.1 and the keyboard-first product promise.                                                                  | Pointer-only drag                                                                 | Never.                                                              | `docs/features/issues.md`            |
| P5  | A human may move a leased card after a confirm: Move anyway, Release lease and move, Cancel.                                                               | The server checks leases only on cross-team moves; a confirm makes the conflict visible without blocking.           | Silent move; hard block                                                           | Agents lose work to human moves.                                    | `docs/features/agents.md`            |
| P6  | Comments get a framed composer: Markdown subset, `@` `[[` `#` triggers, ⌘↵ send, edit and delete on your own comments.                                     | The bare textarea gives no mentions or links; a frame matches the field grammar.                                    | Reusing the borderless docs editor                                                | Comments need block content (tables, code blocks).                  | `docs/features/issues.md`            |
| P7  | A `.md` import goes to a private draft by default; publishing to a team uses the green button and names who will read it.                                  | An import is often a dump to review; a private default prevents an accidental broadcast.                            | Team folder as default                                                            | Imports are mostly curated, final documents.                        | `docs/features/docs-bank.md`         |
| P8  | A file that fails validation is blocked whole and named by line and construct; the other files still import.                                               | Matches `UnsupportedMarkdownError`: nothing from a bad file is imported, and one bad file should not block a batch. | Partial import of a bad file; failing the whole batch                             | Users ask to import a file and drop what it can't hold.             | `docs/features/docs-bank.md`         |
| P9  | Writing surfaces never take the focus ring: pages show caret and cue, fields change their border. Controls, cards and dropzones keep the 2px outline.      | One focus grammar across the app; rings on text areas are noise.                                                    | Ring on every focusable element                                                   | An accessibility audit finds a field whose focus is not visible.    | `docs/features/web-ui-and-tokens.md` |

### Open questions

1. **Esc in the composer with text typed.** The mock keeps the text for the next open, and Cancel discards it. Should Esc discard instead?
2. **Leased cards.** Confirm and allow (the mock), or block until the lease ends?
3. **Comments while offline.** The mock disables Send and keeps the text, as the desktop app does today. Should comments queue in the outbox instead?
4. **Frontmatter on import.** The typed parser reads `title`, `status`, `tags`, `owner`, `icon`, `id` and `key`. The mock applies only the title. Should `status` and `tags` apply too? (`id` and `key` must never apply: an import makes a new document.)
5. **Images in comments.** They need an attachment root per comment; the composer spec puts them out of scope. When do they land?
6. **Description edits in Draft mode.** The mock saves them live and says so. Should Draft mode hold them too?

### Out of scope

- App code. This is a design package and a spec; no component in `apps/` or `packages/` changes.
- Backend or storage changes. Where the spec needs one (for example a lease check on `updateIssue`), it is marked as a proposal.
- Multi-select drag, swimlanes and drag between teams.
- Images in comments and in docs bodies.
- Mobile layouts. The artifact is responsive down to about 820px, but touch drag is not designed.

## 2. Integrity

| File            | sha256                                                             |
| --------------- | ------------------------------------------------------------------ |
| `artifact.html` | `959b8e1d46dbfacb3fcf5921da6ab583f404f8e47371c30aca4d965c385222f7` |

### Screenshots

Captured from `artifact.html` in headless Chromium at 1440 × 1000. They show sample data, not the app.

| File                               | Shows                                                         |
| ---------------------------------- | ------------------------------------------------------------- |
| `screenshots/1-docs-slash.png`     | Doc page, Obsidian: `/` menu with its preview beside the list |
| `screenshots/2-composer-draft.png` | Issue composer with Private draft on                          |
| `screenshots/3-notes-import.png`   | Comments composer and a blocked `.md` file                    |
| `screenshots/4-board-dragging.png` | A card mid-drag: ghost, placeholder, insertion line           |
| `screenshots/4-board-draft.png`    | Draft mode: amber cards, the docked bar and the diff          |
| `screenshots/5-matrix-paper.png`   | Input matrix in Paper with the Draft state forced             |

## 3. Input interaction contract

Seven surfaces write text into Rumik. They follow one grammar, so a person who learns one knows the others. The Input matrix tab shows each surface in every state at once.

### 3.1 Tokens

Values come from `v5.stylex.ts`. Names below are the CSS variables the artifact uses.

| Token                                         | Use                                                         |
| --------------------------------------------- | ----------------------------------------------------------- |
| `--line` / `--line2`                          | Field border at rest / on hover and focus                   |
| `--acc`                                       | Focus outline on controls, insertion line, caret, selection |
| `--acc-soft`                                  | Drag-over fill on dropzones and comment composers           |
| `--hov`                                       | Active row in any list or popover                           |
| `--dline` / `--dwash` / `--dink` / `--dbadge` | Private draft: dashed border, tint, text, badge             |
| `--live`, `pub`/`pubInk`                      | Live state and the Publish button                           |
| `--agent`, `--agent-bg`                       | Agent lease chip and agent authors                          |
| `--danger`                                    | Errors and destructive confirms                             |
| `--col`                                       | Read-only and offline field fill; board columns             |

Radii: 4, 5, 6 (field), 8 (card, comment composer), 10 (column, popover, draft bar, dropzone), 12 (modal, ⌘K), 999 (pills). Type: Inter 13 for UI, JetBrains Mono for keys, doc body 16/1.6, doc title 32, H1–H4 28/23/19/17, peek description 13.5/1.55.

### 3.2 Focus grammar

| Kind    | Surfaces                                         | Focus shows as                                                                  |
| ------- | ------------------------------------------------ | ------------------------------------------------------------------------------- |
| Page    | Doc body, doc title, composer title              | The caret, plus the 2px block cue in the doc body. No box.                      |
| Field   | Peek description, composer description, comments | Border `--line` → `--line2`. No ring.                                           |
| Control | Buttons, chips, cards, dropzones, tabs           | 2px `--acc` outline, 1px offset, keyboard focus only.                           |
| Popover | ⌘K, `/`, `@`, `#`, `[[`, chip pickers            | Focus stays in the input (`aria-activedescendant`); the active row has `--hov`. |

### 3.3 States

| State     | Page                                        | Field                                                | Dropzone                                                 |
| --------- | ------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------- |
| Hover     | Gutter shows `+` and the 6-dot handle       | Border `--line2`                                     | `--acc` border, `--acc-soft` fill                        |
| Focus     | Caret and cue                               | Border `--line2`                                     | 2px outline                                              |
| Error     | Inline message under the block; text kept   | `--danger` border and message                        | `--danger` border; the file row names line and construct |
| Read-only | Text selectable; no gutter                  | `--col` fill, no border, message                     | Dimmed, not clickable                                    |
| Offline   | Edits go to the local draft and merge later | Peek description read-only, with the shipped message | Refused: documents are created live                      |
| Draft     | Private draft document: amber scope         | Dashed amber border and tint                         | Lands in a private draft by default                      |

### 3.4 Triggers

| Trigger            | Doc body                                      | Doc title | Composer description | Comments         | Peek description |
| ------------------ | --------------------------------------------- | --------- | -------------------- | ---------------- | ---------------- |
| `/`                | Block menu with preview                       | —         | —                    | —                | —                |
| `@`                | Documents and People                          | —         | People               | People           | Planned          |
| `#`                | Tags (letter first; hex colours never)        | —         | —                    | Tags             | —                |
| `[[`               | Documents; Create from an exact title         | —         | Documents            | Documents        | Planned          |
| Markdown shortcuts | `#`–`####`, `-`, `1.`, `[ ]`, `>`, `---`, ``` | —         | —                    | Rendered on send | —                |

In every popover, ↑↓ move, Enter or Tab picks, and Esc closes the popover and keeps the typed text.

### 3.5 Save, submit and undo

| Surface               | Saves                                      | Undo                                              | Offline                                                   |
| --------------------- | ------------------------------------------ | ------------------------------------------------- | --------------------------------------------------------- |
| Doc body              | Auto-save while typing; blur flushes       | Per typing burst; a block move is one step        | Local draft, merged on reconnect (shipped)                |
| Doc title, properties | Title on blur or Enter; a property on pick | Text undo; a property pick offers Undo in a toast | Saves on reconnect                                        |
| Issue composer        | Nothing until ⌘↵                           | Native text undo                                  | Live create waits in the outbox; images need a connection |
| Peek description      | On blur                                    | Native until blur                                 | Read-only (shipped message)                               |
| Comments              | ⌘↵ sends; a retry reuses the operation id  | Edit or delete after sending                      | Send disabled, text kept (shipped on desktop)             |
| `.md` import          | Nothing until Import                       | Remove a file before import                       | Refused                                                   |
| Board move            | On drop: one `updateIssue` patch           | Draft mode: Discard; live: move back              | Queued in the outbox, footer shows the count              |

### 3.6 Web and desktop parity

| Behaviour                 | Web                                | Desktop (Tauri)                                                 |
| ------------------------- | ---------------------------------- | --------------------------------------------------------------- |
| Board drag                | Pointer events                     | Pointer events; the webview's HTML5 drag API is not used        |
| File drop on `.md` import | DOM `drop` event                   | Tauri drag-drop event (native paths), then the same import flow |
| Offline                   | The tab shows offline; writes fail | The replica keeps working; live writes queue in the outbox      |
| Shortcuts                 | ⌘ on macOS, Ctrl elsewhere         | Same; ⌘N opens the composer (desktop only)                      |
| Draft mode                | Same bar and rules                 | Same bar and rules                                              |

## 4. Mocked versus inert

The artifact mocks behaviour with in-memory sample data. Writes, revisions, uploads and sync are simulated with timers. Nothing persists after a reload. The fractional keys on the board are numbers that stand in for `generateKeyBetween` from `fractional-indexing`.

## 5. How this was built

Written by hand as one HTML file: CSS first (tokens copied by value from `v5.stylex.ts`), then the markup, then one script in an IIFE. It was checked with `node --check` on the extracted script and a headless Chromium walkthrough (Playwright) that exercises every tab: the `/` and `#` menus, the `/new` duplicate warning, the composer with ⌘↵, ⌘K, comment triggers, the import of three sample files, a pointer drag, a keyboard move, a leased card, Draft mode with the diff, offline peek, the matrix states and the Paper theme at 1440px and 820px. The walkthrough logged no console errors and no horizontal overflow.
