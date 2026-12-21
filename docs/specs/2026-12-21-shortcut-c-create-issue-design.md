# C shortcut directly creates an issue; the New menu keeps its own key

- **Status:** proposed (2026-12-21). Tracker: [#257](https://github.com/niway-dev/rumik-workspace/issues/257). Implementation branch: `t3/create-issue-shortcut`.
- **Release strategy:** `direct` — a shortcut and copy change with no schema, data or migration impact. Rollback is the previous app build.
- **Risk:** low — shortcut registry and UI key handlers; no auth, data or server contract changes.

## Summary (one minute)

Pressing bare `C` outside inputs, editors and overlays directly opens the New issue composer on web and desktop instead of opening the Rail New menu. The Rail `+` button and its New menu remain available: desktop keeps `Cmd/Ctrl+N`, and web moves the New menu to bare `N`. `G C` still goes to Calendar and never triggers `C`. Onboarding Step 10, Getting Started, the board CoachMark and the Home empty-state hints say `C` creates an issue.

## Decisions

| #   | Decision                                                                                                                                                                                                                                                      | Why                                                                                                                                                                                                                                                                | Reopen when                                                                            | Lands in                                                                                                |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1   | `Your call.` Registry shortcut `create-issue` is bare `C` on both web and desktop, label `Create issue`, lesson `Create a new issue`. `new-menu` stays `Cmd/Ctrl+N` on desktop and becomes bare `N` on web.                                                   | Direct one-key issue capture matches Linear muscle memory and the owner's request. Bare `N` is free, non-browser-hijacked and passes `assertNoConflicts`; `Shift+C` cannot distinguish from `C` in the current bare-key model, and `Alt+N` is a dead key on macOS. | A browser or OS takes bare `N`, or the registry grows an exact shifted-letter binding. | `docs/features/web-ui-and-tokens.md`, `docs/features/issues.md`                                         |
| 2   | `Your call.` `C` resolves its team with `resolveNewIssueTarget` (team on screen, else only team, else choose, else none). A `choose` or `none` result opens the Rail New menu (its team sub-menu or disabled Issue entry) instead of guessing the first team. | Never creates an issue in a team the member did not mean; reuses the existing team picker and no-team message.                                                                                                                                                     | The command menu gains a direct team picker.                                           | `docs/features/issues.md`                                                                               |
| 3   | Both apps handle `C` through the shared registry matcher/guard and stand down in fields, editors, menus, dialogs, shortcut capture, dirty-editor bars and key repeats.                                                                                        | Matches the registry's existing guard and keeps `G C` first: the web capture-phase area matcher claims `G C`, and the desktop matcher resolves the pending `G` chord before a bare `C`.                                                                            | A screen needs a contextual `C` action of its own.                                     | `docs/features/web-ui-and-tokens.md`                                                                    |
| 4   | Onboarding keeps its internal lesson id `create` and reads keys/label from registry id `create-issue`; Home copies and hints say `C` creates an issue directly.                                                                                               | The lesson and practice pad identify a key by meaning, while the registry owns keys and wording. The old Home hint told members to open New.                                                                                                                       | The keyboard lesson is reworked.                                                       | `docs/features/web-ui-and-tokens.md`, `docs/features/issues.md`, `docs/features/workspace-and-teams.md` |

## Acceptance criteria

- **AC1:** Pressing `C` outside inputs/editors/overlays directly opens the New Issue flow on web and desktop, not the New menu dropdown; `G C` still navigates to Calendar without triggering `C`.
- **AC2:** The Rail `+` New menu still works by click and has its own non-conflicting shortcut (`Cmd/Ctrl+N` on desktop; bare `N` on web), verified by `assertNoConflicts`.
- **AC3:** Onboarding Step 10 (Learn four keys) and the Getting Started shortcut practice show `C` → `Create a new issue` (never `Open the New menu`).
- **AC4:** Board CoachMark `Tip 1 of 2` says to press `C` directly to create an issue.
- **AC5:** `docs/features/web-ui-and-tokens.md` and `docs/features/issues.md` (and other feature docs that repeat the old `C` claim) are updated in place, and all shortcut/onboarding/desktop tests plus `bun run verify` pass.

## Layers

| PR  | Goal                                                                                   | Acceptance criteria |
| --- | -------------------------------------------------------------------------------------- | ------------------- |
| 1   | Shortcut registry, web/desktop handlers, onboarding and tips copy, feature docs, tests | AC1–AC5             |

## Out of scope

- Changing other shortcuts or adding user-configurable bindings.
- Changing the command menu's "Create new issue" action behavior or the New menu item set.
- Changing how the New issue dialog pre-fills sprint or fields.

## Validation plan

1. Registry unit tests: ids/order, bindings for `create-issue` and `new-menu`, `assertNoConflicts`, menu lists, lesson labels.
2. Web tests: `isCreateIssueKey`/`isNewMenuKey`, shell wiring for C/N resolve target and G C precedence, command menu handler, onboarding/practice labels, Home hint, board tips.
3. Desktop tests: bare `C` opens the composer on a team screen, is plain typing in a field, opens the team picker with multiple teams and no team on screen; `Cmd/Ctrl+N` New menu still opens; `G C` navigates Calendar without opening the composer.
4. `bun run verify` on the final head.
