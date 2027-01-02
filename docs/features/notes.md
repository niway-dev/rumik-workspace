---
title: Notes
description: Private quick notes in the member's own `user:` scope, with no `DOC-N`, offline drafts that merge on reconnect, Notes on web and desktop, dictation, cached-body search and the AI tools on a note
lastVerified: 2026-12-23
paths:
  - packages/convex-api/convex/notes.ts
  - packages/convex-api/convex/model/notes.ts
  - packages/domain/src/sync/replica-v5.sql
  - packages/domain/src/sync/replica-v6.sql
  - packages/application/src/docs/offline-note-merge.ts
  - packages/sync-react/src/notes.ts
  - packages/sync-react/src/offline-note-merge.ts
  - apps/desktop-tauri/src/features/notes
  - apps/desktop-tauri/src-tauri/src/dictation
  - apps/desktop-tauri/src-tauri/src/ade.rs
  - apps/fullstack-fn-and-convex/src/components/notes
  - packages/domain/src/docs/note-ai.ts
  - packages/markdown/src/recording-block.ts
  - packages/web-ui/src/components/rumik/notes
---

## What it does

A note is a private scratchpad: only its author reads it, it never takes a workspace `DOC-N`, and no
teammate, admin or agent can see it. On Web and Desktop a member lists, searches, creates, edits and
archives notes, offline included; a note created or edited offline merges into the server copy on
reconnect without losing text. The web rail has Notes (`G N`, New → Note, `/w/$slug/notes`), and Web
Home lists the member's 5 newest notes and offers the Quick Note card. A note has block controls
(`+` and the drag handle), a one-line toolbar, and holds recordings as blocks between the written
text. Desktop Notes always shows a
**New note** button in the list and offers **New note** and **Record a meeting** in its empty canvas;
`Cmd/Ctrl+Shift+N` creates a note from any desktop screen and its keycap appears on both New note
buttons. Three desktop-global shortcuts
(new Quick Note, toggle dictation, open Notes) work from any app and are customized in Settings; the
Quick Note entry creates a note and puts the cursor in it. Dictation, local audio, meeting mode
(microphone plus system audio, labelled `Me` and `Them`), per-channel stereo playback and phrase
timestamps, cached-body search, and AI tools on a note (with a CLI or a bring-your-own-key provider)
are described below.

## How it works

- **Server.** `notes` (metadata) and `noteBodies` (ProseMirror JSON text, at most 512 KiB, `rev` as in
  `bodies`) are two tables of their own, not a `docs` flag. `notes:createNote` inserts the row in the
  caller's `user:<memberId>` scope (the client never names the scope) and appends a `create`
  operation; `notes:saveNoteBody` checks `baseRev`, stores the body and appends a pointer operation plus
  an `update` that carries only the bumped `rev` and the 240-character `excerpt`. `updateNote`,
  `archiveNote`, `listNotes`, `getNote` and `getNoteBody` complete the set.
- **Sync.** `note` is a root kind and `notes` is in `BOOTSTRAP_TABLES.user`, so the rows ride the
  `user:` feed like `memberPrefs`; `noteBodies` is not, so no body text ever crosses the feed.
- **Replica (step 5 `replica-v5.sql` and step 6 `replica-v6.sql`, shared by desktop and web).** Step 5
  adds `note_search`, `note_search_ids`, `offline_note_drafts` (a twin of `offline_doc_drafts`) and
  `local_note_audio` (Desktop-only, never synced; Layer 4 fills it, see below). Step 6 rebuilds
  `note_search` with an indexed `body` column (replacing the unused v5 `body_text` placeholder) and
  backfills it from existing `notes` and cached `bodies` rows. `apply_batch` keeps `note_search` in
  step with `notes` rows and indexes the plain text of a cached note body when `bodies` is written;
  deleting or evicting the body clears only the body column, and a note's metadata edit keeps it.
  Search matches title, excerpt and cached body text as word prefixes.
  While a query is being read the list keeps the last answered rows, or every note before the first
  answer. When the last answer had no rows, the list stays empty with no message, so it never says
  that nothing matches for a query that has no answer yet. When the read fails, the list shows every
  note: the rows of an earlier query do not stay under the new text.
- **Offline.** `useNoteActions().createNote` mints a UUIDv7 note id and operation id, writes the
  optimistic row, queues `notes:createNote` and starts a draft at `base_body_rev 0`. `saveNoteBody`
  saves straight to the server only when online, with no draft and no queued create, within the cap;
  otherwise the whole text goes to the draft. `reconcileOfflineNoteDraft` waits for a queued create,
  then fast-forwards when the server head equals the base, or runs the doc 3-way block merge when the
  server is ahead; overlapping edits open the same conflict view docs use. Text written while that save
  was on its way is published by another pass of the same call, as in docs, instead of waiting as a
  draft for the next reconnect.
