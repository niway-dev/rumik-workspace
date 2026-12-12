- **Status:** approved by the owner in chat (2026-12-11), built as GSD, one PR per layer in one
  `gh stack`. Tracker: [NIW2-958](https://linear.app/niway/issue/NIW2-958/rumik-close-the-parity-gaps-between-the-web-app-and-the-desktop-app).
- **Records:** this spec is temporary. Each layer writes the feature doc it changes; the last layer
  moves the surviving decisions into `docs/features/desktop-tauri.md`, `issues.md` and
  `scoped-sync.md`, and deletes this file.

## Summary (one minute)

The desktop app shows a team's issues from its local replica but cannot create an issue, edit a
description or keep private drafts, and it still ships the template's Todo tabs. The web app can do
all three, but its replica lives in memory, so a reload loses edits that were never sent. This work
closes those gaps in five PRs: remove the Todo starter, then give the desktop a new-issue dialog
with a rejected-changes drawer, description editing and private drafts, reusing the web screens
lifted into `@rumik/web-ui`, and finally persist the web outbox in IndexedDB so a reload keeps
queued edits.

```mermaid
---
title: In what order do the five PRs land? (one gh stack)
---
flowchart LR
  L1["1 remove the Todo starter"] --> L2["2 desktop new issue + rejected drawer"]
  L2 --> L3["3 desktop description editing"]
  L3 --> L4["4 desktop private drafts"]
  L4 --> L5["5 persistent web outbox"]
```

## What changes

| Thing                        | Today                                     | After                                                                          |
| ---------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------ |
| Desktop tabs                 | Issues, Todos, Settings                   | Issues, Settings; no todo code anywhere                                        |
| Desktop create               | none                                      | `C` or **New issue** opens the shared dialog; works offline as `DRAFT`         |
| Rejected writes on desktop   | counted in the footer, no way to see them | the shared rejected drawer (typed text, reason, Copy, Dismiss)                 |
| Desktop description          | read-only Tiptap                          | editable online, saved with `bodies:saveBody`; read-only with a notice offline |
| Desktop drafts               | none                                      | read from the replica, drafted offline through the outbox, published online    |
| Web reload with queued edits | edits lost                                | outbox, rejected list and optimistic rows restored from IndexedDB              |

## Decisions

| #   | Decision                                                                                                                                                                                   | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                      | Reopen when                                                   | Lands in                         |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- | -------------------------------- |
| 1   | Lift the presentational parts (new-issue dialog, rejected drawer, footer mapping, description editor view, draft bar) into `@rumik/web-ui`, with callbacks; each app keeps its data wiring | Source: owner (2026-12-11), "por eso use StyleX, para usar los componentes desde la misma librería UI". Rejected: copying into the desktop (about 600 lines that diverge on the conflict and rejection cases)                                                                                                                                                                                                                                            | A component needs app-only data that a callback cannot carry  | `docs/features/desktop-tauri.md` |
| 2   | Desktop drafts read the replica; `createChangeset` and `appendChangesetOp` go through the outbox; Publish and Discard are online only                                                      | Source: owner accepted the default. Changesets already ride the `user:<memberId>` scope (`BOOTSTRAP_TABLES.user`), so drafts are on disk; publish needs the server's re-check. Rejected: live queries as on the web (no drafts offline)                                                                                                                                                                                                                  | Members need to publish offline                               | `docs/features/issues.md`        |
| 3   | Persist only the web outbox, the rejected list and the optimistic rows of queued writes in IndexedDB; rows bootstrap again on reload                                                       | Source: owner accepted the recommendation. Meets "a reload keeps queued edits" while the web stays online-first. Rewrites in place the `scoped-sync.md` decision "The web replica is in memory", whose signal (members losing edits on reload) was not met: the reason is parity, the owner's call. Rejected: a full IndexedDB replica (migrations, multi-tab reads, a JS search index); wa-sqlite on OPFS (WASM download, multi-tab deadlocks reported) | A member needs to read the web replica offline after a reload | `docs/features/scoped-sync.md`   |
| 4   | Each tab owns its outbox under a tab id and holds a Web Lock named after it for its lifetime; a new tab adopts the outbox of every tab id whose lock is free                               | Two tabs never push the same queue, and a closed or reloaded tab's items are picked up. The server's `operationId` replay covers the adoption race. Rejected: one shared outbox (both tabs would push it); a leader tab running the only engine (followers would need a message channel for every read)                                                                                                                                                  | A browser without Web Locks must be supported                 | `docs/features/scoped-sync.md`   |
| 5   | Desktop description editing saves live (`bodies:saveBody` with the loaded `rev`), not through the outbox; offline the editor is read-only with a notice                                    | Your call. Same contract as the web; an offline body save needs a `CONFLICT` path through the drawer. Rejected: queuing body saves now                                                                                                                                                                                                                                                                                                                   | Members ask to write descriptions offline                     | `docs/features/desktop-tauri.md` |
| 6   | Removing the Todo starter deletes the todo code in `domain`, `application`, the desktop and Rust, stops opening `app.db` and leaves the file on disk                                       | Your call. Only the desktop used it. Deleting a user's file is not ours to do silently. Rejected: deleting `app.db` on launch                                                                                                                                                                                                                                                                                                                            | A later migration needs the space or the name                 | `docs/features/desktop-tauri.md` |
| 7   | Comments on the desktop and moving web drafts onto the replica are follow-up issues, not this stack                                                                                        | Your call. Neither is in the acceptance criteria                                                                                                                                                                                                                                                                                                                                                                                                         | The follow-up issues are picked up                            | tracker                          |

## Layers

| #   | Goal                                  | Criteria  | Risk      | Depends on           |
| --- | ------------------------------------- | --------- | --------- | -------------------- |
| 1   | Remove the Todo starter               | AC1–AC4   | 🟢 Low    | —                    |
| 2   | Desktop new issue and rejected drawer | AC5–AC10  | 🟡 Medium | 1                    |
| 3   | Desktop description editing           | AC11–AC14 | 🟡 Medium | 2                    |
| 4   | Desktop private drafts                | AC15–AC20 | 🔴 High   | 3                    |
| 5   | Persistent web outbox                 | AC21–AC27 | 🔴 High   | 4 (stack order only) |

Layer 1 carries this spec as its first commit. Layer 5 moves the decisions into the feature docs and
deletes this spec.

## Out of scope

- Comments on the desktop; web drafts read from the replica (decision 7, follow-up issues).
- A full persistent web replica, offline reads after a reload, search in IndexedDB (decision 3).
- Offline description saves on either app (decision 5).
- Deleting the legacy `app.db` file.

## Failures this must protect against

- **A rejected offline create on the desktop hides the typed title.** The drawer must show the text
  from the rejected item's args, as the web does.
- **A double submit creates two issues.** Ids come from `newLogicalId()` once per dialog open, as on
  the web.
- **A draft's first op is queued before its changeset exists.** `createChangeset` and the first
  `appendChangesetOp` are two outbox items in order; the outbox pushes in order, and a rejected
  create must not leave the append retrying forever (it is rejected too, with its text).
- **Publish pressed offline.** The button is disabled offline, with the reason in its tooltip.
- **A description saved over a newer one.** `saveBody` sends the loaded `rev`; `CONFLICT` keeps the
  typed text and offers Reload, as on the web.
- **Two web tabs push the same queued write.** Each tab pushes only its own outbox (decision 4).
- **Another user, or another workspace, adopts a stored outbox.** The IndexedDB key holds the
  deployment URL, user id and workspace id, like the desktop profile key; sign-out deletes it.
- **A restored optimistic row outlives its item.** When an item leaves the outbox (pushed or
  rejected) its stored optimistic row goes with it.
- **A web reload while offline.** The restored items stay queued and the footer counts them; they
  push when the connection returns.
- **The lifted components render unstyled on the desktop.** The desktop's PostCSS `include` must
  cover the web-ui globs (`CLAUDE.md`, StyleX gotcha).

## Acceptance criteria

### Layer 1 — remove the Todo starter

- **AC1** The desktop shows two tabs, Issues and Settings; `features/todos`,
  `tauri-todo.repository.ts`, `todos.rs` and their commands and tests are gone, and
  `bun run bindings` output is committed.
- **AC2** `packages/domain` and `packages/application` hold no todo schema, repository or use case,
  and `rg -i todo` over `apps/ packages/` (excluding `_generated`, changelog content and the default
  status named "Todo") finds no starter code. The web landing's "Todo CRUD Example" card is gone.
- **AC3** The Rust core no longer opens `app.db`; an existing `app.db` is left untouched.
- **AC4** `CLAUDE.md`, `AGENTS.md`, `docs/architecture.md` and `docs/features/desktop-tauri.md` no
  longer say the code is the Todo starter or that the desktop adapts `ITodoRepository`;
  `bun run verify` and `bun run verify:rust` pass.

### Layer 2 — desktop new issue and rejected drawer

- **AC5** `NewIssueDialog`, `RejectedDrawer` and the footer mapping (`footerStateOf`) live in
  `@rumik/web-ui` and the web app uses them from there with no visible change.
- **AC6** On the desktop, `C` (ignored while focus is in a field) or **New issue** opens the dialog;
  submitting calls `engine.write` with `issues:createIssue` and an optimistic row from
  `buildCreateIssueRow`.
- **AC7** Created offline, the card shows `DRAFT` and opens by its id; when the server row arrives
  it shows its key.
- **AC8** A double submit creates one issue.
- **AC9** The desktop footer shows "N changes need attention" when the rejected list is not empty
  and opens the drawer: typed text, server reason, Copy, Dismiss.
- **AC10** Component tests cover AC6–AC9 on the desktop; captures of the dialog and the drawer are
  attached to the PR.

### Layer 3 — desktop description editing

- **AC11** The editor view (Tiptap with `@rumik/markdown` extensions) lives in `@rumik/web-ui`,
  taking the content, the `rev` and an `onSave` callback; the web's `DescriptionEditor` uses it with
  no visible change.
- **AC12** In the desktop peek, online, the description is editable and saved on blur with
  `bodies:saveBody` and the loaded `rev`; the web shows the saved text.
- **AC13** A `CONFLICT` keeps the typed text and offers Reload.
- **AC14** Offline, the description is read-only with a notice; tests cover AC12–AC14.

### Layer 4 — desktop private drafts

- **AC15** The draft overlay (`buildBoard`'s merge of draft ops over live rows, `mergeOps`,
  `draftSummary`) is shared by both apps from one package that respects the dependency rule; the web
  keeps its behaviour.
- **AC16** The desktop reads the member's open changeset and its ops from the replica
  (`user:<memberId>` scope).
- **AC17** With **Draft mode** on, the new-issue dialog and the peek's edits append ops through the
  outbox (`changesets:createChangeset` on the first op, then `changesets:appendChangesetOp`), with
  optimistic changeset and op rows, online or offline.
- **AC18** Draft creates show as `DRAFT` cards above the live ones and edited issues carry `Edited`,
  visible only to the author.
- **AC19** **Publish** and **Discard** call their mutations live; offline they are disabled with the
  reason; a `CONFLICT` or `ACCESS_LOST` shows its message and the failing op number.
- **AC20** Tests cover AC16–AC19, including a rejected `createChangeset` followed by its append;
  captures attached.

### Layer 5 — persistent web outbox

- **AC21** A store adapter in `@rumik/infra-sync` keeps rows in memory and writes the outbox, the
  rejected list and the optimistic rows of queued writes through to IndexedDB; it passes
  `runLocalStoreContract`.
- **AC22** After a reload, online or offline, queued edits are restored, counted by the footer, and
  pushed when the engine runs.
- **AC23** Each tab owns its outbox under a tab id held by a Web Lock; a new tab adopts the outbox of
  tab ids whose lock is free; two open tabs never push the same item (test with two stores over
  one fake IndexedDB).
- **AC24** The IndexedDB key holds deployment URL, user id and workspace id; another user or
  workspace never reads it; sign-out deletes it, after the existing warning when items are pending.
- **AC25** An item leaving the outbox removes its stored optimistic row.
- **AC26** The `scoped-sync.md` decision "The web replica is in memory" is rewritten in place to
  decisions 3 and 4, and the Sign-out bullet no longer says a reload loses edits.
- **AC27** The surviving decisions of this spec are in the feature docs and this spec is deleted.
