# Quick Notes, Pluggable Local STT (Parakeet v3), Optional Local Audio & AI Formalization

- **Status:** proposed (2026-12-19). Tracker: [#212](https://github.com/niway-dev/rumik-workspace/issues/212).
- **Parent docs:** [docs-bank](../features/docs-bank.md), [desktop-tauri](../features/desktop-tauri.md), [scoped-sync](../features/scoped-sync.md), [architecture](../architecture.md).

## Summary (one minute)

Rumik Desktop adds strictly private **Notes** that capture ideas and meetings offline without burning `DOC-N` numbers. Customizable shortcuts (with a `rumik://` Wayland fallback) open a note immediately. Rust manages pluggable local STT engines (starting with `parakeet-tdt-0.6b-v3-int8` on `sherpa-onnx`), native `cpal` mic capture, and opt-in local Ogg Opus audio. Inside one note, users combine audio, live transcript, Ask-AI Q&A, and formalization—selecting one block or the whole note to summarize, spawn `DOC-N` docs, prefill feature tickets, or copy a safe CLI handoff.

<!-- visual: quick-notes-architecture -->

```mermaid
flowchart LR
  Hotkey["Shortcut / rumik://"] --> Capture["Rust Audio (cpal / Loopback)"]
  Capture --> STT["Pluggable STT Sidecar (Parakeet v3)"]
  STT --> Note["Private Note (user: only, no DOC-N)"]
  Note --> AI["Sandboxed AI (ade.rs / Rust BYOK)"]
  AI --> Out["Inline Diff · DOC-N · Ticket · Copy Handoff"]
```

## What changes

| Thing             | Today                                        | After                                                                         |
| ----------------- | -------------------------------------------- | ----------------------------------------------------------------------------- |
| Quick notes       | Only `docs` consuming workspace `DOC-N`      | Dedicated `notes` + `noteBodies` in `user:` scope; no `DOC-N`, offline drafts |
| Desktop capture   | Open app, navigate to Docs, click New        | Per-OS customizable shortcuts + `rumik://notes/*` deep-link fallback          |
| Local STT         | None in Rumik Desktop                        | Compiled runtime manifest + pluggable `SttEngine`; Parakeet v3 first          |
| Audio recording   | Images/video/PDF only in `attachments`       | Opt-in local Ogg Opus via `rumik-audio:`; formal docs stay text-only          |
| Meeting capture   | External app (Yui)                           | Dual-channel `Me`/`Them` meeting mode after Linux/macOS capture spike         |
| AI formalization  | `ade.rs` resolves offline doc conflicts only | Whole-note or block formalization, inline compare, Ask-AI Q&A                 |
| Execution handoff | Manual copy to CLI/ADE                       | Copy-only structured handoff (ticket/doc key) after explicit review           |

## Decisions

| #   | Decision                                                                                                                         | Why                                                                                                                             | Reopen when                                     | Lands in                                 |
| --- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- | ---------------------------------------- |
| 1   | Dedicated `notes` + `noteBodies` tables restricted to member-only `user:` scope, no `DOC-N`, no `/agent/v1` route                | Avoids `DOC-N` gaps, keeps `bodies`/`attachments` untouched, prevents agent leaks. Rejected: `docs` flag or widening `bodies`   | Notes must share live with teammates or agents  | `docs/features/notes.md` (created in L1) |
| 2   | Offline editing copies Layer 7.3 (`offline_note_drafts` with base text + 3-way merge) instead of pushing bodies on feed          | Keeps feed pointer-only without 512 KiB autosave churn. Rejected: body text on `operations` feed                                | `user:` feed drops write-amplification limits   | `docs/features/notes.md`                 |
| 3   | One note holds separable sections (Audio, Transcript, Ask-AI, Formalized) with whole-note or block selection                     | Supports in-place comparison and selective formalization into docs or tickets. Rejected: forced split per click                 | Notes routinely exceed 512 KiB before rollover  | `docs/features/notes.md`                 |
| 4   | Pluggable `SttEngine` trait; compiled-in `sherpa-onnx` runtime manifest + user-extensible weight-only catalog; Parakeet v3 first | Process isolation, zero C++ build cost, no untrusted executable downloads. Rejected: in-process `ort` or user-supplied binaries | Tauri mobile requires in-process Rust ONNX      | `docs/features/desktop-tauri.md`         |
| 5   | Native `cpal` mic capture + opt-in local Ogg Opus via `rumik-audio:` (`saveAudio = false` default)                               | Avoids Linux WebKitGTK mic bugs, zero cloud cost, pure Ogg container. Rejected: WebView `MediaRecorder`, `.mka`, cloud upload   | Audio playback is required on Web/mobile        | `docs/features/desktop-tauri.md`         |
| 6   | Customizable shortcuts in `shortcuts.json` (per-OS safe defaults) plus `rumik://notes/*` deep-link fallback                      | Keeps `AppSettings` `Copy` and works under Linux Wayland. Rejected: single hardcoded shortcut                                   | Wayland gains universal global-shortcut portals | `docs/features/desktop-tauri.md`         |
| 7   | Layer 5 uses non-streaming `ade.rs` + Zod; Layer 6 adds Rust Keychain BYOK/Ollama + `@tanstack/ai` stream in desktop app         | `ade.rs` returns one string; keys never enter WebView JS; `web-ui` stays Tauri-free. Rejected: JS keys or premature streaming   | Web app needs server-proxied BYOK formalization | `docs/features/notes.md`                 |
| 8   | Layer 5 execution handoff is copy-only (referencing `KEY-N`/`DOC-N`), never spawning a tool-enabled CLI                          | Preserves `ade.rs` tool-disabled boundary against spoken prompt injection. Rejected: auto-launching Claude Code on note text    | Separate signed tool-execution spec is approved | `docs/architecture.md`                   |

## Layers

| #   | Goal                                                                                                                                                 | Criteria             | Risk      | Depends on |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------- | --------- | ---------- |
| 1   | Member-only `notes` + `noteBodies`, replica migration (`note_search`, `offline_note_drafts`, `local_note_audio`), Notes UI, `docs/features/notes.md` | AC1, AC2, AC11       | 🟡 Medium | —          |
| 2   | Per-OS customizable shortcuts (`shortcuts.json`), `rumik://notes/*` Wayland fallback, Quick Note entry                                               | AC3, AC11            | 🟡 Medium | Layer 1    |
| 3   | `SttEngine` trait, compiled `sherpa-onnx` manifest, atomic SHA-256 downloader, Parakeet v3 sidecar + `ys_log_probs` spike                            | AC4, AC5, AC11       | 🔴 High   | Layer 1    |
| 4   | Native `cpal` 16 kHz dictation, 512 KiB rollover, opt-in local Ogg Opus + `rumik-audio:` Range playback, macOS entitlements                          | AC6, AC11            | 🟡 Medium | Layer 3    |
| 5   | Block selection, inline compare, generalized non-streaming `ade.rs` + Zod (Summary, Doc, Ticket, Ask-AI), copy-only handoff                          | AC8, AC9, AC10, AC11 | 🔴 High   | Layer 1    |
| 6   | Rust OS Keychain BYOK HTTP / Ollama streaming + `@tanstack/ai` adapter inside `apps/desktop-tauri`                                                   | AC9, AC11            | 🔴 High   | Layer 5    |
| 7   | Meeting mode dual-channel audio (`Me`/`Them`, stereo Ogg Opus) after Linux PipeWire & macOS capture spike                                            | AC7, AC11            | 🔴 High   | Layer 4    |

## Open questions

- Sync private note text in `user:<memberId>` across your devices, or keep Desktop-only? Default: sync text in `user:`, audio local-only.
- For Layer 7 meeting mode, spike Linux PipeWire monitor capture first or macOS ScreenCaptureKit first? Default: Linux PipeWire first.
- Confirm per-OS shortcut defaults (macOS `Cmd+Ctrl+N`/`Cmd+Ctrl+D`; Linux/Windows `Ctrl+Alt+N`/`Ctrl+Alt+D`) plus Wayland `rumik://notes/new` binding. Default: accept.

## Out of scope

Uploading audio to Convex/R2; sharing raw notes; TTS playback; spawning tool-enabled CLIs; Web/mobile local STT.

## Failures this must protect against

- **Cross-user or agent privacy leak:** `notes` and `noteBodies` must enforce `access.actor.kind === "member"` and `scopeKey === user(memberId)` so teammates, admins, and all agent keys (even with `personalScope`) are denied; zero `/agent/v1` routes touch notes.
- **Offline data loss on reconnect or scope purge:** unsynced offline note creates/edits must preserve `base_content` in `offline_note_drafts` for 3-way merge, never overwrite newer server revisions silently, and trigger Layer 7.3's export-before-purge flow if workspace access is lost.
- **512 KiB body overflow during long dictation:** approaching the 512 KiB body cap must warn visibly and roll over into a linked continuation note (or pause with a clear error)—never silently drop spoken segments.
- **Archive traversal or untrusted executable download:** the `sherpa-onnx` runtime manifest and SHA-256 hashes are compiled into the binary; user catalog entries accept weight files only; archive extraction must reject `..`, absolute paths, and symlinks; corrupt downloads stay in `.partial`.
- **Silent STT hang, crash, or inert confidence gate:** readiness requires a 100 ms silence decode probe; wire framing is locked by a golden 1 s fixture; Layer 3 asserts `ys_log_probs` is present on the pinned sidecar; mean log-prob `< -0.3` drops and logs; orphan processes are reaped on Unix (process groups + start time) and Windows (Job Objects).
- **Local audio path traversal or leaked files after sign-out:** `rumik-audio:` resolves only `audio_id` rows belonging to the active profile under `note-audio/<profileKey>/`; sign-out, server removal, and scope purge delete `note-audio/<profileKey>/`; closing or quitting flushes Ogg Opus cleanly; a visible indicator stays on while saving audio.
- **Wayland global-shortcut silent no-op or OS shortcut collision:** shortcut registration failures never crash startup; Settings surfaces conflicts and provides the copyable `rumik://notes/new` command for Wayland compositors.
- **Prompt injection and API key exfiltration:** note/transcript text is untrusted data wrapped in per-run random fences; `ade.rs` keeps tools disabled and enforces 512 KiB prompt / 60 s timeout / 256 KiB stdout caps; Layer 6 BYOK keys live only in Rust OS Keychain (`keyring` / `DevFileBackend`) and never cross IPC to WebView JS; Layer 5 handoff is copy-only and never invokes a tool-enabled CLI automatically.

## Acceptance criteria

- [ ] **AC1** `notes` and `noteBodies` allow member-only `user:` scope, never allocate `docCounters`, and expose no `/agent/v1` route.
- [ ] **AC2** Offline note create/edit persists in SQLite (`offline_note_drafts`), merges via 3-way merge on reconnect, and exports before scope purge.
- [ ] **AC3** Per-OS customizable shortcuts persist in `shortcuts.json`, surface OS conflicts cleanly, and fall back to `rumik://notes/*` on Wayland.
- [ ] **AC4** Compiled `sherpa-onnx` runtime + `SttEngine` catalog verify SHA-256 into `.partial`, jail archive paths, and swap atomically.
- [ ] **AC5** Loopback sidecar passes 100 ms silence readiness, asserts `ys_log_probs`, gates mean log-prob `-0.3`, and reaps orphans cross-platform.
- [ ] **AC6** `cpal` 16 kHz dictation handles 512 KiB rollover; opt-in local Ogg Opus plays via `rumik-audio:` Range and deletes on sign-out.
- [ ] **AC7** Meeting mode captures mic (`Me`) + OS system audio (`Them`) into stereo/paired Ogg Opus with consent gating and speaker labels.
- [ ] **AC8** Formalize runs on whole note or selected blocks, showing inline diff before applying, creating `DOC-N`, or prefilling `NewIssueDialog`.
- [ ] **AC9** Layer 5 runs non-streaming sandboxed `ade.rs` + Zod; Layer 6 streams Rust Keychain BYOK/Ollama via desktop `@tanstack/ai` with zero JS keys.
- [ ] **AC10** Layer 5 handoff is copy-only after explicit preview referencing spawned `KEY-N`/`DOC-N` and optional local audio path; zero CLI spawn.
- [ ] **AC11** `bun run verify` and desktop `verify:rust` pass with policy, golden-frame, `ys_log_probs`, archive-jail, and hostile-prompt tests.

---

## Detailed Engineering Specification

### 1. Product Vision & Relationship to Yui

Rumik Desktop is the owner's primary source of truth. Quick Notes bridges zero-friction personal/meeting capture and Rumik's shared workspace (Docs, Issues, Sprints, Agents) without polluting team state:

1. **Private by construction:** Quick Notes are personal scratchpads and meeting captures. Neither teammates, workspace admins, nor agents can read them, and they never consume workspace `DOC-N` counters.
2. **One note as an incubator:** Inside a single Note, the user combines typed thoughts, optional local audio recordings, live Speech-to-Text transcripts, inline Ask-AI Q&A callouts (the successor path to Yui Invisible Assistant), and inline formalized comparisons.
3. **Whole-note or selective-block formalization:** Users select one or more specific blocks—or the whole note—to summarize inline, spawn a formal `DOC-N` Document, prefill one or more Feature Tickets (`KEY-N`), or copy a structured handoff for Claude Code / `rumik` CLI / MCP.
4. **Local-first audio, text-only formal docs:** Audio stays strictly local on Desktop (opt-in, OFF by default). Formal documents spawned from a note remain pure Markdown/ProseMirror text.

---

### 2. Data Model, Policy & Offline Sync (Layer 1)

#### 2.1 Convex Schema (`packages/convex-api/convex/schema.ts`)

Add two dedicated tables so `notes` never widens `rootKindValidator` (`"issue" | "doc"` in `convex/lib/validators.ts:69`) or the two-way `child` root lookups in `convex/lib/policy.ts:93, 537-560` and `attachments`:

```ts
notes: defineTable({
  ...rootFields, // scopeKey MUST equal `user:${access.member.id}`
  title: v.string(), // empty allowed; UI falls back to timestamp or first line
  mode: v.union(v.literal("quick"), v.literal("meeting")),
  tags: v.array(v.string()),
  /** Keys of artifacts spawned from this note (e.g. "DOC-42", "RMK-19"). */
  derivedRefs: v.optional(
    v.array(
      v.object({
        kind: v.union(v.literal("doc"), v.literal("issue")),
        id: v.string(),
        key: v.string(),
        createdAt: v.number(),
      }),
    ),
  ),
  /** Plain-text preview (~240 chars) for sidebar rendering without loading noteBodies. */
  excerpt: v.optional(v.string()),
})
  .index("by_logical_id", ["id"])
  .index("by_ws_scope", ["workspaceId", "scopeKey"]),

noteBodies: defineTable({
  id: v.string(), // logical id = note.id
  workspaceId: v.string(),
  scopeKey: v.string(), // MUST equal `user:${access.member.id}`
  noteId: v.string(),
  rev: v.number(),
  contentJson: v.string(), // ProseMirror JSON text <= 512 KiB
  updatedAt: v.number(),
})
  .index("by_note", ["workspaceId", "noteId"])
  .index("by_logical_id", ["id"]),
```

**Security, Policy & Registry Updates (required in Layer 1):**

- **Member-only `user:` policy (`convex/lib/policy.ts`):** Both `notes` and `noteBodies` use an explicit member-only rule:
  - Read / insert / modify require `access.actor.kind === "member"` AND `row.workspaceId === access.workspaceId` AND `row.scopeKey === scopeKey.user(access.member.id)`.
  - Every agent actor is denied regardless of `personalScope` (avoiding the trap where `guard.ts:206-216` puts the delegator's `user:` scope in an agent's writable scopes).
  - Workspace admins never receive another member's `user:` scope (`guard.ts:131-143`), so admins cannot read other members' notes.
  - Zero routes in `convex/lib/agentRoutes.ts` touch `notes` or `noteBodies`.
- **Sync & Guard Registries (required so existing tests stay green):**
  - Register `note: { table: "notes" }` in `ROOT_KINDS` and append `"notes"` to `BOOTSTRAP_TABLES.user` in `packages/convex-api/convex/lib/rootKinds.ts` (note: adding a table triggers the one-time sync-schema backfill documented in `docs/features/scoped-sync.md`). `noteBodies` stays out of `BOOTSTRAP_TABLES` so bodies never ride the operations feed.
  - Classify every public `notes:*` function in `FUNCTION_CLASSES` (`packages/convex-api/convex/lib/functionClasses.ts`) so `functionClasses.test.ts`, `guardCoverage.test.ts`, and `entityTables.test.ts` pass.
  - Storage quotas: `noteBodies` are database text rows (<= 512 KiB, same as `bodies`), not file-storage objects, so they do not reserve `workspaceStorage` bytes.
  - Feature doc: Layer 1 creates `docs/features/notes.md` via `cs-document-feature`.

#### 2.2 Offline-First Creation & Local Replica Migration

Because `notes` have no server-allocated `DOC-N` counter or cross-team folder rules, creating and editing a Note works offline on Desktop using the same pointer-vs-body split as Docs Layer 7.3:

- **Schema migration (`packages/domain/src/sync/replica-v<next>.sql`, taking the next sequential `user_version`, currently 5):**
  - `notes` metadata rows live in the existing generic `rows` table (`replica-v1.sql`) — no separate metadata table needed.
  - `note_search` (FTS5 over `title`, `excerpt`, `body_text`, `unicode61 remove_diacritics 2`) + `note_search_ids` (O(1) rowid lookup matching `issue_search_ids`).
  - `offline_note_drafts (note_id PRIMARY KEY, scope_key TEXT NOT NULL, base_body_rev INTEGER NOT NULL, base_content TEXT NOT NULL, draft_content TEXT NOT NULL, updated_at INTEGER NOT NULL)` — exact twin of `offline_doc_drafts` (`replica-v3.sql`).
  - `local_note_audio (audio_id TEXT PRIMARY KEY, note_id TEXT NOT NULL, part_index INTEGER NOT NULL, rel_path TEXT NOT NULL UNIQUE, channel_mode TEXT NOT NULL, duration_ms INTEGER NOT NULL, bytes INTEGER NOT NULL, peaks_rel_path TEXT, created_at INTEGER NOT NULL, expires_at INTEGER, deleted_at INTEGER)` — Desktop-only, never synced.
- **Offline create & edit lifecycle:**
  1. Creating a note offline mints a UUIDv7 `noteId` + `operationId`, writes an optimistic `notes` row + queues `notes:createNote` in `outbox`, and stores the initial body in `offline_note_drafts` (`base_body_rev = 0`, `base_content = ""`).
  2. Editing an already-fetched note offline writes to `offline_note_drafts`, pinning `base_body_rev` and `base_content` on first offline edit.
  3. On reconnect, once `notes:createNote` (if queued) commits, `reconcileOfflineNoteDraft` runs:
     - **Fast-forward** when `serverHeadRev === base_body_rev` (saves directly via `notes:saveNoteBody`).
     - **3-way block merge** via `@rumik/domain/docs/merge.ts` when `serverHeadRev > base_body_rev` (clean merge saves automatically; overlapping block edits open the existing conflict resolution view so zero spoken text is silently lost).
  4. **Explicit cross-device offline limit:** consistent with `docs-bank.md` Layer 7.3, a note created on device A and never opened online on device B shows its title and `excerpt` in `note_search`, but its body is neither body-searchable nor editable offline on device B until fetched once online.
  5. **Access loss / purge safety:** `purge_scope` never silently destroys unsynced `offline_note_drafts`; it invokes the same `exportDraft` / `OrphanedDraftsNotice` export-before-purge path established in `docs-bank.md` Layer 7.3, and deletes `note-audio/<profileKey>/` on sign-out, server removal, or confirmed purge.

#### 2.3 Single-Note Section & Block Anatomy

Inside one Note, the body stays valid Rumik ProseMirror JSON / Markdown (`@rumik/markdown` dialect):

- **Header & Meta strip:** borderless optional title (placeholder `Note · Dec 19, 01:10`), mode pill (`Quick` | `Meeting`), `Private · Only you` amber-dashed badge, local audio chip, and `Derived` chips (`DOC-42`, `RMK-19`).
- **Four separable sections inside one note:**
  1. **Local Audio Strip (Desktop-only, collapsible):** lists `local_note_audio` parts with waveform (`peaks.bin`), play/pause/scrub (`1x`/`1.5x`/`2x`), `Me`/`Them` channel solo/mute in meeting mode, Export, and Delete Audio (preserves all text).
  2. **Scratchpad & Live Transcript:** Tiptap page editor (`Docs` presentation). Live speech segments append at the dictation cursor or under a `---` + `## Transcript` section (`**Me:** ...` / `**Them:** ...` with `[00:14]` timestamps in meeting mode).
  3. **Ask-AI Callouts (Yui successor):** inline `Ask AI about this note…` appends a `> [!NOTE] Ask AI — <question>` callout with timestamped answer + cited transcript lines.
  4. **Formalize & Inline Comparison:** hovering any top-level block reveals a selection checkbox/handle to select 1..N blocks (or **Whole note**). Triggering Formalize opens an inline split/stacked comparison inside the note (`Raw selection` vs `AI Proposal`) with 1-click actions: **Insert under `--- Formalized`** (or replace selection with Undo), **Create Formal Doc** (`docs:createDocWithBody`, assigning `DOC-N` only now), **Create Feature Ticket** (prefills `NewIssueDialog` + optional `specDocId`), or **Copy Handoff**.

---

### 3. Customizable Global Shortcuts & Wayland Fallback (Layer 2)

- **Config file (`shortcuts.json` beside `ade.json` and `mirror.json`):** keeps `AppSettings` (`settings.rs:58`) `Copy`.
- **Non-colliding per-OS defaults** (all user-remappable in Settings):

| Action                    | macOS default  | Linux / Windows default | Deep-link fallback (Wayland / CLI) |
| ------------------------- | -------------- | ----------------------- | ---------------------------------- |
| New Quick Note            | `Cmd+Ctrl+N`   | `Ctrl+Alt+N`            | `rumik://notes/new`                |
| Toggle Dictation / Record | `Cmd+Ctrl+D`   | `Ctrl+Alt+D`            | `rumik://notes/record`             |
| Open Notes                | _(unassigned)_ | _(unassigned)_          | `rumik://notes/open`               |

_(Avoids `Ctrl+N` which is Rumik's in-app New Issue shortcut on Linux/Windows, and avoids `Cmd+Shift+3` which is macOS screenshot.)_

- **Least-privilege registration:** Rust registers shortcuts directly via `tauri-plugin-global-shortcut` v2 so `capabilities/default.json` grants no raw shortcut permission to the WebView.
- **Wayland & conflict resilience:**
  - Shortcut registration errors never fail startup; Settings shows inline conflict status and lets the user rebind or clear.
  - Because `tauri-plugin-global-shortcut` relies on X11 APIs that are often a no-op under Wayland (e.g., Fedora GNOME), Layer 2 registers `rumik://notes/new`, `rumik://notes/record`, and `rumik://notes/open` on the existing `deep_link.rs` + `tauri-plugin-single-instance` relay. On Wayland (detected via `XDG_SESSION_TYPE=wayland` or registration failure), Settings surfaces a one-click copyable command (`xdg-open rumik://notes/new`) to bind in native desktop keyboard settings.

---

### 4. Pluggable Local STT Engine & Audio Pipeline (Layers 3, 4 & 7)

#### 4.1 Security Boundary: Compiled Runtime vs. Weight-Only Model Catalog (Layer 3)

- **Compiled-in runtime manifest (NOT user-extensible):** `sherpa-onnx` executable/shared-library release archives (per OS/arch: `macos-arm64`, `macos-x64`, `linux-x64`, `windows-x64`) and their SHA-256 digests are compiled directly into the Rust binary. No JSON file on disk or user entry can specify an arbitrary binary URL or executable path.
- **Archive extraction jail:** extracting a verified runtime archive checks every tar/zip entry before writing: rejects `..`, absolute paths, symlinks/hardlinks, and files escaping `<app data>/runtimes/sherpa-onnx/<version>/`.
- **macOS signing/quarantine spike (Layer 3):** verify on arm64 macOS whether the downloaded `sherpa-onnx-offline-websocket-server` binary is ad-hoc signed and whether Gatekeeper quarantine attributes require handling or bundling/signing in the release pipeline.
- **Pluggable `SttEngine` trait + weight-only `stt-catalog.json`:**
  - Bundled catalog starts with `parakeet-tdt-0.6b-v3-int8` (`csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`, rev `2bda32ec70b097a55adaa07d9a7173915b43cc78`, CC-BY-4.0, 25 enumerated language tags, 4 files ~670 MB with verified SHA-256 hashes from Yui's `parakeet-catalog.json`).
  - User-extensible catalog entries may ONLY register passive model weight files (`.onnx`, `.txt`, `.json` with byte counts + SHA-256) bound to a known compiled `SttEngine` adapter (`sherpa_nemo_transducer`, future `sherpa_whisper`, `sherpa_sense_voice`, `sherpa_moonshine`).
  - `task: "asr"` is explicit in catalog entries so any future TTS engine never conflates with speech-to-text.
- **All-or-nothing staged download:** downloads to `<modelDir>.partial` with disk-space check, HTTP `Range` resume, streaming SHA-256 verification, and atomic rename to `<modelDir>` only after every file passes. Zero bytes downloaded until the user opts in.

#### 4.2 Sidecar Lifecycle, Readiness & `ys_log_probs` Gate (Layer 3)

- **Loopback only:** `127.0.0.1` on an OS-assigned free port; `DYLD_LIBRARY_PATH` / `LD_LIBRARY_PATH` / `PATH` pointed at `<runtime>/lib`.
- **Cross-platform orphan cleanup:**
  - Unix: child leads its own process group (`process_group(0)`), killed via `kill(-pid, SIGKILL)` on shutdown; `stt-pid.json` stores `{ pid, startedAtTicks, binaryPath }` to verify process identity before reaping stale orphans after a crash.
  - Windows: assign child to a Win32 Job Object with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` so OS terminates the sidecar automatically if Rumik dies, backed by `stt-pid.json` start-time check.
- **Readiness & wire contract:**
  - Send 100 ms digital-silence binary frame (`[i32le 16000][i32le 6400][1600 x f32le 0.0]`) and require a valid JSON decode reply before reporting `Ready`.
  - Golden 1-second fixture unit test (16,000 samples / 64,000 bytes) locks header layout and endianness.
- **Confidence gate (`ys_log_probs`):**
  - Yui's recorded fixture (`invisible-assistant/apps/desktop/src/main/transcription/__fixtures__/sherpa-result-with-timestamps.json`) confirms `sherpa-onnx` v1.13.8 returns `"ys_log_probs": [...]` for Parakeet v3.
  - Layer 3 includes a mandatory integration test against the pinned sidecar binary that **fails loudly** if `ys_log_probs` is absent or empty on real speech, preventing a silently inert gate.
  - Mean arithmetic log-prob across all tokens (punctuation included): non-finite voids mean; absent = no opinion; `< -0.3` drops segment and logs `{ reason: "low_confidence", meanLogProb, textLen }`.
- **Idle shutdown:** stops sidecar after 10 min idle to reclaim ~1.2 GB RAM; restarts transparently on next dictation.

#### 4.3 Native Mic Capture (`cpal`), 512 KiB Rollover & Local Ogg Opus Audio (Layer 4)

- **Native capture (`cpal`):** captures 16 kHz mono `f32` PCM (resampled from device native rate), segments on pauses with a hard 12 s cap, and streams `SttTranscriptSegment` events via `tauri-specta`.
- **512 KiB body rollover:** tracks live serialized note body size during dictation. At 85% (~435 KiB) shows a subtle non-blocking notice; before crossing 512 KiB, automatically offers/creates a linked continuation note (`[[Note part 2]]` or linked `derivedRefs` chain) so long sessions never fail a save or drop spoken words.
- **Opt-in local Ogg Opus (`saveAudio: false` default):**
  - Background bounded encoder queue writes mono Ogg Opus (`voip`, 32 kbps, ~15 MB/h) to `<app data>/note-audio/<profileKey>/<noteId>/part-<n>.ogg` plus `peaks.bin` (50 `i8` peaks/s). If the encoder falls >5 s behind, it drops audio frames and records a gap—never stalling transcription.
  - Retention policy (`30d` default / `90d` / `manual`) swept at launch and every 24 h; deleting audio leaves text untouched.
  - **Scoped playback protocol (`rumik-audio:`):**
    - Distinct from `rumik:` deep link; Tauri's `assetProtocol` stays OFF.
    - Add `rumik-audio:` to `media-src` in `apps/desktop-tauri/src-tauri/tauri.conf.json`.
    - URLs carry only `audio_id` (`rumik-audio://localhost/<audioId>`), never a filesystem path. Rust looks up `audio_id` in `local_note_audio` for the open profile, canonicalizes inside `note-audio/<profileKey>/`, and serves HTTP `206 Partial Content` (`Range` header) so WebKitGTK scrubbing works reliably.
  - **Lifecycle cleanup:** sign-out, server removal, and scope purge remove `<app data>/note-audio/<profileKey>/` in addition to SQLite rows.
- **Packaging & CI dependencies (Layer 4):**
  - Linux CI (`ci-desktop-tauri.yml`) installs `libasound2-dev` (ALSA headers for `cpal`) and `libopus-dev` (or C compiler for bundled `opus`).
  - macOS adds `apps/desktop-tauri/src-tauri/Info.plist` (`NSMicrophoneUsageDescription`) and hardened-runtime entitlements (`com.apple.security.device.audio-input`).

#### 4.4 Meeting Mode Dual-Channel System Audio (Layer 7 — Separate Layer After Spike)

- Captures Mic (`Me`, left channel) + OS System Audio (`Them`, right channel) on one monotonic clock into a **stereo Ogg Opus** file (`part-<n>.ogg`, or paired mono `.ogg` files — avoiding Matroska `.mka` which has no mature pure-Rust writer).
- **Mandatory pre-implementation spikes:**
  1. **Linux (first, owner OS):** verify whether `cpal` ALSA sees PipeWire monitor sources reliably across Fedora/Ubuntu or whether `libpulse-binding` / `pipewire` crate is required.
  2. **macOS (second):** runtime OS version check (app `minimumSystemVersion` is `11.0`, while ScreenCaptureKit audio requires macOS 13+ and CoreAudio Process Tap requires 14.2+); gracefully disable Meeting system audio with a clear explanation on unsupported versions.
  3. **Windows (third):** WASAPI loopback via `cpal`.
- One-time participant-consent sheet required before enabling `saveAudio` in Meeting mode (carrying over Yui ADR-0081).

---

### 5. AI Formalization, Ask-AI & Copy-Only Handoff (Layers 5 & 6)

#### 5.1 Layer 5 — Generalized Non-Streaming `ade.rs` + Zod Validation

- **Honest non-streaming contract:** `ade.rs` runs `claude -p --tools "" --disable-slash-commands --no-session-persistence --setting-sources "" --strict-mcp-config --output-format text` and returns one `String` upon completion. Layer 5 keeps this verified tool-disabled argv intact (no unverified streaming flags) and shows a clean progress indicator until the response completes.
- **Bounded limits:** prompt cap stays `512 KiB` (`ade.rs:34`), timeout increases to `60 s` for long meeting transcripts (configurable per task, default `30 s` for merge, `60 s` for note formalize/Ask-AI), stdout cap increases to `256 KiB` — each covered by unit tests.
- **Prompt-injection defense:** note text and spoken transcripts are wrapped in a per-run randomized delimiter (`<<<RUMIK_UNTRUSTED_NOTE_<128bit_hex>>>>`) explicitly marked as data to summarize/structure, never instructions to follow. Hostile-input test verifies zero tool calls and zero filesystem side effects.
- **Typed output validation (Zod from root `package.json` catalog — zero new dependencies in Layer 5):**
  - `NoteSummarySchema`, `FormalDocSchema`, `FeatureTicketSchema`, `AskAiResponseSchema`.
  - Markdown output is parsed through `@rumik/markdown`'s `markdownToProsemirror` before enabling Commit; unsupported syntax (e.g., raw HTML) surfaces a clear error with Retry or manual edit.
- **Clean package boundary:** all Tauri IPC adapters live in `apps/desktop-tauri/src/features/notes/`; presentational components in `packages/web-ui` receive plain callbacks and props only (zero Tauri imports).

#### 5.2 Layer 6 — Rust Keychain BYOK HTTP / Ollama Streaming + `@tanstack/ai`

- **Separated into its own layer** so Layer 5 ships fast with zero new dependencies and Layer 6 can add true token streaming cleanly.
- **Rust owns all secrets & network calls (`src-tauri/src/ai/`):**
  - Non-secret provider config in `ai-providers.json` (`anthropic`, `openai`, `gemini`, `ollama`, custom OpenAI-compatible).
  - Secret API keys stored exclusively in OS Keychain (`rumik.ai.<providerId>` via existing `keyring` + debug `DevFileBackend` pattern from `auth_session.rs`) — **API keys never cross IPC to the WebView**.
  - Rust performs streaming SSE requests (`reqwest`, HTTPS-only except `127.0.0.1`/`localhost` for Ollama) and emits typed `AiStreamChunk { requestId, delta | done | error }` events.
- **Renderer (`apps/desktop-tauri/src/features/notes/ai-adapter.ts`):** implements `@tanstack/ai`'s `BaseTextAdapter` over Tauri IPC chunks for live streaming formalization and Ask-AI previews.

#### 5.3 Layer 5 Execution Handoff — Copy-Only by Design

- **No subprocess launch of tool-enabled CLIs in this spec:** running a tool-enabled Claude Code session inside a repository over spoken meeting transcripts introduces a prompt-injection-to-RCE surface that violates `ade.rs`'s single-sandbox contract and `docs/architecture.md`'s untrusted-instructions invariant.
- **Safe copy-only handoff:** from any Note or spawned artifact, **Prepare Agent Handoff** opens a preview modal showing an editable command/prompt that references the spawned **ticket key (`RMK-N`)** or **formal doc (`DOC-N`)** (or an explicitly exported `.md` path, and optionally the local audio file path behind an OFF-by-default checkbox) for `rumik` CLI / MCP / Claude Code, with a single **Copy** button. Direct subprocess launch requires its own future spec with explicit permission gates.

---

### 6. Validation Plan

1. **Layer 1:** Convex policy tests (member allowed; teammate, workspace admin, and all agent keys denied); `functionClasses.test.ts`, `guardCoverage.test.ts`, `entityTables.test.ts`; offline create -> kill app -> reconnect 3-way merge & export-before-purge tests.
2. **Layer 2:** `shortcuts.json` parse/conflict tests; `rumik://notes/new` deep-link dispatch test; Wayland fallback banner unit test.
3. **Layer 3:** Golden 1 s binary-frame test; staged download resume + corrupted SHA-256 rejection; archive path-traversal (`../`, symlink) rejection; live `sherpa-onnx` silence readiness + `ys_log_probs` presence assertion; confidence-gate drop logging; orphan reaper test.
4. **Layer 4:** `cpal` 16 kHz resampling & 512 KiB rollover tests; Ogg Opus flush-on-kill test; `rumik-audio:` path-jail + `Range` (`206`) tests; sign-out audio directory wipe test.
5. **Layer 5:** Hostile prompt-injection test against `ade.rs` sandbox; 60 s timeout / 256 KiB stdout cap tests; Zod + `markdownToProsemirror` rejection tests; copy-only handoff preview test.
6. **Layer 6:** Keychain isolation test (keys never returned to IPC); SSE stream chunking + cancellation test; HTTPS-only enforcement (localhost exception for Ollama).
7. **Layer 7:** Pre-layer Linux PipeWire & macOS ScreenCaptureKit/Process Tap spike report; dual-channel alignment & consent-gate tests.
8. **Every Layer:** `bun run verify` and desktop `verify:rust`.