- **UI.** The web screen (`apps/fullstack-fn-and-convex/src/components/notes/notes-screen.tsx`, route
  `/w/$slug/notes`) and the desktop screen (`apps/desktop-tauri/src/features/notes`) share the
  `@rumik/sync-react` hooks and the `@rumik/web-ui` page editor: list with search (the list draws in
  the rail's `notes-list` panel slot), New note (offline-capable), note view with the
  `Private · Only you` badge, the shared page editor, title edit, archive, a near-limit warning and
  an over-limit error, offline draft reconciliation notices, and the orphaned-drafts notice with
  Export and Discard. The desktop screen adds an always-visible **New note** button (with its keycap)
  in the panel above search, an empty canvas with **New note** and **Record a meeting** actions, and
  recording, saved audio and AI tools. The canvas's **Record a meeting** goes through the same
  guarded record action as the New menu (`useRecordAction`: a press while listening stops, one while
  starting or draining is ignored, and with dictation off it opens a plain note and shows the off
  notice; otherwise it creates a note and starts a voice recording into it; meeting capture itself
  starts from the open note). Web Home lists the 5 newest notes
  in Private and mounts the Quick Note card, which creates a note and opens it.

## Recording as a block

A voice or meeting recording is a `recordingBlock`: a block atom of the note, so it sits between
written blocks, can be moved, duplicated and deleted, and the member types elsewhere while it fills.
Its attributes hold everything (`recordingId`, `kind`, `title`, `startedAt`, `resumedAt`,
`durationMs`, `segments`, `lines`), and the dialect writes it as a `rumik-recording` fence (see
[docs-bank](docs-bank.md#the-dialect)). Its title and lines are part of the note's plain text, so
search, excerpts and Note AI read them.

- **Starting.** The toolbar (**Voice**, **Meeting**, `+ Block`), the two cards of an empty note,
  `/voice`, `/meeting`, a ready block's **Start recording** and a finished block's **Continue
  recording** all go through `useNoteRecording`. A mode that is off starts nothing and shows why,
  with **Open Settings**; unsupported system audio shows the reason. The Rust core still refuses on
  its own.
- **Writing into it.** `DictationController` keeps the `recordingId` of the session it started. The
  block is inserted once the session reports `listening`, at the block boundary of the caret, and each
  phrase becomes a line timed after what the block already held. None of this moves the caret, takes
  the focus or is an undo step. A block deleted while its session runs is made again by the next line.
  A sink that cannot hold blocks gets the old paragraphs, and a session the controller did not start
  (a reloaded webview) does too.
- **Live and finished.** The live card has a red border, a timer, **Pause** while listening and
  **Stop**; paused it shows an amber border and static amber dot, the frozen clock, **Resume** and
  **Stop**, and clears the live partial preview. A finished card shows
  time, speakers and length, the transcript (four lines, then **Show N more lines**), **Summarize**,
  **Continue recording**, **Copy transcript** and, on the device that has the audio, play with
  `Both` / `Me` / `Them`. Copy transcript puts every line on the clipboard, the folded ones too
  (`transcriptText`): a voice note is its words, a meeting is `[mm:ss] Speaker: text`.
  The words of the transcript also select and copy with the mouse like any text. The editor would
  turn a press on them into a selection of the whole block, so the block's view
  (`recordingBlockView`) keeps press, copy, cut, paste and the selection itself from it while they are
  on the transcript. The transcript takes the focus and its words cannot be dragged, so neither a key,
  a paste nor a drop over selected words changes the note. The block is not draggable, because a drag
  over the words would move it; the block handle does. A press on the rest of the card still selects
  the block. The title bar shows `label MM:SS` while a recording runs, `Paused · …` with Resume
  while paused, and Stop; the list row of its note says `Recording`.
- **Which audio is whose.** The local audio catalog has no recording id. A block keeps the start time
  of each of its sessions (`startedAt`, then `resumedAt`), and a part belongs to the recording whose
  session started last before the part did (`assignAudioParts`). Parts no block claims (flat
  dictations made before recordings were blocks) stay in one compact card below the toolbar, with
  their waveform, the player row of the recording block, **Transcribe to block** and **Delete audio**.
- **Web.** The web shows recording cards with their text, editable titles and Copy transcript. It has no capture,
  audio or summarize controls.
- **Note AI.** **Formalize** in the toolbar opens the panel; **Summarize** on a card asks for a
  summary of that block only. A proposal made from blocks that hold a recording is inserted after
  them and never replaces them.

## Recording from the menu bar

The tray item opens a panel (see [desktop-tauri](desktop-tauri.md#menu-bar-recorder-panel)) that can start a voice or meeting recording, continue a note's recording, and write into the note while it records.

- **Start.** Record voice and Record meeting create a note, open it in a tab and start the recording there, the same path as the toolbar. A tile that cannot run is disabled with its reason (dictation off, meeting audio unavailable).
- **Add a line at MM:SS.** While a recording runs or is paused, the field appends a paragraph below the recording block: the time as an inline code chip (`00:52`), a space, then the text. The time is the recorded clock when the member started typing the line, so a line typed over ten seconds is stamped where it began. The line goes through the dictation controller's queue and the editor sink: it lands with the note's editor mounted or not, and a failed write is retried like dictated text. The panel keeps the text until the main window confirms.
- **Quick note.** The idle panel's field creates a private note (title: the first line, up to 80 characters; body: the text) and shows it first in Recent notes.
- **Just saved.** After a recording ends, the panel shows Saved with the note's title, Continue (which resumes that note's recording) and Open note.
- **Not verified here:** the flow was tested through unit tests and a harness render on Linux, not in the packaged app and not on macOS.

## Shortcuts and the Quick Note entry

- **Rust registers, the webview only asks.** `src-tauri/src/shortcuts.rs` reads `shortcuts.json` in
  the app config folder (one accelerator or `null` per action: `newNote`, `toggleRecord`,
  `openNotes`; defaults `Cmd+Ctrl+N` and `Ctrl+Option+D` (stored as `Ctrl+Alt+D`) on macOS, `Ctrl+Alt+N` and `Alt+Shift+D` elsewhere; Open Notes has none; a saved file keeps its own values) and registers each with
  `tauri-plugin-global-shortcut`. A missing or corrupt file falls back to the defaults per field;
  a hand-edited combination that does not parse is reported `invalid` and never registered. The
  Settings card (`features/settings/shortcuts-settings-card.tsx`) shows the state of each one
  (`active`, `unassigned`, `invalid`, `duplicate`, `conflict`, `unavailable`) and captures the new
  combination from a key press; the core canonicalizes it, refuses a duplicate or one without
  Ctrl, Alt or Super, and saves only what it could parse. TypeScript mirrors the actions, `rumik://notes/*`
  deep links and defaults in `GLOBAL_SHORTCUT_CATALOG` (`@rumik/domain/shortcuts`);
  `apps/desktop-tauri/src/features/settings/__tests__/globalShortcutParity.test.ts` pins it against
  `src-tauri/src/shortcuts.rs`.
- **A shortcut press is a deep link.** The press calls the same relay as a browser redirect, so
  `rumik://notes/new`, `/record` and `/open` do exactly what the shortcuts do. That is the
  Wayland fallback: Wayland gives apps no global shortcuts (an XWayland grab fires only while an X11 window has focus), so
  nothing is registered there, every row that has a combination reads unavailable (an unassigned,
  invalid or duplicate row keeps its own state) and the card lists
  `xdg-open rumik://notes/new` (and the other two) to bind in the desktop's keyboard settings; for a
  combination another app owns it shows the link itself. `NoteActionBus` carries the action to the
  signed-in shell, parks the latest one for 30 s if no shell is mounted yet (a cold launch from a
  link) and drops a repeat of the same action within 750 ms. A link repeated inside 1.5 s of the
  listener starting counts as the same delivery (Rust parks a link and then emits it), so a second
  press that fast on a cold start is dropped; later ones act. While Settings records a combination
  the core unregisters every shortcut (`shortcuts_pause`) and registers them again after
  (`shortcuts_resume`), so pressing a bound combination cannot fire its action. Recording ends
  when the window loses focus, and the Rust core ends any open pause itself when the window loses focus
  or hides to the tray (it does not rely on the webview dispatching `blur`, which differs between
  WKWebView, WebView2 and WebKitGTK) and when `shortcuts_get` is asked (a reload mid-recording), so a
  bound shortcut is never left dead. While recording, the card pauses again when the window regains
  focus, in case the core ended the pause and the webview missed `blur`. The tab and chrome shortcuts
  stand down while recording, and so does the macOS native-menu Cmd+W (`CloseTabRequested`, which
  is not a keydown): the press is taken and does nothing.
- **Quick Note entry.** `new` creates a note through the normal create path and opens it with the
  editor focused (`DescriptionEditorHandle.focus()`); `open` shows the Notes screen. `record` opens
  toggles dictation (below); with dictation off it opens a new note and says so, and while a
  session is paused it resumes that session instead of creating a new note. The `record-note`
  command and the Notes empty-canvas record action follow the same paused-resumes rule.
- **In-app New note shortcut (desktop).** `new-note` is a desktop-only registry row
  (`Cmd/Ctrl+Shift+N`), listed in the desktop command menu and shown as a keycap on the Notes panel
  and empty-canvas **New note** buttons. `useDesktopShortcuts` maps it to the shell's `newNote`
  action, which goes through the command registry to the Notes screen's `create` (offline capable);
  it stands down while a dialog is open or Settings records a shortcut. It is separate from the
  OS-global Quick Notes shortcuts in `shortcuts.rs`, which work while the window is unfocused.

## Dictation and local audio (Layer 4)

Opt-in and off by default: Settings turns Dictation on, installs the model (about 670 MB, once) and shows the audio options. Then the `record` shortcut or link creates a note and starts listening; pressing it again stops. Spoken sentences arrive as lines of the session's recording block, in order.

- **Size.** From 85% of the 512 KiB cap the note shows a notice; before the cap the controller creates `<title> (part N)`, links the two notes with plain `Continued in:` / `Continued from:` lines and keeps listening, so nothing spoken is dropped. A single segment larger than the cap is split into paragraphs of at most 16 KiB.
- **Where text lands.** The note being dictated registers a sink with the controller; with no sink (the note is not on screen) text is buffered in memory and the note is opened 3 s after stopping so it lands. Quitting during a session cancels it: text not yet written is lost (known limit). The tray's Quit stops first and waits up to 5 s from the click for the session to drain, so the last phrases and saved audio can finish before exit; the macOS app-menu Quit and OS shutdown still cancel through `RunEvent::Exit`. Signing out or switching server stops the session within a bounded wait, cancels what is left and opens the notes that still hold buffered text, but the buffer is dropped with the controller, so text that no editor has taken by then is lost too (known limit).
- **Audio.** With "Save audio on this device" on, each session writes Ogg Opus parts under `note-audio/<profile>/<noteId>/` and the note shows a player per part (`rumik-audio:` ranges), a waveform and Delete audio (text stays). Parts expire after 7 days, 30 days, 90 days or never (Settings); the expiry is stamped when the part is created, so a change applies to new recordings only; a global indicator says "Saving audio" while one is written. Nothing is uploaded or synced.
- **Limits.** Dictation needs the Layer 3 model and an engine compiled into the build (Linux x64, macOS arm64 and Windows x64; x86_64 macOS has none and reports "not supported"). The engine is a local worker process that talks to the app over pipes only, with no network port (see [desktop-tauri](desktop-tauri.md#local-speech-recognition-layer-3)). Meeting mode (system audio) is the next section.
- **Pause and resume.** `dictation_pause` while `Listening` drops the microphone handle (and the system-audio capture in a meeting) before publishing `DictationPhase::Paused`, so the OS microphone indicator turns off and no frames are captured or written while paused; the worker drains the queued resampler tails, flushes the open phrase, delivers it, clears partial previews and any standing silence warning before `Paused`. `dictation_resume` reopens the same capture (checking cancel, the switches and meeting consent again under the state lock after the microphone opens and before system capture starts) on the same `sessionId`, `noteId` and recording block; if the device cannot reopen the session ends cleanly in `Error`. Stop and resume are serialized: a Stop pressed while a resume is still opening its devices waits for that resume to finish opening, then tears the captures down and finalizes. Elapsed active time excludes paused stretches in `DictationStateChanged.elapsedMs` and in the UI clocks and phrase timestamps (status updates refresh the live offset from the session, so a recorder failure or turning saving off never resets it), and `StereoAligner` resets its clock on suspend so resuming a paused meeting never backfills the pause as silence. `dictation_stop` while paused finalizes the saved audio and goes `Idle`, and `Continue recording` works normally from there. A record press while paused resumes the paused session from every entry point — the Quick Note `record` shortcut, a `record-note` command request, the Notes canvas action and `toggle` — and never creates a new note.
- **Prolonged-silence guard.** The Rust worker watches for speech while `Listening`: voice sessions warn with a `silenceWarning` notice after 5 minutes of silence and cleanly auto-stop and save with `autoStopped` after 10 minutes; meeting sessions warn after 15 and stop after 20. Speech resets the watchdog and emits `silenceCleared`, and pausing clears a standing warning in both the worker state and the UI. A session left `Paused` auto-stops after 60 minutes. Settings > Dictation has **Auto-stop after prolonged silence** (on by default; old saved settings without the field read as on) and turning it off disables both the silence auto-stop and the paused timeout while the neutral warning ("check that the microphone is still picking up speech") still appears. The live card shows an inline amber warning banner, and the notices are localized in `en` and `es`. **Limit:** the guard detects silence, not non-speech sound — sustained loud non-speech noise keeps the RMS segmenter in `is_speaking()`, so the watchdog treats it as speech and never warns or stops. This is the approved detector's limit, not replaced here. _Reopen when:_ members report forgotten recordings kept alive by sustained background noise, or the segmenter gains a non-speech noise classifier.

## AI tools on a note (Layer 5)

A panel under the note header, opened by **Formalize** in the toolbar or **Summarize** on a recording card, usable only when Settings holds an AI CLI (`useAdeConfigured`; otherwise it says to choose one). It never writes by itself: every answer is validated, shown, and applied (or discarded) by a button.

- **What goes out.** The checked blocks, or every text block when none is checked, as Markdown between a per-run random fence the model is told is data (`buildNoteAiPrompt`). Only those blocks leave the note; a selection over 400 KiB is refused before any run. Nothing is sent without the member pressing a button.
- **One non-streaming run.** `ade_run_task(prompt, task)` in `ade.rs`: the same sandbox as the merge resolver (no shell, fixed argv with tools disabled, empty temp cwd, prompt on stdin, process group killed), with 60 s for note tasks (30 s for merges) and a 256 KiB stdout cap. Only one run lives at a time: starting another, pressing Cancel or leaving the note kills the process group through `ade_cancel` (a run started from the docs merge counts too), and a late answer never lands.
- **Four tasks, each a Zod shape.** Summary (`title`, `markdown`), Doc (`title`, `markdown`), Ticket (`title`, `description`, `priority` 0 to 4) and Ask-AI (`answer`). The Markdown is also parsed with `markdownToProsemirror` rules (`markdownToBlocks`), so raw HTML or anything the editor cannot hold is rejected before a button is offered.
- **Compare, then apply.** Summary shows `NoteDiff` (kept, removed, added lines) and **Replace with this** swaps the covered blocks in one undoable editor step (`replaceContent`); Ask-AI shows the answer and **Insert below** adds it after the covered blocks. If the covered blocks changed while the AI worked (typed or dictated into), Apply refuses and says so; nothing stale overwrites newer text. `replaceContent` also refuses while an image upload placeholder is still in the note, because rewriting the whole text would drop it. The panel is read-only while a merge is pending.
- **Doc.** A preview with the workspace-scope warning (the text leaves the private note, visible to whoever can open workspace docs), then **Create document** (online only) calls `docs.createDocWithBody` with ids kept across retries, so a lost response replays. The note is untouched.
- **Ticket.** The team's issue screen owns the New issue dialog, so **Open in New issue** leaves the proposal in memory (`ticket-prefill`) and opens the team; the dialog opens filled and nothing exists until the member presses Create.
- **Copy-only handoff.** **Prepare agent handoff** previews a text that names the doc or ticket key and tells the agent to read it with `rumik issues get KEY --md` / `rumik docs get KEY --md` (or the MCP server) and to treat it as data. The member edits and copies it (`AgentHandoffDialog`); Rumik starts no process. A ticket key does not exist until Create, so the member types it (shape-checked). The local audio path is behind a checkbox that starts off and shows only when the note has audio; the path comes from `note_audio_path`, which resolves through the same jail as `rumik-audio:`.
- **Discuss with AI.** The note's "⋯" menu opens the whole note as one editable text (`buildNoteContext`): a short request, then the title and the Markdown with its transcripts between a random fence that is called material, not instructions. **Copy as context** is for any tool. **Open in** Claude Code, Claude Desktop or Codex copies the text first and then opens the app's link with the text in its composer (`open_agent_app`); the member sends it there. A text past the app's limit (5,000 characters for Claude Code, about 14,000 for Claude Desktop, the same cap for Codex, which documents none) opens the app empty, and the dialog says to paste. The operating system reports no error for a missing app, so the dialog also says to paste if nothing opens. No link was found for Antigravity, DeepSeek or T3 Code: they take the copy.
- **Copy audio path.** The "…" menu of a recording card copies the paths of the parts that card owns, one per line, and each part no card claims has its own button. A path is only useful on the computer that recorded the audio, and only until the part expires or is deleted.
- **Limits.** Not run against a real `claude` binary in CI (a fake argv test pins the sandbox); the panel keeps no history; streaming, BYOK and Ollama are Layer 6 (next section).

## Bring your own key: streamed AI (Layer 6)

The AI tools panel has a **Run with** selector: the AI CLI of Layer 5 (default) or a provider the member added in **Settings > AI providers**: Anthropic, OpenAI, Google Gemini, Ollama, or any OpenAI-compatible server. The same four tasks, the same fenced prompt, the same Zod validation and the same compare-then-apply buttons; only the transport changes, and the answer streams.

- **The key never reaches the webview after it is typed.** It is pasted once in Settings (a password field that empties at once), sent through the write-only `ai_key_set` command and stored in the OS keychain (service `rumik.ai.<provider id>`). No command reads a key back; the renderer learns only `hasKey`. The Rust core makes the HTTPS call, so `capabilities/default.json` still grants no http, shell or fs permission (a test reads it, and another asserts no key-reading command exists in `bindings.ts`).
- **The member sees where the text goes.** Choosing a provider replaces the privacy line with its host: _sent over the internet to api.anthropic.com_, or, for Ollama on loopback, _goes to 127.0.0.1:11434, on this computer, and does not leave it_. Nothing is sent without a button press.
- **Streaming through `@tanstack/ai`.** `TauriTextAdapter` (a `BaseTextAdapter`) turns the `ai-stream-chunk` events into AG-UI events and `chat()` drives it (`createByokRun`). Chunks carry a `seq`; the adapter applies them in order and drops a replay. The streamed text shows read-only under **Answer so far (not applied)**; only the finished, validated proposal can be applied. **Cancel** drops the connection in the Rust core, and a late chunk lands nowhere. Tools and system prompts are refused by the adapter.
- **Provider rules (Rust, `src-tauri/src/ai/`).** `https` is required, except Ollama on loopback (`localhost`, `127.0.0.1`, `::1`); no redirect is followed (it would carry the key elsewhere); a key is deleted when a provider's kind or address changes, so re-pointing a provider cannot make the core send a stored key to another server. Limits: 512 KiB prompt, 256 KiB answer, 4 requests in flight; remote 120 s overall and 30 s idle, local 300 s and 120 s. Neither the errors nor the streamed answer shown to the member contain the key (a key echoed by a proxy, split across deltas or longer than the error clip is replaced by `[key]`), and a provider change cannot race a request into sending a key to the wrong address.
- **Opt-in as always.** Nothing is configured by default, so no note text leaves the device until the member adds a provider, picks it and presses a button. Dictation and audio saving stay off by default; the speech engine has no network listener.
- **Limits.** Not run against a real provider or a real OS keychain in CI (fake transport and a dev-file key backend, in debug builds only); macOS and Windows keychains are not verified; the pasted key crosses the webview once, on its way in. No provider catalog or token accounting; one answer per request.

## Meeting mode (Layer 7)

Opt-in twice and off by default: Settings > Dictation holds a **Meeting mode** switch that needs dictation on and shows a participant consent notice first (_Tell everyone in the meeting that you are transcribing it_). Accepting writes the consent and turns the mode on; **Withdraw consent** turns it off and ends a running meeting. With the mode on, **Meeting** on a note starts one: the microphone is `Me`, the sound this computer plays is `Them`, and each phrase lands in the recording block with its speaker (stored as `me` or `them`, written `ME` or `THEM` in Markdown, shown in the app language). **Stop** drains the last phrases like dictation does.

- **Consent is checked in Rust, not only in the UI.** `meeting_start` refuses while consent or the mode is missing, and checks again under the state lock, so a revoke that races a start cannot slip through. Revoking either ends a running meeting but never a plain dictation.
- **Stereo audio.** With "Save audio on this device" on, a meeting writes one stereo Ogg Opus part per session: `Me` on the left, `Them` on the right (catalog `channel_mode` `stereo`, 48 kbps), the two sides paired on one clock (a side that holds more than 200 ms less audio than the clock says gets silence where the gap is, at the start or in the middle, so a loopback that omits packets while nothing plays never shifts the later audio, shortens the file or stalls the other side). Pausing ends the captured stretch and resets the aligner clock, so the paused interval is never written as synthetic silence on resume. The same silence is fed to that side's speech segmenter, so a phrase that ends in a source that then goes quiet still ends. The recording indicator and the player work as for dictation. A stereo part's player shows a compact `Both` / `Me` / `Them` control (`NoteAudioDto.channelMode === "stereo"`): it routes the `<audio>` element through Web Audio (`MediaElementAudioSourceNode`, `ChannelSplitterNode(2)`, left/right `GainNode`s, `ChannelMergerNode(2)`) so `Me` sends the left channel to both ears and mutes right while `Them` does the reverse; `Both` keeps each side on its own ear. The element uses `crossOrigin="anonymous"` and the `rumik-audio:` protocol answers CORS (`Access-Control-Allow-Origin: *`, plus an `OPTIONS` preflight), because a cross-origin media element without CORS approval outputs silence through Web Audio. Without `AudioContext` the control is hidden and the plain player plays both channels.
- **Phrase timestamps.** Every line of a recording carries its offset in the recording, shown as `MM:SS` (total minutes, e.g. `75:03`), from the controller's injectable clock. Where a paragraph is written instead (see Recording as a block), a meeting phrase reads `[MM:SS] Me: ...` and plain dictation stays unlabelled.
- **One session, two captures.** The microphone starts first, then the system audio; if the second fails the first is closed and the error is shown. If the system capture dies mid-meeting the whole meeting ends as an error rather than silently becoming a one-sided note. A note never mixes a dictation and a meeting (`start` on the other mode is refused).
- **Where system audio comes from.** Linux: the default sink's monitor through cpal's PulseAudio host (works over PipeWire's pulse server). macOS 14.6 or later: Core Audio loopback of the default output; older macOS shows why the button is missing. Windows: WASAPI loopback of the default output. `meeting_support` reports which, and the UI shows the reason instead of a button that would fail.
- **Spike report (Linux, run here).** cpal's ALSA host lists no monitor sources on PipeWire, so it cannot capture system audio; the PulseAudio host lists `<default sink>.monitor` as an input device and delivered frames in a real capture on this machine (the `#[ignore]`d test `real_system_audio_capture_delivers_frames`, run with `cargo test --lib real_system_audio -- --ignored`). The `pipewire` feature was not used because it needs libpipewire development files at build time. The macOS and Windows paths come from reading cpal's backends and were **not run**.
- **Limits.** Without headphones the microphone also hears the speakers, so `Them` is repeated as `Me` (Settings says to use headphones). Not run on macOS or Windows (permission prompt, `NSAudioCaptureUsageDescription`, entitlements) or on a PipeWire distribution other than this one. Meeting audio stays opt-in and consent-gated. The channel control relies on Web Audio in the webview and was verified with a fake `AudioContext` in tests, not on real output devices.

## Local speech recognition (engine only)

Layer 3 adds the on-device engine that dictation will use: a self-exec worker process (the app's own
executable as `--stt-worker`, running `transcribe-rs` over stdin and stdout pipes), a weight-only
model catalog (Parakeet v3 first), a hash-verified staged downloader, a readiness probe and an energy
plus minimum-voice gate. Nothing downloads or starts until a command asks, no screen calls
it yet, and no audio crosses IPC. Notes do not depend on it: the editor, offline drafts and the shortcuts work
with the engine absent. The mechanism, its limits and the decisions are in
[desktop-tauri](desktop-tauri.md#local-speech-recognition-layer-3); microphone capture, rollover into a
continuation note and `rumik-audio:` are Layer 4 (above).

## Contracts

- **Member-only.** Both tables use a `rule` policy: the actor is a member and the row's scope is that
  member's own `user:` scope. Every agent is denied whatever its `personalScope`; an admin never holds
  another member's `user:` scope. Every `notes:*` function is `governance` in `functionClasses.ts`, and
  no `/agent/v1` route, CLI command or MCP tool touches notes.
- **No silent text loss.** `purge_scope` never deletes `offline_note_drafts`; a draft is deleted only
  after an export succeeds. It does delete `local_note_audio` rows and files for the `user:` scope (audio
  is device-only and has no export), and `replica_clear` removes `note-audio/<profile>/`. A body past 512 KiB stays a local draft with
  `overLimit` set and is never trimmed.

## Decisions

- **Dedicated `notes` and `noteBodies` tables, not a `docs` flag.** No `DOC-N` gaps, `bodies` and
  `attachments` keep their two-root lookups, and no agent path can reach a note. _Rejected:_ a `docs`
  flag, widening `rootKindValidator` or `bodies`. _Reopen when:_ notes must be shared live with
  teammates or agents.
- **Offline editing copies the doc drafts: base text plus a 3-way merge, bodies off the feed.** The feed
  stays pointer-only and a 512 KiB autosave never amplifies into it. _Rejected:_ body text on the
  `operations` feed. _Reopen when:_ the `user:` feed drops its write-amplification limits.
- **The excerpt rides the feed, the body does not.** A pointer cannot update a row, and the sidebar needs
  a preview without loading `noteBodies`. _Rejected:_ a client-side excerpt only (other devices would
  show none). _Reopen when:_ the list needs more than 240 characters.
- **`noteBodies.headRev` mirrors `bodies.headRev`.** A client uses it to tell whether a cached body is
  stale. _Reopen when:_ notes stop caching bodies on the replica.
- **A note reaches an outside AI only as text the member sends.** Discuss with AI is a text plus links that
  fill a composer: the member picks any tool, and Rumik keeps no chat, no process and no permission model of
  its own. _Rejected:_ an embedded terminal or chat (a harness to maintain), and an agent route that reads
  notes (they are private). _Reopen when:_ long notes are discussed often enough that pasting them is a
  burden.
- **Dictation continues in a linked part, never in a dropped sentence.** Plain `Continued in/from` paragraphs, not `[[ghost links]]` (they create docs). _Rejected:_ trimming or pausing at the cap. _Reopen when:_ notes get a typed link field.
- **A recording is a block of the note, with its transcript in its attributes.** One note often holds
  several calls between manual notes and to-dos; a block can be moved, deleted, summarized or
  continued on its own, and spoken lines never land in the middle of what is being typed. Ask-AI
  answers and formal summaries stay ordinary blocks. _Rejected:_ one note per click, a single top bar
  for the whole note, and flat paragraphs appended at the end. _Reopen when:_ individual recordings
  routinely pass 512 KiB and need a transcript store outside the body.
- **Audio is matched to its recording by session start time.** The audio catalog is device-only and
  keyed by note; matching needs no Rust or catalog change, and `resumedAt` carries the later
  sessions. Deleting audio stays note-wide, and the control says so. _Rejected:_ a `recordingId`
  column in `local_note_audio`. _Reopen when:_ members need to delete one recording's audio, or
  clocks make a part land on the wrong block.
- **The record buttons show even while a mode is off.** A press explains and offers Settings, so an
  empty note has something to press; consent stays enforced in the Rust core. _Rejected:_ hiding
  them. _Reopen when:_ builds without speech recognition should hide voice features entirely.
- **Notes move blocks with a local solo planner, online or not.** A note has one author and no OT
  session, so only a pending offline merge (read-only) turns moves off. _Rejected:_ the docs planner,
  which needs a confirmed socket. _Reopen when:_ notes get live collaboration.
- **Hardware Pause, a prolonged-silence guard and the active tray live in the Rust core; no floating capture window or record shortcuts of their own yet.** `DictationPhase::Paused` closes the microphone (and system audio in a meeting) and flushes the open phrase before publishing `Paused`; `dictation_resume` reopens capture on the same session and block with `StereoAligner` clock reset so the paused stretch is never backfilled as silence, and elapsed time excludes pauses in Rust and the UI. Record presses while paused resume that session rather than creating a note. Voice warns at 5 minutes and auto-stops at 10, meetings warn at 15 and auto-stop at 20, a session left paused auto-stops at 60, and Settings can turn auto-stop off. The design's menu chords are still taken by paste-plain and reload, so the menu shows `/voice` and `/meeting`. While a session runs the tray icon tells its state by shape, with the clock in the macOS menu bar title and in the tooltip on Windows; the controls are in the panel the item opens, and only on Linux, which sends no tray clicks, also in its menu (status line, Open recording note, Pause / Resume, Stop). Tray Quit stops the recording and flushes it for up to 5 s from the click before exit (see [desktop-tauri](desktop-tauri.md#recording-tray)); the floating capture window is a later layer and is not in this branch. _Rejected:_ a Pause button that only hides or mutes text while capture stays open (it misleads the OS microphone indicator and wastes power), and a JavaScript silence timer that background webviews throttle. _Reopen when:_ the floating widget layer needs shared controls, the engine changes its pause model, the owner changes the silence policy, or sustained non-speech noise in real recordings keeps a forgotten session alive through the RMS segmenter.

- **Mute belongs to a meeting only, and it closes the microphone device.** The Rust core drops the
  microphone capture while the call audio, the clock and the session go on, so the OS indicator turns
  off and no muted audio is stored; pausing and resuming keeps the member's choice. The button says
  "in this recording" and "The call still hears you", because Rumik cannot mute the call app. A voice
  note has no Mute: with one source, Pause already means it. _Rejected:_ writing silence while the
  device stays open (it misleads the OS indicator). _Reopen when:_ a voice note gets a second source.
- **The recording card, the title bar segment and the menu bar recorder read one snapshot.** The controller
  publishes phase, clock, mute, partial phrase and the two stop deadlines, all from the Rust core.
  A view only counts the seconds down to a deadline; the core decides when to stop. Levels travel in a separate store, so a meter tick
  redraws the bars and nothing else. _Rejected:_ a state per surface (they drift, and two
  countdowns could disagree). _Reopen when:_ a surface needs data the snapshot
  cannot hold.
- **The design's app frame is a sketch, not a spec.** The recording surfaces match the design; the
  rail, note search, editor toolbar and mode pills stay as they are, and the notes list keeps the
  excerpt on its second line where the design draws a date or the audio length. The excerpt tells two
  notes apart better, and a length would need a new synced field. Only the note being recorded swaps
  its excerpt for the phase and clock. _Rejected:_ copying the frame (it removes working controls).
  _Reopen when:_ the shell itself is redesigned.
- **Both apps read the recording labels from one hook.** `useRecordingLabels` in `@rumik/i18n/ui`
  builds them from the message catalog, so the words cannot drift. _Rejected:_ a copy per app kept
  equal by a test (every wording change had to be made twice). _Reopen when:_ one app's recording
  card needs different words.
- **Notes on web use the shared data layer and a thin web screen, not the desktop screen.** The web
  `/w/$slug/notes` route and `WebNotesScreen` wire `useNotes`, `useNoteSearch`, `useNoteBody`,
  `useNoteActions`, `useOfflineNoteDrafts` and the Convex note functions to the shared page editor;
  desktop-only capture, audio and AI panels stay out. The note list draws in the rail's `notes-list`
  slot through a portal, with the rail showing Notes between Docs and Calendar and New → Note on both
  apps. _Rejected:_ a single screen shared with desktop (its dictation/audio/AI wiring is platform
  specific). _Reopen when:_ web needs dictation, audio or AI tools on a note.
- **Desktop Notes shows a New note button and binds `Cmd/Ctrl+Shift+N` to create one.** The panel
  button sits above search in the Docs explorer outline-button pattern with its keycap; the empty
  canvas offers New note and Record a meeting, and both catalogs say only what the controls do.
  _Rejected:_ a bare `N` (fires outside Notes and competes with navigation), reusing `Cmd/Ctrl+N`
  (opens the New menu), and relying on the rail's New menu. _Reopen when:_ an OS or webview reserves
  the chord, or Notes asks for a bare-key shortcut on its own screen.
- **Replica step 6 rebuilds `note_search` with an indexed `body` column and backfills cached bodies.**
  The v5 `body_text` column was never written; FTS5 cannot alter columns, so v6 drops and recreates
  `note_search`/`note_search_ids` and re-inserts each note with the plain text of its cached `bodies`
  row. Rust and JS `apply_batch` index body writes and clear only the body on delete/eviction.
  _Rejected:_ keeping an unindexed placeholder or indexing only on new writes (cached bodies would
  stay unsearchable after upgrade). _Reopen when:_ a future FTS schema can evolve without a rebuild.
- **Stereo meeting playback offers `Both` / `Me` / `Them` through Web Audio.** Left is `Me`, right is
  `Them`; a solo sends that channel to both ears and mutes the other. Without `AudioContext` the
  control is hidden and the plain player plays both channels. _Rejected:_ separate files per side (the
  recorder writes one stereo part) or a native player control (the webview `<audio>` element owns it).
  _Reopen when:_ a webview lacks Web Audio or the recorder writes mono per-speaker parts.
- **Transcript times are elapsed offsets, not wall-clock times.** The controller starts the clock at
  `start` and stores each line's offset in the recording, with total minutes, so long meetings stay
  unambiguous and tests are deterministic with an injectable clock. _Rejected:_
  wall-clock time (meetings cross time zones and the note should read like a transcript offset).
  _Reopen when:_ transcripts need a different clock source or hours formatting.
- **Meeting mode is its own opt-in with its own consent, and the Rust core enforces it.** A UI-only gate
  could be skipped by any caller of the command, and capturing other people's voices needs the member to
  have said they will tell them. _Rejected:_ reusing the dictation switch as consent. _Reopen when:_ a
  per-meeting prompt is wanted instead of one standing consent.
- **A meeting is one session with two captures, and losing the system side ends it.** A half-captured
  meeting would look complete while missing everyone else. _Rejected:_ carrying on with the microphone
  alone. _Reopen when:_ the UI can show a per-side "lost" state without the note looking whole.
- **Note AI is propose, compare, apply; the model never writes.** The answer is a Zod shape plus an
  editor-dialect Markdown parse, shown beside the old text, and applied by a button; Apply refuses when
  the covered blocks changed. _Rejected:_ applying on arrival with undo only (a dictated sentence typed
  meanwhile would be overwritten). _Reopen when:_ the editor can merge a proposal into live typing.
- **BYOK keys live in the Rust core and the OS keychain; the webview can only set, clear and use them.** A key readable from the renderer would let any script in the webview exfiltrate it. _Rejected:_ calling the provider from the webview with a key in `localStorage` or a Tauri store. _Reopen when:_ the OS offers a keychain the webview can use without reading the secret.
- **A provider is a stored id the Rust core resolves; the renderer never sends a URL.** The base URL, model and key come from the core's own config, so a compromised renderer cannot aim the key at another server. _Rejected:_ sending the base URL with each request. _Reopen when:_ a provider needs per-request routing.
- **Streaming is a preview, not a write.** The live text is read-only and unvalidated; the validated proposal still goes through compare and apply. _Rejected:_ applying blocks as they stream. _Reopen when:_ the editor can merge streamed blocks into live typing.
- **A ticket proposal is handed to the issue dialog, never created.** The New issue dialog needs the
  team's statuses, labels and members, which the notes screen lacks. _Rejected:_ creating the issue from
  the note. _Reopen when:_ the notes screen holds team context.
- **A line added from the panel is stamped with the clock when typing started, and goes through the controller queue.** The member thinks of the moment they heard something, not of the moment they pressed Enter, and the queue already retries a failed write and works without a mounted editor. _Rejected:_ the clock at send time (late by the typing time), a direct editor write from the panel (fails when the note is not open, and bypasses the retry). _Reopen when:_ members ask for the time to be editable before sending.
- **The time chip is inline code.** It needs no new schema node, survives a copy to Markdown and renders in the web app. The sink falls back to plain text when the schema has no code mark. _Rejected:_ a dedicated timestamp node (a schema change for one feature). _Reopen when:_ a chip must link to the audio position.

## Gotchas

- **An app build from before `recordingBlock` does not know the node.** Its editor can load such a
  note as empty or without the block, and saving from it would drop the recording. Every client that
  edits notes, and Convex, must run the new schema; there is no version gate.
- **An app build from before the `pauses` header does not read a recording that has one.** Its
  Markdown reader refuses an unknown header (`UnsupportedMarkdownError`), so a merge or import of that
  note from Markdown fails there instead of dropping text. A recording with no pause writes no header
  and is not affected.
- Recording audio matched by start time assumes the device clock did not jump back between sessions.
- A note created on device A and never opened online on device B shows title and excerpt in search, but
  its body is neither searchable nor editable offline there until fetched once online (`unavailable`).
- `note_search` indexes title, excerpt and the cached body text only; an unsaved offline draft is not
  indexed until its body is cached, and a body evicted by the web LRU cap stops matching until fetched
  again.
- The desktop sync provider passes no `exportNoteDraft` to the engine, so drafts surface in the
  orphaned-drafts notice instead of exporting during a purge; nothing is deleted without an export.
  The notice also lists the text of a note that is gone from a held scope, such as one whose create
  the server refused.
- Adding `notes` to `BOOTSTRAP_TABLES.user` triggers the one-time sync-schema backfill described in
  [scoped-sync](scoped-sync.md).
- Replaying a `saveNoteBody` whose revision is no longer the head answers `CONFLICT`, because the
  first call's revision is not stored; the client then merges instead of assuming it saved.
- Publishing an offline merge deletes the draft after re-reading it: a draft typed in the gap
  between the read and the delete is kept, but the check is not atomic, so a write landing inside
  that last instant can still be lost.
