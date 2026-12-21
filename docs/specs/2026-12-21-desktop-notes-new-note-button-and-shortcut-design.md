# Desktop Notes: visible New note button and discoverable shortcut

- **Status:** in progress (2026-12-21). Issue: [#256](https://github.com/niway-dev/rumik-workspace/issues/256). Branch: `t3/desktop-notes-new-button`.
- **Kind:** bug (bounded UX regression).
- **Release strategy:** `release: direct` — UI-only change in the desktop renderer, the shared shortcut registry and the i18n catalogs. No Convex schema or function, sync, replica, Rust or global-shortcut contract changes; rollback is the previous desktop build.
- **Risk:** low — localized copy, desktop UI controls and one desktop-only registry row; no auth, data, sync or contract changes.

## Summary (one minute)

Desktop Notes shows no **New note** button in the Notes panel or in the empty canvas, even though the list empty copy says "Create one with New note." and the canvas points at New → Note. Add an always-visible **New note** button to the Notes panel and an actionable empty canvas with **New note** and **Record a meeting**; register a desktop-only `Cmd/Ctrl+Shift+N` shortcut (`new-note`), wire it through the desktop shell, list it in the command menu, and show its keycap badge on both **New note** buttons. Update both i18n catalogs and the Notes feature doc.

## Decisions

| #   | Decision                                                                                                                                                                                                                                                          | Why                                                                                                                                                                                                                                                                                                                                                                                                                          | Reopen when                                                                                   | Lands in                 |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ------------------------ |
| 1   | **Your call.** Register `new-note` as desktop-only `Cmd/Ctrl+Shift+N` (`mod + shift + n`), listed in the desktop command menu.                                                                                                                                    | Works from any desktop screen, does not collide with `new-menu` (`Cmd/Ctrl+N`), adds no bare-key ambiguity, and leaves web and the OS-global Quick Notes shortcuts in Rust untouched. Rejected: bare `N` (global, fires outside Notes unless area-scoped, and easy to trigger while navigating) and reusing `Cmd/Ctrl+N` (already opens New).                                                                                | An OS or webview reserves the chord for itself, or bare `N` on Notes is explicitly requested. | `docs/features/notes.md` |
| 2   | **Your call.** Put the panel **New note** action in a compact outline button row above search, using the Docs explorer's `Button size="xs" variant="outline"` pattern with label-plus-keycap content. Always render it, whether `inPanel` is true or false.       | Matches the Docs panel controls and tokens, is visible with or without notes, and teaches the shortcut at the point of action. Rejected: a header icon-only button (less discoverable) or relying on the rail's New menu (the regression being fixed).                                                                                                                                                                       | The panel chrome gains an action slot shared by Docs and Notes.                               | `docs/features/notes.md` |
| 3   | **Source: brief.** Make the list empty state concise and the main canvas empty state actionable: **New note** (with keycap) and a secondary **Record a meeting** routed through `useRecordAction` (`openNewNote` = `create()`, `recordNewNote` = `create(true)`). | Empty states must not point at missing controls; `useRecordAction` is the guarded path the New menu already uses (stops a running session, ignores a press while starting or draining, and with dictation off opens a plain note and shows the off notice), so the button never asks Rust to start while dictation is off. Meeting capture itself stays on the note's **Start meeting** control. Rejected: static text only. | Recording a meeting grows its own screen or needs a consent prompt before creating the note.  | `docs/features/notes.md` |
| 4   | **Your call.** Change `notes.empty` to "No notes yet." and `notes.select` to "No note selected." in every catalog, with the buttons carrying the action labels.                                                                                                   | No stale "with New note" / "from New → Note" wording; follows the words rule for empty states. Rejected: keeping copy that repeats or contradicts the controls.                                                                                                                                                                                                                                                              | Product copy asks for a guided sentence in the empty canvas.                                  | `docs/features/notes.md` |
| 5   | **Source: brief.** Wire the shortcut through `shortcutFor` and `useDesktopShortcuts` to a shell `newNote` action that reuses the existing command-registry `createNote` path; display keys with `shortcutKeys("new-note", "desktop", os)`.                        | Reuses the same create-and-focus path as the command menu and New menu, including the pending request when Notes mounts after pressing the shortcut; no duplicate creation logic.                                                                                                                                                                                                                                            | The shell stops owning command-menu creation or the shortcut moves into a screen.             | `docs/features/notes.md` |

## Root cause and evidence

- `apps/desktop-tauri/src/features/notes/notes-screen.tsx:284-288` hides the list header when `inPanel` is true and renders no button in either mode, so the panel has no New note control.
- The same file already owns `create` (`notes-screen.tsx:244-271`), bound to the `new-note` and `record-note` command handlers (`notes-screen.tsx:270-271`), but the empty canvas renders only the `select` paragraph (`notes-screen.tsx:336-337`).
- `packages/web-ui/src/lib/shortcuts/definitions.ts` has `new-menu` on `Cmd/Ctrl+N` and `go-notes` on `G N`, with no in-app `new-note` entry; the OS-global Quick Notes shortcut lives in `src-tauri/src/shortcuts.rs` and is not shown on Notes.
- `packages/i18n/messages/en.json` (notes `empty` and `select`) and `es.json` refer to a "New note" control and New → Note path, not the new empty action buttons.

## Acceptance criteria

- **AC1 — New note buttons:** Desktop Notes renders a clearly visible **New note** button in the Notes panel (`inPanel` true and false) and in the empty main canvas (`noteId === null`); clicking either creates a note and opens/focuses it immediately, offline included.
- **AC2 — Discoverable shortcut:** `new-note` (`Cmd/Ctrl+Shift+N`) is in `packages/web-ui/src/lib/shortcuts/definitions.ts` on desktop, passes `assertNoConflicts`, is handled by `shortcutFor` and `useDesktopShortcuts`, appears in the desktop command menu, and its keycap keys from `shortcutKeys("new-note", "desktop", os)` are visibly rendered on the New note buttons.
- **AC3 — Actionable empty states and copy:** the Notes list empty state shows a concise message and the panel **New note** button; the main canvas empty state offers **New note** and **Record a meeting**; both `packages/i18n/messages/en.json` and `es.json` define matching keys with no stale reference to missing controls.
- **AC4 — Tests and docs:** tests cover the panel button, list empty state, main canvas CTAs, keycap visibility, shortcut registry/menu, shortcut firing and modal stand-down; `docs/features/notes.md` is updated in place; `bun run verify` passes.

## What must not change

- OS-global Quick Notes shortcuts in Rust (`src-tauri/src/shortcuts.rs` and `shortcuts.json`), their Settings card and deep links.
- `new-menu` (`Cmd/Ctrl+N`), the `G` area chords, desktop tab shortcuts and web behavior.
- The existing offline create path, create-and-open focus behavior, note ordering/search/archive behavior.
- Convex schema/functions, the replica, sync and the Rust core.

## Out of scope

- Web Notes screen changes or a web `new-note` shortcut.
- Changing global Quick Notes shortcuts or their defaults.
- Removing the rail's New → Note entry.
- New dictation or meeting behavior: **Record a meeting** reuses `useRecordAction` and `create(true)`.

## Validation plan

1. Targeted Vitest runs for shortcut registry/matcher, desktop tabs shortcuts and desktop shell/notes screens, i18n parity.
2. Add tests for: panel New note button with keycap (notes present and empty), main canvas New note and Record a meeting CTAs, `Ctrl+Shift+N` creating a note from another screen and standing down over a dialog, command menu listing the shortcut, and updated registry snapshots.
3. Run `bun run verify` on the final head and capture the exit code; update `docs/features/notes.md` (`## Decisions` and UI/shortcuts bullets).
4. Open the PR without merging; link issue #256 and the PR on the thread.
