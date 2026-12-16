# Board drag and drop, notes and `.md` upload

**Status:** approved (owner GO 2026-12-16). Design reference: [`docs/design/v7/`](../design/v7/README.md) (the Kanban, Notes & uploads and Input matrix tabs of `artifact.html`).

## Execution Layers (cs-cook plan)

| Layer | Track                        | Goal                                                                                                                                                                                                                                                               | Criteria                                                                      | Risk      | Base / Depends on                                    |
| ----- | ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------- | --------- | ---------------------------------------------------- |
| A1    | Docs Editor Polish (PR #118) | Address Wachiman review threads on PR #118, switch page focus to Notion style (remove vertical blue bar outside `forced-colors`), and add code-block language header (`bash`/`sh` first) + Copy button + `/terminal`, `/bash`, `/shell` aliases.                   | PR #118 AC1–AC10 + Wachiman threads resolved + Notion focus + code-block copy | 🟡 Medium | Existing branch `feat/docs-editor` (PR #118)         |
| C1    | Kanban DnD                   | Fix `buildBoard` patched `sortKey` in `draft-overlay.ts`; build shared pointer+keyboard `IssueBoard` in `@rumik/web-ui`; wire Web `board.tsx` and Desktop `team-issues-screen.tsx` with outbox, Draft mode, and lease confirm.                                     | AC1–AC5                                                                       | 🔴 High   | `origin/main`                                        |
| C2    | Notes Composer (N1–N3)       | Upgrade `CommentsView` from bare `<Textarea>` to framed Rumik composer (`⌘↵` send, `Esc` blur, safe Markdown, `@`/`[[`/`#` triggers, author Edit/Delete) on Web & Desktop.                                                                                         | N1-AC, N2-AC, N3-AC                                                           | 🟡 Medium | `origin/main` (or stacked after C1)                  |
| C3    | `.md` Upload (U1–U4)         | Dropzone + strict parser validation (`UnsupportedMarkdownError`), private-draft default, create-with-body mutation, frontmatter `title` + opt-in `status`/`tags`, Desktop native Tauri file drop.                                                                  | U1-AC, U2-AC, U3-AC                                                           | 🔴 High   | `origin/main` (after C2)                             |
| D1    | Issue Composer Layer 2       | `createIssue` & changeset `create` op accept optional `description`; Web & Desktop Issue Composer mount shared `DescriptionEditorView` in compact borderless mode (live Markdown + terminal code blocks with copy, NO draggable block handles, NO heavy `/` menu). | Issue Composer AC7–AC9, AC19                                                  | 🟡 Medium | Stacked on `origin/feat/issue-composer-ui` (PR #117) |
| D2    | Issue Composer Layer 3       | Convex `attachments` table, `generateUploadUrl`, `finalize`, claim rule in `createIssue`/`saveBody`, `resolveUrls`, signed `/files/v1/*` HTTP route, cleanup cron, route invariant tests.                                                                          | Issue Composer AC10–AC15                                                      | 🔴 High   | Stacked on D1                                        |
| D3    | Issue Composer Layer 4       | Paste `⌘V`, drop, and attach button `📎` for images in Issue Composer & Issue Peek on Web & Desktop, resolved-URL node view, offline/draft refusal, fold decisions into `docs/features/issues.md`.                                                                 | Issue Composer AC16–AC18                                                      | 🟡 Medium | Stacked on D2                                        |

## Summary

People can move a board card to another column with the pointer or the keyboard, on web and desktop. A move is one `issues:updateIssue` patch that changes the status and, in manual order, the card's place in the column. The same move works offline (it waits in the outbox) and in Draft mode (it stays private until Publish). Leased, read-only, draft-created and still-syncing cards each say why they can't move, or ask first.

The second part is a small, layered backlog for notes: a framed comments composer to replace the bare textarea, and a `.md` import into the docs bank.

| #   | Decision                                                                                                                                                                 | Why                                                                                                                                                  | Reopen when                                                                    | Lands in                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ------------------------------------ |
| 1   | One shared `IssueBoard` (with `BoardColumn` and `BoardCard`) in `@rumik/web-ui`; the web `Board` and the desktop inline board both render it.                            | Two boards would drift in drag behaviour and accessibility; the web `Board` props are already presentational.                                        | The two apps need different board layouts.                                     | `docs/features/web-ui-and-tokens.md` |
| 2   | Drag uses pointer events (own code or dnd-kit), never the HTML5 drag API.                                                                                                | Tauri's default `dragDropEnabled` captures drags for file drop and breaks HTML5 drag and drop on Windows.                                            | Tauri stops intercepting HTML5 drags, and a reason to switch appears.          | `docs/features/desktop-tauri.md`     |
| 3   | In manual order, a cross-column move is one `updateIssue` patch: `{ statusId, sortKey }`, with `sortKey = generateKeyBetween(above, below)` from the visible neighbours. | `updateIssue` already accepts both fields and `sortKey` is already a fractional index; one write is one outbox entry, one changeset op and one undo. | `sortKey` length grows past about 50 characters, or collisions are seen.       | `docs/features/issues.md`            |
| 4   | In any other order (`priority`, `dueDate`, `updatedAt`, `createdAt`), a move sends `{ statusId }` only and no insertion line is drawn.                                   | The view sorts the column, so the drop slot is not where the card will land.                                                                         | Users want a manual tie-break inside a sorted view.                            | `docs/features/issues.md`            |
| 5   | In Draft mode a move appends an `update` op with `baseRev`; `buildBoard` must honour a patched `sortKey`.                                                                | Draft mode is the existing private changeset; today `buildBoard` keeps the base `sortKey`, so a draft reorder would not show.                        | Draft mode is removed from the board.                                          | `docs/features/issues.md`            |
| 6   | A leased card moves only after a confirm (Move anyway / Release lease and move / Cancel). No server change in the first version.                                         | The server checks leases only on cross-team `moveIssue`; a client confirm is enough to make the conflict visible.                                    | An agent loses work to a human move; then add a server check (proposal below). | `docs/features/agents.md`            |
| 7   | Keyboard parity: Space lifts, arrows choose column and slot, Space or Enter drops, Esc cancels; `M`, the context-menu key or right-click opens Move to….                 | WCAG 2.1.1; Rumik is keyboard-first.                                                                                                                 | Never.                                                                         | `docs/features/issues.md`            |

### Adopted defaults (owner GO 2026-12-16)

1. **Leased cards on Kanban:** confirm and allow (Move anyway / Release lease and move / Cancel — Decision 6).
2. **Dropping into Done:** direct move, no extra confirmation.
3. **Comments while offline:** disabled with clear visible + announced reason (N1); outbox queuing deferred.
4. **`.md` import frontmatter:** apply `title` by default in Private Draft, with an opt-in toggle for `status` and `tags` (never `id` or `key`).
5. **Images in comments:** deferred to N4 (after Issue Composer Layer 3–4 attachments ship).
6. **Doc page focus & Issue Composer input:** Notion style (no vertical blue bar outside `forced-colors`); borderless compact live Markdown + terminal code blocks (language selector + Copy) + images in Issue Composer, with no draggable block handles inside the modal.

### Out of scope

- Multi-select drag, swimlanes, drag between teams (that is `moveIssue`, with its own lease rule).
- Reordering columns or editing statuses from the board.
- Touch drag on phones.
- Images in comments and docs bodies.

## Part 1. Board drag and drop

### Where it lands

| Place                                                            | Today                                                                                                                                                                                                      | Change                                                                                    |
| ---------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `apps/fullstack-fn-and-convex/src/components/issues/board.tsx`   | `Board({ columns, leases, selectedKey, onOpen, onAdd })`, no drag.                                                                                                                                         | Thin wrapper over `IssueBoard`; passes `onMove`.                                          |
| `apps/desktop-tauri/src/features/issues/team-issues-screen.tsx`  | Inline board markup; `write()` sends `issues:updateIssue` live or appends a draft `update` op; an unsynced issue in Draft mode throws `DraftEditError("This issue is still syncing. Try again shortly.")`. | Renders `IssueBoard`; `onMove` calls the existing `write()` with `{ statusId, sortKey }`. |
| `packages/web-ui` (new `IssueBoard`, `BoardColumn`, `BoardCard`) | Absent.                                                                                                                                                                                                    | Presentational board with the drag controller and the keyboard model.                     |
| `packages/sync-react/src/draft-overlay.ts` (`buildBoard`)        | Applies a draft `statusId` patch but keeps the base `sortKey`.                                                                                                                                             | Use a patched `sortKey` when the op carries one.                                          |
| `packages/convex-api/convex/issues.ts` (`updateIssue`)           | Accepts `statusId` and `sortKey`.                                                                                                                                                                          | No change.                                                                                |

### The move, step by step

1. The person drops the card, or presses Space on a lifted card.
2. The board computes the target: `statusId`, and in manual order the index among the target column's visible cards, the dragged card excluded.
3. The board asks `canMove(card)`. It refuses read-only members, cards created in the current draft, and (in Draft mode) cards still syncing, each with a toast and an `aria-live` message.
4. A leased card opens the confirm (decision 6). The rest of the flow runs only after a choice.
5. In manual order, the board takes the `sortKey` of the card above and below the slot and calls `generateKeyBetween(above, below)`. In other orders it sends no `sortKey`.
6. The screen calls its existing write path:
   - live: `engine.write({ fn: "issues:updateIssue", args: { issueId, statusId, sortKey? }, optimistic })`. The optimistic row moves the card at once. Offline, the write waits in the outbox and the card shows `queued`; the footer counts queued writes.
   - Draft mode: `draft.appendUpdate({ issueId, teamId, baseRev, patch: { statusId, sortKey? } })`. The card turns dashed amber with an `Edited` badge, and the docked bar counts it (`+N new · M moved`).
7. Focus stays on the moved card, which flashes once; the live region says "RMK-21 moved to Todo, position 1 of 4."

A server refusal rolls the optimistic row back, as for any `updateIssue` today, and the card returns to its column with a toast.

### Rank

`sortKey` is a fractional index (`fractional-indexing` 3.2.0), sorted as a string with the id as tie-break (`bySortKey` in `draft-overlay.ts`). Two people dropping into the same slot at once can produce equal keys; the id tie-break keeps the order stable, and the next move between them separates them. No rebalancing job is proposed.

### Visual states

Drawn in the Kanban tab of the artifact.

- **Lift:** the card follows the pointer at scale 1.02 with the v5 shadow; a dashed placeholder holds its old place.
- **Target column:** lighter fill and a `--line2` border. In a sorted view over the card's own column, it stays neutral (nothing would change).
- **Insertion line:** 2px `--acc`, with a 6px dot at the left, only in manual order.
- **Cancel:** Esc or a drop outside a column animates the card back (180 ms; none with reduced motion).
- **Auto-scroll:** the board scrolls horizontally when the pointer is within 48px of its edge.
- A 4px move threshold separates a click (opens the peek) from a drag.

### Keyboard model

The board is one tab stop with roving focus over its cards.

| Key                                | Not lifted                                                   | Lifted                                       |
| ---------------------------------- | ------------------------------------------------------------ | -------------------------------------------- |
| ↑ ↓                                | Previous or next card in the column                          | Move the slot up or down (manual order only) |
| ← →                                | Nearest card in the next non-empty column                    | Move to the previous or next column          |
| Space                              | Lift                                                         | Drop                                         |
| Enter                              | Open the peek                                                | Drop                                         |
| Esc                                | Close the peek                                               | Cancel, focus back on the card               |
| `M`, context-menu key, right-click | Move to…: columns on keys 1–5, Top or Bottom in manual order | —                                            |

Each card has `aria-roledescription="draggable issue card"` and `aria-describedby` pointing at a hidden help text. Every pick-up, slot change, drop and cancel is announced in an `aria-live` region.

### Leases

- The card shows the cyan lease chip (`Claude · 14m`).
- Moving it opens the confirm. "Release lease and move" calls the existing force release (`releaseLease`, which an admin, the team lead or the delegating member may call) and then moves.
- **Proposal, not required for the first version:** reject `updateIssue` on a leased issue from anyone but the holder unless the call carries `overrideLease: true`. This would need a server change and is listed here only so the trade-off is visible.

### Acceptance criteria

- **AC1. Pointer move, manual order.** Given a member online, when they drag RMK-21 from Backlog and drop it between two Todo cards, then one `issues:updateIssue` call carries the Todo `statusId` and a `sortKey` strictly between those two cards' keys, and after a reload the card is still in that slot on web and desktop.
- **AC2. Keyboard move.** With only the keyboard, a member can focus a card, lift it with Space, move it two columns right and one slot up, and drop it; a screen reader hears the pick-up, each position and the drop. Esc while lifted leaves the card where it was and sends no write.
- **AC3. Sorted view.** With `orderBy: "priority"`, dropping a card into another column sends `{ statusId }` without `sortKey`, no insertion line is drawn, and the card lands at its priority position.
- **AC4. Offline and Draft mode.** Offline on desktop, a move updates the board at once, the card shows `queued`, and the write is sent once on reconnect. In Draft mode, a move creates one `update` op, the card is dashed amber with `Edited`, the bar counts it, `buildBoard` shows it in the new slot, and Discard puts it back without a server write.
- **AC5. Refusals.** A read-only member cannot lift a card and is told why. A card created in the current draft cannot be dragged or opened. In Draft mode a card still syncing refuses with the `DraftEditError` message. A leased card asks before moving, and Cancel sends no write.

### Validation plan

1. Unit tests in `packages/web-ui` for the drag controller: threshold, target and index computation, keyboard state machine, Esc cancel.
2. A unit test for the key choice: given neighbours, the `sortKey` is strictly between them; at the top and bottom of a column it uses `null` for the missing side.
3. A `draft-overlay` test: an `update` op with `sortKey` reorders `buildBoard` output.
4. Desktop: drive the board with the pointer and the keyboard on Windows and macOS builds; confirm a file drop on the `.md` import still works while board drag uses pointer events.
5. An accessibility pass with VoiceOver and NVDA on the keyboard flow (AC2).
6. Manual offline check on desktop: move three cards offline, reconnect, confirm three writes and no duplicates.

## Part 2. Notes and `.md` upload (layered backlog)

Each layer ships alone and is useful alone. The artifact's Notes & uploads tab draws layers N1, N2, U1 and U2.

### Notes

| Layer | What                                                                                                                                                                                                                 | Needs                                                                                                 |
| ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| N1    | Framed composer replaces the bare `Textarea` in `CommentsView`: radius 8, toolbar on focus, ⌘↵ send, Esc blur, autosize; offline keeps the text and names why Send is off; read-only hides the composer and says so. | `@rumik/web-ui` only. Keeps `onSend(text, operationId)`.                                              |
| N2    | Triggers: `@` people, `[[` documents, `#` tags, with the same popover as the docs page. Safe Markdown rendering (escape first; bold, italic, code, links with `rel="noopener noreferrer"`, lists).                   | The people and document lists the docs page already uses.                                             |
| N3    | Edit and delete your own comments: ⌘↵ saves, Esc cancels, delete asks inline.                                                                                                                                        | `editComment` and `deleteComment` already exist in `packages/convex-api/convex/comments.ts`; UI only. |
| N4    | Images in comments.                                                                                                                                                                                                  | **Proposal:** an attachment root per comment. Open question 5.                                        |

Acceptance criteria:

- **N1-AC.** With the keyboard only, a member writes a comment and sends it with ⌘↵ (Ctrl+Enter off macOS); a failed send keeps the text and reuses the operation id on retry; offline, Send is disabled and the reason is visible and announced.
- **N2-AC.** Typing `@An` offers Ana Ruiz; Enter inserts the mention; the sent comment renders it as a mention, and raw HTML in a comment renders as text.
- **N3-AC.** Only the author sees Edit and Delete on a comment; an edited comment shows "edited".

### `.md` upload

| Layer | What                                                                                                                                                                                                                                                                                                                     | Needs                                                                                                                                                                                                                                                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| U1    | Dropzone and file picker; a row per file with size, title and its source (frontmatter, first heading, file name), the typed frontmatter shown read-only, and validation by the strict parser. A failing file shows the line and construct from `UnsupportedMarkdownError` with the lines around it, and imports nothing. | `packages/markdown` (`parseDocFrontmatter`, the block parser). The block parser refuses frontmatter, so the import splits it off first.                                                                                                                             |
| U2    | Destination: private draft (default) or a team and folder. The button says where it goes (`Import 2 to drafts`, `Publish 2 to Dev`) and the line under the destination says who can read it. A same-title document offers "Import as new" or "Skip".                                                                     | `createDoc` takes `title`, `icon`, `tags`, `status` and a scope, but no body. The import creates the document, then writes its body through the existing body path. **Proposal:** one create-with-body call, so a failed body write never leaves an empty document. |
| U3    | Desktop: a native file drop via the Tauri drag-drop event feeds the same flow.                                                                                                                                                                                                                                           | Tauri event wiring.                                                                                                                                                                                                                                                 |
| U4    | Apply frontmatter `status` and `tags` (never `id` or `key`).                                                                                                                                                                                                                                                             | `createDoc` already accepts both. Open question 4.                                                                                                                                                                                                                  |

Acceptance criteria:

- **U1-AC.** Dropping a file with raw HTML on line 9 marks it blocked with "raw HTML at line 9 (`html`)", highlights line 9 and imports nothing from it, while a valid file in the same drop stays ready.
- **U2-AC.** With the default destination, an import creates private draft documents only the importer can read; choosing Dev changes the button to the green Publish and names the readers. Offline, import is disabled with "Import needs a connection. Documents are created live."
- **U3-AC.** On desktop, dropping a `.md` file from the file manager onto the dropzone gives the same rows as the picker.

## References

- Owner direction and token values: `docs/design/v5/README.md`, `docs/design/v6/README.md`, `packages/tokens/stylex/v5.stylex.ts`.
- Issues, drafts and the outbox: [`docs/features/issues.md`](../features/issues.md), [`docs/features/scoped-sync.md`](../features/scoped-sync.md).
- Agent leases: [`docs/features/agents.md`](../features/agents.md).
- Docs bank and the strict Markdown contract: [`docs/features/docs-bank.md`](../features/docs-bank.md), `packages/markdown/src/errors.ts`.
- The issue composer spec, still on its branch: [`docs/specs/2026-12-15-issue-composer-design.md` on `design/issue-composer`](https://github.com/niway-dev/rumik-workspace/blob/design/issue-composer/docs/specs/2026-12-15-issue-composer-design.md).
- The docs editor work, still on its branch: [`feat/docs-editor`](https://github.com/niway-dev/rumik-workspace/tree/feat/docs-editor).
