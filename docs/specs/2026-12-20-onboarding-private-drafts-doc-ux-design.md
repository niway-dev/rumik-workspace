# Onboarding Step 6 clarity and doc draft/offline review UX

- **Status:** GSD, one PR (2026-12-20). Tracker: [#255](https://github.com/niway-dev/rumik-workspace/issues/255).
- **Release strategy:** `safe` — copy, preview and header/note UI only; no schema, server, permission or replica change. Rollback is reverting the PR.

## Summary (one minute)

Step 6 of the first-run flow currently claims that every edit a person makes, and every agent
change, starts as a private draft. That is false for normal issue edits, which save live
immediately. Rewrite the step to say what the product really does: issue edits are live by default;
private drafts are opt-in with the **My drafts** toggle, automatic for agents whose key lacks
`publish`, and the starting state for private docs or offline doc edits merged on reconnect. The
interactive preview shows the **My drafts** switch off on a live board, then on with the amber draft
card, the diff review and the published result. For Docs, the audit confirms the private-draft
Scope chip publish path, the offline-conflict banner/tab and the agent proposal review flow; it
adds a visible **Private draft** header pill and note pointing to the Scope menu, surfaces a failed
proposal open with **Try again**, and adds screen-level regression tests for each flow.

## Decisions

| #   | Decision                                                                                                                                                                                                                                                   | Why                                                                                                                                                                                                                                  | Reopen when                                                                                | Lands in                                                                                     |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| 1   | Step 6 copy states issue edits are live immediately; private drafts are opt-in via **My drafts**, automatic for agents without `publish`, and apply to private/offline docs.                                                                               | Source: AC1 and repo behavior in `team-issues.tsx` (`draftMode` defaults off), agent `drafts:write` writes and `docs-bank` private/offline drafts. Rejected: keeping the blanket "every edit starts as a private draft" claim.       | Issue edits stop being live by default, or agents gain auto-publish.                       | [workspace-and-teams](../features/workspace-and-teams.md)                                    |
| 2   | `Your call.` Keep the four preview stages (`live` → `draft` → `review` → `published`) and render the real `DraftsToggle` in the preview, off while live and on from `draft` through `review`; the form button and the toggle both advance the try-it card. | Source: AC2. The four stages already model live, staged, diff and published, and reusing the real switch makes the opt-in behavior literal. Rejected: a separate static "My drafts on" illustration with no interaction.             | The preview needs to demonstrate an agent proposal as its own branch.                      | [workspace-and-teams](../features/workspace-and-teams.md)                                    |
| 3   | `Your call.` Add a passive amber **Private draft** pill in `DocsHeaderBar` and a one-line note in the editor pointing to the Scope menu for publishing, instead of wiring a second header Publish button.                                                  | Source: Part B audit; the existing [docs-bank decision](../features/docs-bank.md) keeps one publish control on the Scope chip. The pill makes the private state visible and the note names the path without duplicating the control. | The header gains a real unpublished-edit count or a dedicated publish destination control. | [docs-bank](../features/docs-bank.md), [web-ui-and-tokens](../features/web-ui-and-tokens.md) |
| 4   | A failed agent proposal open or discard shows its error with **Try again** (opening reopens the proposal, a failed discard retries the changeset discard) instead of staying silent; the publish error remains visible after the review closes.            | Source: Part B audit; `proposalError` only fed a branch rendered when `hasDraft && online`, so a failed `openProposal` left no indicator and no trigger. Rejected: silent wait for an online toggle.                                 | Proposals get their own review screen or polling loop.                                     | [docs-bank](../features/docs-bank.md)                                                        |

## Acceptance criteria

- **AC1:** Step 6 copy no longer claims every human edit starts as a private draft; it states issue edits are live by default, while private drafts apply when **My drafts** is toggled on, when agents propose without `publish`, and for private/offline docs; tests assert the copy.
- **AC2:** The Step 6 preview visibly shows **My drafts** off on the live board, on with the dashed amber draft card, then the diff review, then the published result teammates see; onboarding tests drive the switch/button through all stages.
- **AC3:** Docs private-draft status has a visible header pill and editor note naming the Scope publish path; offline draft conflict banner/tab and agent proposal review are covered by screen-level regression tests on web (desktop shares the components and call wiring); a failed proposal open or discard shows an error and **Try again** recovers it.
- **AC4:** `bun run verify` passes and `docs/features/workspace-and-teams.md`, `docs/features/docs-bank.md` and `docs/features/web-ui-and-tokens.md` reflect the shipped behavior.

## Audit findings (Part B)

- **Private draft docs:** `DocPropertiesStrip` renders the Scope chip (`Private` with lock) whose menu publishes through `publishDoc` after confirmation; `docsScreen.test.tsx` covered the publish call but the header showed no draft status. Gap fixed by the header pill and editor note.
- **Offline doc draft:** `useOfflineDocMerge` reconciles when online; a clean merge publishes with a status note, a conflict sets `reviewing` so `DocsHeaderBar` shows `Offline conflict (N)` and the editor shows its `Review conflicts` banner, and `OfflineConflictView` publishes the resolved merge. Previously only hook-level tests covered this; screen-level tests now verify the banner, tab, resolve and publish path, plus the offline note.
- **Agent doc proposal:** `useDocProposals` + `useOfflineDocMerge` open a `targetKind: "doc"` update op from a `cli`/`mcp` changeset, the header tab reads `Agent proposal`, the banner opens the merge view, publishing saves the body and discards the changeset, and rejecting discards it without touching a member's draft. The `discardChangeset` call uses the guarded mutation's required `workspaceId`; screen-level tests now verify the tab, banner, publish and reject calls. A failed `openProposal` was silent and is fixed with the retry note.
- **Deliberate limit:** the header `editCount`/`Publish` props stay unused by the apps, per the docs-bank decision that publishing lives on the Scope chip.

## Out of scope

- A separate agent-proposal review screen, property-edit review in the merge view, or conflict-proposal polling.
- Rewriting the Step 6 preview into a full issue-board mock with drag/drop or persisting a real draft.
- Desktop-specific layout changes beyond passing the shared header pill/note; no new desktop onboarding route.

## Validation plan

1. Onboarding tests: Step 6 copy assertions and interactive preview stages (toggle off/on, draft card, diff, publish, teammate row), `bun test`/vitest in the web app.
2. `web-ui` tests: `DocsHeaderBar` private-draft pill and existing tab/count behavior.
3. Web docs screen regression tests: private draft pill/note + publish; offline draft conflict banner/tab/resolve/publish; agent proposal tab/banner/publish/discard args; failed proposal open error + retry. Desktop compiles and shares the components; its wrapper call is updated alongside.
4. Full `bun run verify`.
