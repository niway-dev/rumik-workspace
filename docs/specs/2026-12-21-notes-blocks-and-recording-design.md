# Notes: Block Controls, Code Block Highlighting & Recording as a Block

- **Status:** in progress (2026-12-21). Tracker: [#272](https://github.com/niway-dev/rumik-workspace/issues/272).
- **Design reference:** Claude Design artifact `Rumik Workspace - design space` (`quick notes & speech to text` → _Recording as a block — start actions, note toolbar, live and finished states_; 4 artboards verified 2026-12-21).
- **Target baseline:** `origin/main` (`8abf29e6`).
- **Release strategy:**
  - Layer 1: `release: direct` — purely additive UI/decoration polish in `@rumik/web-ui` (adds `lowlight` dependency; zero schema, Convex, replica, or Markdown wire changes).
  - Layer 2: `safe` — additive `recordingBlock` ProseMirror node with deterministic `@rumik/markdown` round-trip (`rumik-recording` fenced block) and UI/dictation integration; zero Convex schema changes (`noteBodies` stores ProseMirror JSON as before) and zero Rust binary wire changes.
- **Risk:** 🟡 Medium — touches `@rumik/markdown` round-trip dialect (Layer 2) and desktop dictation segment routing, mitigated by deterministic fenced serialization, round-trip/property tests, and non-destructive fallback for legacy flat-paragraph notes.

## Summary (one minute)

Rumik Notes today lacks block controls (`+` and six-dot drag handle), renders code blocks without a card surface or syntax highlighting across both Notes and Docs, shows an unstyled `…` menu trigger, hides recording controls behind Settings, and dumps live dictation/meeting lines as flat paragraphs at the bottom of the note where they collide with manual typing. This design fixes shared code blocks per Design v5 with schema-preserving `lowlight` decorations and `Tab` indentation (Layer 1), then rebuilds Notes around the approved "Recording as a block" design: active `<BlockControls>`, a 1-line `NoteToolbar`, empty-note start cards, multiple inline `recordingBlock` nodes per note (live, paused, and finished states with waveform, channel mixer, collapsible transcript, `Summarize`, and `Continue recording`), non-interleaving STT routing, and a persistent Desktop title-bar recording pill (Layer 2).

## What changes

| Thing                           | Today                                                                             | After                                                                                                                      |
| ------------------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| Page code blocks (Docs & Notes) | Plain text floating in canvas, 8 languages, no highlight, no `Tab`                | Design v5 card (`v5.surf`, `v5.line`), 18 languages, `lowlight` decorations, `Tab`/`Shift+Tab`                             |
| Notes block handles             | `blockMovePlanner` omitted → dead 68px gutter, no `+` or drag                     | `<BlockControls>` active whenever editable (solo planner)                                                                  |
| Empty note & toolbar            | Blank editor, hidden `MeetingControls`, raw-button `…`, collapsed `AI tools` text | 1-line `NoteToolbar` (`Voice`, `Meeting`, block buttons, `+ Block`, `Formalize`) + 2 start cards                           |
| Recording UX                    | Flat `[MM:SS] Me:` paragraphs appended to end of note (collides with typing)      | First-class `recordingBlock` nodes interspersed anywhere in the note (`N recordings` pill)                                 |
| Live recording visibility       | Only shell banner bar                                                             | Red-bordered live card in-note + compact `[ ● <label> MM:SS ■ ]` pill in Desktop title bar                                 |
| Transcript & audio              | Separate `NoteAudio` box above editor, flat text in body                          | Unified `recordingBlock` card with audio player, waveform, `Both`/`Me`/`Them`, collapse, `Summarize`, `Continue recording` |

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                            | Why                                                                                                                                                                                                                                                                                                                                                                                                               | Reopen when                                                                                         | Lands in                                                           |
| --- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| 1   | `Source: owner + v5 design.` Style `[data-code-block]` with Design v5 tokens (`v5.surf`, `v5.line`, header divider, monospace padding) and highlight via ProseMirror `Decoration.inline` + `lowlight` (no schema change).                                                           | Keeps `@rumik/markdown` `codeBlock` schema and `.md` mirror byte-for-byte identical, avoids Shiki's async TextMate bundle overhead, and works across Obsidian, Pitch, and Paper themes. Rejected: `@tiptap/extension-code-block-lowlight` schema override; Shiki async bundle.                                                                                                                                    | Docs requires VS Code TextMate grammars for exotic languages.                                       | `docs/features/docs-bank.md`, `docs/features/web-ui-and-tokens.md` |
| 2   | `Source: Claude Design artifact.` Model each voice or meeting recording as a first-class `recordingBlock` ProseMirror atom node (`group: "block"`, `atom: true`, `draggable: true`) rather than flat paragraphs or a single note-level top bar.                                     | A single note often holds multiple calls interspersed with manual notes and to-dos ("Monday calls"); a block can be dragged, duplicated, deleted, collapsed, summarized, or resumed independently without interleaving STT lines with user typing. Rewrites the Layer 1 scratchpad-only limit of the separable-sections decision in `docs/features/notes.md`. Rejected: single top bar; flat paragraph appending. | Individual meeting recordings routinely exceed 512 KiB and require an out-of-body transcript table. | `docs/features/notes.md`, `docs/features/docs-bank.md`             |
| 3   | `Your call.` Serialize `recordingBlock` in `@rumik/markdown` as a fenced block with reserved info string `rumik-recording` (header key-value metadata + `[MM:SS] SPEAKER: text` lines, no code meta).                                                                               | Uses standard Markdown fenced syntax (`remark-parse` parses it cleanly with zero raw HTML or grammar ambiguity), preserves deterministic round-trip, offline 3-way block merge (`blocksToMarkdown`/`markdownToBlocks`), and human-readable export. Rejected: custom HTML comments (rejected by strict importer); custom callout kind (conflicts with strict 5-kind alert validation).                             | External Markdown tools require a different directive format.                                       | `docs/features/docs-bank.md`, `docs/features/notes.md`             |
| 4   | `Your call.` Enable `<BlockControls>` in Notes using an always-solo local `BlockMovePlanner` (enabled whenever editable and not in pending offline merge).                                                                                                                          | Notes are strictly single-author (`user:` scope) with no live OT sessions; reusing `BlockControls` gives full `+`/drag/move/duplicate/delete parity with Docs using zero new move machinery.                                                                                                                                                                                                                      | Notes gain multi-user live collaboration.                                                           | `docs/features/notes.md`                                           |
| 5   | `Your call.` Show `Voice` and `Meeting` controls in `NoteToolbar` and empty-note start cards even when dictation/meeting opt-in is not yet enabled in Settings, guiding the member to Settings (or showing why system audio is unsupported) instead of silently hiding the buttons. | Empty notes previously gave the user nothing to press when opt-in was off. Consent and opt-in enforcement stay strictly in the Rust core (`meeting_start`). Rejected: hiding buttons completely when disabled.                                                                                                                                                                                                    | Product requires hiding voice features entirely for non-STT installs.                               | `docs/features/notes.md`                                           |
| 6   | `Your call.` Keep live dictation/meeting rollover and legacy flat-paragraph notes backward-compatible: live STT writes into the active `recordingBlock` by `recordingId` when present, falling back to `appendParagraph` only if a legacy sink lacks `appendRecordingLine`.         | Guarantees zero data loss for existing notes and existing controller tests while delivering non-interleaving block transcription for all new recordings.                                                                                                                                                                                                                                                          | Legacy flat-paragraph dictation is retired.                                                         | `docs/features/notes.md`                                           |
| 7   | `Your call.` Defer the Desktop floating Quick Capture always-on-top Tauri window to a follow-up layer (out of scope for this stack).                                                                                                                                                | Keeps this delivery focused on fixing Notes blocks, code formatting, and Recording-as-a-block without coupling Rust multi-window management into the editor PRs.                                                                                                                                                                                                                                                  | Owner prioritizes global floating window capture.                                                   | `docs/features/notes.md`                                           |

## Layers

| #   | Goal                                                                                                                                                                                                                                                                                                                                                         | Criteria                                 | Risk      | Depends on                                                   |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------- | --------- | ------------------------------------------------------------ |
| 1   | Shared Code Block v5 card styling, `lowlight` ProseMirror decoration syntax highlighting (Obsidian/Pitch/Paper), expanded language picker, and `Tab`/`Shift+Tab` indent across Page Editor (Docs & Notes) and Issue Composer                                                                                                                                 | `AC1`, `AC2`, `AC8`                      | 🟢 Low    | —                                                            |
| 2   | `recordingBlock` schema & `@rumik/markdown` round-trip, Recording-as-a-Block UI kit (`RecordingBlockView`, `NoteToolbar`, `EmptyNoteStart`, `/voice` & `/meeting`), Notes `<BlockControls>` + `…` fix, non-interleaving dictation-into-block routing, Desktop title-bar live pill, `Summarize`/`Continue recording`/`Formalize` wiring, and Web Notes parity | `AC3`, `AC4`, `AC5`, `AC6`, `AC7`, `AC8` | 🟡 Medium | — (disjoint files; clean rebase on Layer 1 if merged second) |

## Out of scope

- Desktop always-on-top floating Quick Capture window (separate Tauri window + Rust window manager; tracked as follow-up Layer 3).
- Convex schema changes or a separate `noteTranscripts` table (recordings stay inside `noteBodies` ProseMirror JSON under the existing 512 KiB cap and rollover mechanism).
- Web browser microphone/system-audio capture (Web Notes displays and edits notes and `recordingBlock` transcripts read-only for audio playback; recording stays Desktop-only).
- Shiki TextMate syntax highlighting or external formatter binaries (e.g. Prettier).

## Failures this must protect against

- **Schema/round-trip drift:** `codeBlock` syntax highlighting must NEVER mutate ProseMirror node attributes, marks, or saved JSON; `recordingBlock` must round-trip cleanly through `markdownToProsemirror` ↔ `prosemirrorToMarkdown` and `blocksToMarkdown` ↔ `markdownToBlocks` so offline 3-way merge never throws `UnsupportedMarkdownError`.
- **Typing / transcript collision:** typing paragraphs, headings, or to-dos above or below an active `recordingBlock` must never move the user's cursor, lose user input, or interleave spoken lines into manual paragraphs.
- **Unmounted / switched note during recording:** switching tabs or scrolling away while recording keeps the Desktop title-bar pill visible (`[ ● <label> MM:SS ■ ]`) and buffers segments safely in `DictationController` until flushed into the target `recordingBlock`.
- **Theme contrast breakage:** `.hljs-*` syntax token colors must remain legible across all three Rumik themes (`Obsidian`, `Pitch`, `Paper`) using CSS variables, never hardcoded light-only or dark-only hex values that disappear in another theme.
- **Consent bypass:** showing `Voice` and `Meeting` buttons when opt-in is off must NEVER start capture without the Rust-enforced opt-in and participant consent check.
- **Audio/block mismatch:** deleting audio on a device preserves the `recordingBlock` transcript text cleanly (hides player/waveform controls while keeping lines, `Summarize`, and `Continue recording`).

## Acceptance criteria

- [ ] **AC1** `[data-code-block]` in the page editor (Notes & Docs) and `.rumik-md-code` in the Issue Composer render with Design v5 surface/border/header divider/monospace padding, expanded language selector (~18 languages), Copy button, and theme-aware `lowlight` syntax highlighting via ProseMirror decorations without changing `@rumik/markdown` schema or serialized `.md` output.
- [ ] **AC2** `Tab` and `Shift+Tab` indent/outdent lines inside `codeBlock` nodes without losing editor focus; behavioral tests cover highlighting decorations, unknown-language passthrough, language switching, copy, and `Tab`/`Shift+Tab` indentation.
- [ ] **AC3** Desktop Notes and Web Notes pass a local solo `BlockMovePlanner` to `DescriptionEditorView` so `<BlockControls>` (`+`, six-dot drag handle, Move up/down, Duplicate, Delete) works whenever editable and not in pending merge; the `…` trigger uses styled ghost `Button` chrome.
- [ ] **AC4** `@rumik/markdown` exports `recordingBlock` (`group: "block"`, `atom: true`, `draggable: true`) with deterministic `rumik-recording` fenced Markdown round-trip, fixture/round-trip tests, offline 3-way merge compatibility, and plain-text extraction for FTS5 `note_search` and Note AI prompts.
- [ ] **AC5** Notes renders the 1-line `NoteToolbar` (`Voice`, `Meeting`, `T`, `H1`, `To-do`, `List`, `+ Block` popover with `CAPTURE` and `WRITE` groups, `Formalize`) and empty-note start cards (`Record my voice`, `Record a meeting`, `+ Or just start writing. Press / for blocks.`) that hide once content or a recording block exists; `/voice` and `/meeting` commands work in the `/` menu.
- [ ] **AC6** Notes supports multiple `recordingBlock` nodes per note (`N recordings` meta pill) with ready, live (red border, pulsing dot, editable title, timer, waveform, `Pause`/`Stop`, live `ME`/`THEM` speaker rows with `[MM:SS]`, `Listening…`), and finished (play/pause, waveform, `Both`/`Me`/`Them` channel mixer when stereo, collapsible transcript `Show N more lines` / `Collapse transcript`, `Summarize`, `Continue recording`) states.
- [ ] **AC7** Live dictation and meeting STT segments route into the active `recordingBlock` by `recordingId` while the user types freely elsewhere in the note; a compact live recording pill (`[ ● <label> MM:SS ■ ]`) renders in the Desktop window/tab bar while a recording is active and supports jumping to the note or stopping.
- [ ] **AC8** `bun run verify` and targeted package/app tests pass; `docs/features/notes.md` and `docs/features/docs-bank.md` are updated in place with surviving decisions.

---

## Structural contract — Layer 1 (for supervised builder: `opencode/opencode-go/deepseek-v4.1-flash`)

- **Exemplars (`path:line`):**
  - `packages/web-ui/src/components/rumik/docs/editor-code-block.tsx:1-235` (existing `CodeBlockSnippet` NodeView, StyleX tokens `v5`, `CODE_LANGUAGES`, copy timeout handling)
  - `packages/web-ui/src/components/rumik/composer-code-block.tsx:1-75` (Issue Composer code block view)
  - `packages/web-ui/src/components/rumik/docs/editor-code-block.test.tsx:1-180` (behavioral tests for code block node view)
  - `packages/web-ui/src/styles.css:314-365` (existing `.rumik-md-code` layered reset styles)
  - `docs/design/v5/canvas/project/Editor.dc.html:189-199` (approved v5 code block visual reference: `border-radius: 8px`, `border: 1px solid var(--line)`, `background: var(--surf)`, header bar `height: 34px` with bottom border, monospace body with `line-height: 1.65`)
- **Module map:**
  - `packages/web-ui/package.json` — add `lowlight` dependency (standard MIT package; run `bun install` to update `bun.lock` cleanly).
  - `packages/web-ui/src/components/rumik/docs/editor-code-highlight.ts` — pure ProseMirror decoration plugin (`CodeBlockHighlight` Tiptap extension) using `createLowlight` with curated common languages (~18: `bash`, `sh`, `ts`, `tsx`, `js`, `jsx`, `json`, `sql`, `md`, `python`, `rust`, `go`, `css`, `html`, `yaml`, `diff`, `graphql`, `plain`), emitting `Decoration.inline(from, to, { class: "hljs-..." })` over `codeBlock` nodes without touching document JSON, plus `Tab` / `Shift+Tab` keyboard shortcuts inside `codeBlock` (`insertText("  ")` / remove up to 2 leading spaces per selected line).
  - `packages/web-ui/src/components/rumik/docs/editor-code-highlight.test.tsx` — lean behavioral tests proving: decorations are emitted for known languages (`ts`, `bash`, `json`), unknown/plain languages render safely with zero throws, document JSON & `@rumik/markdown` serialization are unchanged, and `Tab`/`Shift+Tab` indent/outdent single and multi-line selections inside `codeBlock` without affecting paragraphs outside.
  - `packages/web-ui/src/components/rumik/docs/editor-code-block.tsx` — upgrade `CodeBlockSnippet` styling to Design v5 card (`backgroundColor: v5.surf`, `borderColor: v5.line`, `borderRadius: "8px"`, `borderStyle: "solid"`, `borderWidth: "1px"`, `overflow: "hidden"`, header bar with bottom border `v5.line`, expanded `CODE_LANGUAGES` shared from `editor-code-highlight.ts`, visible-on-hover/focus Copy button, styled `<pre>`/`<code>` monospace body).
  - `packages/web-ui/src/components/rumik/docs/editor-code-block.test.tsx` — update/add behavioral assertions for expanded languages, v5 card attributes, unknown language preservation, and copy.
  - `packages/web-ui/src/components/rumik/composer-code-block.tsx` & `packages/web-ui/src/components/rumik/description-editor-view.tsx` — wire `CodeBlockHighlight` into both page/field editors (`DescriptionEditorView`) and composer (`ComposerDescriptionEditor` if separate — grep for `composerCodeBlockView` to confirm!).
  - `packages/web-ui/src/styles.css` — add layered `[data-code-block] pre` / `[data-code-block] pre code` typography rules and theme-aware `.hljs-*` color rules using CSS variables / `color-mix` that read cleanly in `Obsidian`, `Pitch`, and `Paper` (light and dark).
- **Seams / contracts:**
  - `export const HIGHLIGHT_LANGUAGES: readonly string[]` (single source of truth for language list, re-exported as `CODE_LANGUAGES` from `editor-code-block.tsx` so existing imports do not break).
  - `export const CodeBlockHighlight: Extension` (ProseMirror plugin using `DecorationSet`, recomputed only on `tr.docChanged` or language attr change; mapped otherwise).
  - Zero changes to `packages/markdown/src/schema.ts` or any `notes-screen.tsx` file (Layer 2 owns Notes screens).
- **Helpers to reuse:**
  - `v5` tokens from `@rumik/tokens/v5.stylex` and `--reading-code-family` / `--reading-size` from `@rumik/tokens/css/reading.css`.
  - Existing `createCodeBlockView` in `editor-code-block.tsx` — extend cleanly in place, do not create a duplicate code block component.
- **Structural criteria (`SC1`–`SC4`):**
  - **SC1 (Schema invariance):** `editor.getJSON()` and `prosemirrorToMarkdown` output for a document containing `codeBlock` nodes with `CodeBlockHighlight` active MUST be byte-for-byte identical to the same document without `CodeBlockHighlight`.
  - **SC2 (Single language catalog):** One canonical language list drives both `lowlight` registration and the code block language selector; unknown languages already saved in a document (`ruby`, `zig`) remain selectable without rewriting node attrs.
  - **SC3 (Theme-safe CSS tokens):** Every `.hljs-*` rule uses Rumik CSS variables / `color-mix` (or `.t-paper` light overrides) inside `@layer reset`, with zero unlayered rules that break StyleX priority.
  - **SC4 (No speculative abstractions):** Zero unused config props, zero async Shiki shims, zero edits outside `packages/web-ui` (and `bun.lock` for `lowlight`).
- **Lean test plan:**
  - Real Tiptap `Editor` + `editorExtensions` + `CodeBlockSnippet` + `CodeBlockHighlight` in jsdom (do NOT mock ProseMirror state or `lowlight`!).
  - Test: (a) `ts` block produces `.hljs-keyword` inline decorations while `editor.getJSON()` stays plain text; (b) `plain` and unregistered language (`zig`) produce no errors and keep attrs intact; (c) changing language updates decorations immediately; (d) `Tab` inserts 2 spaces inside `codeBlock` and `Shift+Tab` removes up to 2 spaces on single and multi-line selections; (e) `bun run --cwd packages/web-ui test`, `bun run --cwd packages/web-ui check-types`, `bun run --cwd packages/web-ui build`, and `bun run verify` pass.

---

## Architecture & UI Contract — Layer 2 (for `claudeAgent/claude-sonnet-5-6`)

### 1. `@rumik/markdown`: `recordingBlock` node & round-trip

- **Node name:** `recordingBlock` (`group: "block"`, `atom: true`, `selectable: true`, `draggable: true`), defined in `packages/markdown/src/recording-block.ts` and registered in `createEditorExtensions({ recordingBlockView })` (same pattern as `createFileBlock`).
- **Node attributes:**
  - `recordingId: string` (UUIDv7 or logical id linking to `local_note_audio` parts on Desktop)
  - `kind: "voice" | "meeting"` (default `"meeting"`)
  - `title: string` (e.g. `"Meeting"`, `"Standup"`, `"Client call"`, `"Voice note"`)
  - `startedAt: number | null` (epoch ms)
  - `durationMs: number` (default `0`)
  - `segments: number` (number of recorded segments, default `1`, increments on `Continue recording`)
  - `lines: RecordingLine[]` where `RecordingLine = { speaker: "me" | "them" | string; text: string; offsetMs: number }`
- **Deterministic Markdown serialization (`to-markdown.ts` ↔ `from-markdown.ts`):**
  - Fenced code block with language `rumik-recording` and `meta: null`:

    ````markdown
    ```rumik-recording
    id: 0195a...
    kind: meeting
    title: Standup
    startedAt: 1766338800000
    durationMs: 571000
    segments: 2
    ---
    [00:12] LUCÍA: Rail is on desktop since Friday. Web follows this week.
    [00:31] ME: Then notes is the next thing. An empty note gives me nothing to press.
    ````

    ```

    ```

  - Single-line transcript entries escape embedded newlines as `\n` (or split into separate lines on insert); `from-markdown.ts` parses `code` nodes with `lang === "rumik-recording"` back into `recordingBlock` (throwing `UnsupportedMarkdownError("recordingBlock", line)` if malformed so strict import guarantees hold).
  - Add `recording-block.md` fixture to `packages/markdown/src/__tests__/fixtures/` and include `recordingBlock` in `round-trip.test.ts` + `arbitraries.ts`.
  - Update plain-text extractors (`packages/domain/src/docs/note-ai.ts`, `packages/infra-sync` / `packages/domain` FTS5 body text extraction if needed) so `recordingBlock` title + speaker lines are searchable in `note_search` and selectable/readable by Note AI (`Formalize` / `Summarize`).

### 2. `@rumik/web-ui`: Notes UI Components (matching Claude Design artboards 1–4)

Create under `packages/web-ui/src/components/rumik/notes/`:

1. **`NoteToolbar` (`note-toolbar.tsx`):**
   - Full-width rounded bordered bar (`border: 1px solid v5.line`, `background: v5.surf`, `borderRadius: 10px`, single horizontal row) directly beneath the title + meta pills (`Quick` / `Meeting` / `N recordings` + `Private · only you`).
   - Left group: `[ 🎙 Voice ]`, `[ 👥 Meeting ]`, hairline divider, `[ T ]` (Text), `[ H1 ]` (Heading), `[ ☑ ]` (To-do), `[ ≡ ]` (List), `[ + Block ]` popover trigger.
   - Right group: `[ ✨ Formalize ]` (disabled when note has no text/transcript content).
   - **`+ Block` popover** (matches Artboard 3):
     - Group **CAPTURE**: `Voice recording` (`/voice`), `Meeting recording` (`/meeting`).
     - Group **WRITE**: `Text` (`just type`), `Heading` (`/h`), `To-do` (`/todo`), `List` (`/list`), `Quote` (`/quote`), `Code block` (`/code`).
     - Footer hint: `Same list when you type / on an empty line.`
2. **`EmptyNoteStart` (`empty-note-start.tsx`):**
   - Shown only when the note body is empty (single empty paragraph and zero recording blocks) and editable.
   - Two side-by-side cards (`border: 1px solid v5.line`, `background: v5.surf`, `borderRadius: 10px`):
     - **Record my voice** — _"Talk an idea through. It is transcribed on this computer."_ + shortcut keycap (`⌘⇧V` / platform shortcut)
     - **Record a meeting** — _"Your mic and the call audio, split into Me and Them."_ + shortcut keycap (`⌘⇧R` / platform shortcut)
   - Below cards: `[ + ]` button + _"Or just start writing. Press `/` for blocks."_ (clicking starts writing or opens the block menu).
3. **`RecordingBlockView` (`recording-block-view.tsx`):**
   - Rendered via Tiptap `ReactNodeViewRenderer` inside `DescriptionEditorView` (when host passes `recordingBlock` controller/handlers) so each `recordingBlock` sits cleanly in the ProseMirror flow and works with `<BlockControls>` drag/move/duplicate/delete!
   - **Three visual states matching Artboards 2, 3, and 4:**
     - **Live / Paused recording** (when this `recordingId` is the active session):
       - Red-tinted border (`color-mix(in srgb, v5.danger 45%, transparent)`), rounded card (`borderRadius: 10px`, `background: v5.surf`).
       - Header: pulsing red dot + kind icon (`Mic` / `Users`) + inline-editable label (e.g. `Meeting`, `Client call`) + live elapsed timer (`04:47`) + subtle animated/reactive level bars + status subtitle (`Mic + call audio · transcribing on this device` or `Mic · transcribing on this device`) + right-side `[ Pause ]` / `[ Resume ]` and red-bordered `[ ■ Stop ]` buttons.
       - Body: speaker-aligned transcript rows (`ME` in accent blue, `THEM` / speaker name in muted grey, text in primary ink, right-aligned monospace `MM:SS` timestamp) + muted `Listening…` footer line while active.
     - **Finished recording:**
       - Neutral border (`1px solid v5.line`), rounded card (`v5.surf`).
       - Header: kind icon + editable title + timestamp/time-of-day (`12:40`) + subtitle (`Meeting · Me + Them · 09:31 · 2 segments` or `Voice · 0:42`) + right-side `[ ▶ ]` play/pause button + audio mix/settings popover trigger (`Both` / `Me` / `Them` for stereo meeting audio, Export, Delete audio — audio controls gracefully hidden on Web or when audio was deleted).
       - Optional waveform bar when local audio exists (reusing existing `bucketPeaks` / Web Audio channel mixer logic from `note-audio.tsx` / `note-audio-model.ts`).
       - Body: speaker-aligned transcript lines; when > 4 lines, collapsed by default showing preview lines with footer `Show N more lines · K segments` / `Collapse transcript` toggle.
       - Footer actions on right: `[ Summarize ]` (runs Note AI summary scoped to this recording block's transcript + surrounding manual notes) and `[ Continue recording ]` (resumes recording into this same `recordingBlock`, incrementing `segments`).
     - **Ready-to-record (inserted empty block):**
       - Compact neutral card with title input, mode toggle (`Voice` / `Meeting`), and `[ Start recording ]` button.

### 3. Desktop & Web Notes Integration

- **Enable `<BlockControls>` in BOTH `DesktopNotesScreen` and `WebNotesScreen`:** pass a local solo `BlockMovePlanner` (`enabled: !readOnly`, `reason: "Pending merge"`) to `DescriptionEditorView`, and replace the raw `…` trigger with `<Button variant="ghost" size="icon-xs">`.
- **Slash commands (`/voice`, `/meeting`):** extend `editor-commands.ts` with `voice-recording` and `meeting-recording` action entries in a `capture` group (shown only when host supplies handlers via `editorMenus.commandActions`, so Docs never sees them!).
- **Non-interleaving STT routing (`dictation-controller.ts`, `editor-sink.ts`, `description-editor-view.tsx`):**
  - Add `insertRecordingBlock(attrs)` and `appendRecordingLine(recordingId, line)` / `updateRecordingBlock(recordingId, patch)` methods on `DescriptionEditorHandle`.
  - When starting Voice or Meeting recording from a note (toolbar, empty start card, `/voice`, `/meeting`, or `Continue recording`), insert (or target) a `recordingBlock` with a fresh `recordingId` and start the Rust session targeting that `noteId` + `recordingId`.
  - Incoming `SttTranscriptSegment` events route into `appendRecordingLine(activeRecordingId, { speaker, text, offsetMs })` **without stealing focus or moving the user's caret**, so the user can type notes above or below the block freely! (Preserve fallback to `appendParagraph` for legacy sinks/tests.)
  - When dictation/meeting opt-in is off in Settings, clicking `Voice` or `Meeting` shows a clear inline notice with a direct action/guidance to enable it in Settings (never calls Rust capture unconsented).
- **Desktop Title-Bar Live Recording Pill (`desktop-tab-bar.tsx` / `desktop-shell.tsx`):**
  - While a voice or meeting recording is active, render the compact red-bordered pill on the right side of the Desktop tab/title bar (`[ ● <label>  04:47  ■ ]`), clicking the label jumps back to the recording note, clicking `■` stops recording.
- **Note meta & sidebar list polish:**
  - Meta strip shows dynamic recording count pill (`3 recordings` when >1, or `Meeting` / `Quick`) + `Private · only you` amber pill.
  - Notes list shows a red dot + `Recording · MM:SS` on the actively recording note row, and clean metadata (`Meeting · 14:22`, `Voice · 0:42`, or excerpt).
  - `Formalize` button in `NoteToolbar` toggles/opens `NoteAiPanel` (on Desktop) and per-block `Summarize` triggers a summary scoped directly to that recording block.
- **i18n & docs:** add matching keys to `packages/i18n/messages/en.json` and `es.json`; update `docs/features/notes.md` and `docs/features/docs-bank.md` in place.
