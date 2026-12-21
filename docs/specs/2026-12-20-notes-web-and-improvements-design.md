# Notes on Web, cached-body search and Meeting Mode polish

- **Status:** proposed (2026-12-20). Implementation branch: `feat/notes-web-and-improvements`.
- **Release strategy:** `safe` — additive UI and replica migration with no Convex schema change; the only shared data-layer change is replica step 6, which rebuilds `note_search` in place and backfills it from existing `notes` and `bodies` rows. Rollback is the previous app build; a v6 file is refused by older builds with the existing newer-schema message, so rollback needs a fresh replica or a restore of the replica file.
- **Risk:** high — touches the shared SQLite replica migration (Rust and web), note full-text search, and the Rust `NoteAudioDto` contract.

## Summary (one minute)

Bring the private Notes experience to the web (`/w/$slug/notes`, rail, `G N`, New → Note, Home notes + Quick Note), make full-text search cover cached note body text on both apps through replica step 6, and polish Meeting Mode with per-channel `Both` / `Me` / `Them` playback on stereo parts and `[MM:SS] Me|Them: ...` phrase timestamps. Plain dictation formatting is unchanged. Desktop-only capture, dictation, audio recording and AI tools stay desktop-only.

## Decisions

| #   | Decision                                                                                                                                                                         | Why                                                                                                                                                         | Reopen when                                                                             | Lands in                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ---------------------------------------------------------- |
| 1   | Web Notes uses the existing `@rumik/sync-react` notes hooks and Convex note functions; the web screen is a thin English UI, not the desktop screen.                              | The data layer already runs on web; desktop adds dictation, audio and AI panels the web does not have. This keeps the web surface small and testable.       | Web users need dictation, audio or AI tools on a note.                                  | `docs/features/notes.md`                                   |
| 2   | `Your call.` Use the rail panel (`notes-list` slot) for the web note list via a portal, as the desktop does, with inline rendering when hosted standalone.                       | Matches the rail + panel invariant and keeps the list state in the screen. Inline fallback keeps tests and standalone mounts simple.                        | The web panel needs different chrome than the desktop notes list.                       | `docs/features/web-ui-and-tokens.md`                       |
| 3   | `Your call.` Replica step 6 rebuilds `note_search` with an indexed `body` column, replacing the v5 `body_text` placeholder, and backfills from existing `notes` + `bodies` rows. | The v5 column was never written. A rebuild is required because FTS5 cannot alter columns; backfill makes previously cached bodies searchable after upgrade. | A future FTS schema can use `ALTER TABLE`-free additive tables or external-content FTS. | `docs/features/notes.md`, `docs/features/desktop-tauri.md` |
| 4   | Cached note body indexing reads the replica `bodies` row only (not unsaved offline drafts).                                                                                      | Matches AC2's "cached bodies" and keeps unsaved private draft text out of the search index until saved/cached.                                              | Search should find unmerged offline draft text.                                         | `docs/features/notes.md`                                   |
| 5   | Stereo channel control uses Web Audio per `<audio>` element (splitter, left/right gains, merger); with no `AudioContext` it hides the control and plays both sides.              | Routes `Me` (left) or `Them` (right) to both ears while muting the other; no new dependency.                                                                | The control must work without Web Audio in a target webview.                            | `docs/features/notes.md`                                   |
| 6   | `Your call.` Meeting phrase timestamps use elapsed time since the session started, formatted `[MM:SS]` with total minutes (e.g. `[75:03]`), prefixed before the speaker label.   | Keeps one compact format for meetings of any length and is deterministic with an injectable clock; plain dictation stays unchanged.                         | Meetings routinely exceed 100 hours or a different clock source is required.            | `docs/features/notes.md`                                   |
| 7   | `Your call.` The web New menu lists Note, and the web rail shows Notes between Docs and Calendar.                                                                                | Mirrors the desktop order and `AREAS` order; the compact rail keeps the same shape on both apps.                                                            | The web rail needs a different order or grouping.                                       | `docs/features/web-ui-and-tokens.md`                       |

## Acceptance criteria

- **AC1 — Web Notes, rail and Home Quick Note:** `AREAS` enables `notes` for web and desktop; `WEB_AREA_ROUTES` maps `/notes` and `/notes/*` to `notes`; `go-notes` (`G N`) works on both apps; the web New menu includes Note; `/w/$slug/notes` renders the web Notes screen with search, list, `Private · Only you`, page editor, title edit, archive, near/over-limit warnings and offline draft reconciliation; web Home shows up to 5 newest notes in Private and the Quick Note card; tests cover the screen, shell, Home and route matrix.
- **AC2 — Search over cached note bodies:** `replica-v6.sql` is registered as step 6 in Rust and the web store, rebuilds `note_search` with `body` and backfills from `notes` + `bodies`; Rust and JS `applyBatch` indexes plain text of cached note bodies when `bodies` is written/evicted/deleted; `searchNotes` matches title, excerpt and body; Rust and JS tests find a word appearing after character 240 of a cached body.
- **AC3 — Stereo `Both` / `Me` / `Them`:** stereo audio parts render the control; `Me` sends left to both ears and silences right, `Them` sends right to both ears and silences left; absent `AudioContext` degrades cleanly; tests in `note-audio.test.tsx` and `note-audio-model.test.ts`.
- **AC4 — Meeting phrase timestamps:** meeting phrases format as `[MM:SS] Me: ...` / `[MM:SS] Them: ...` through a pure helper with tests; plain dictation formatting is unchanged.
- **AC5 — Docs and verification:** the notes, desktop-tauri, workspace-and-teams and web-ui-and-tokens feature docs are updated; package build, `bun run verify`, `cargo test` and `bun run bindings` (zero diff) pass; one independent verifier review at high effort is applied and re-verified.

## Out of scope

- Web dictation, audio recording/playback, meeting capture, and note AI tools.
- Server-side note body search or a new Convex index.
- Searching unsaved offline note draft text.
- Changing Convex schema or functions.
- Cross-device live note collaboration.

## Validation plan

1. Unit/integration tests for the web Notes screen, shell menu/chords/panel, Home notes + quick note, and route matrix.
2. Rust replica tests: v5→v6 migration backfill, body indexing on upsert/update/delete, archived filtering, word past char 240.
3. JS SQLite and memory store tests: contract body search, v5→v6 migration backfill, eviction clears body search.
4. Desktop audio model/UI tests with fake AudioContext; controller/helper timestamp tests.
5. `bun run build --filter='./packages/*'`, `bun run verify`, `bun run bindings` from `apps/desktop-tauri`, `cargo test` from `apps/desktop-tauri/src-tauri`.
