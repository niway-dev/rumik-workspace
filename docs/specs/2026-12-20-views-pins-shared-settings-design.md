# Views: pins, shared team views and a view settings editor

- **Status:** implemented (2026-12-21); verified on this branch. Tracker: none (this session has no tracker tool).
- **Release strategy:** `safe` — no schema, server, sync-protocol or migration change; the
  existing `views` and `memberPrefs` rows and mutations already carry every field.

## Summary (one minute)

Saved views already hold filters, display settings and a personal or team scope, and
`memberPrefs` already stores pins and per-team default views. This change exposes them in the
team issues screen on web and desktop: a Pin/Unpin toggle and Home's Unpin control, a team
default view that resolves when the URL or desktop tab names no view, shared team views with
visibility choice and permission-aware edit/move actions, and a StyleX/Base UI view settings
popover for grouping, ordering and saving changes back or as a new view. Client writers stay
optimistic through the sync outbox and mirror every server validation rule.

## What changes

| Thing           | Today                                            | After                                                                                                                        |
| --------------- | ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| Pins            | Read-only on Home; no way to pin or unpin        | Toolbar Pin/Unpin on the active view or preset; Unpin on Home's Pins rows on hover/focus                                     |
| Default view    | Stored in `memberPrefs`, never read by the UI    | "Set as default view" / "Clear default view" in the view settings menu; opens after explicit URL/tab view, before All issues |
| Shared views    | Listed read-only; Save always private            | Save as Personal or Shared with team; tabs distinguish private vs shared; creator shares/makes personal                      |
| Team view edits | Disabled in the UI though the server allows them | Creator, team lead or admin with team write access renames, edits and archives                                               |
| View settings   | Grouping/ordering menu; no save-back             | Display popover edits grouping/order live, auto-switches Board to List, and offers Save changes / Save as new view           |
| Sync hooks      | Create/rename/archive private views only         | Create in `user:` or `team:`, update display/filters, move between scopes, write pins and defaults                           |

## Decisions

| #   | Decision                                                                                                                                                                                                                                      | Why                                                                                                                                                                                                 | Reopen when                                             | Lands in                 |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------- | ------------------------ |
| 1   | Toolbar Pin pins the active view or preset (`preset:<id>:<teamId>` for team presets); a separate team-pin button is not added.                                                                                                                | Your call. One unambiguous target matches "pin what I am looking at"; team pins still render and unpin on Home. Rejected: two pin targets in the toolbar.                                           | Members ask to pin a team from its issues screen.       | `docs/features/views.md` |
| 2   | Saving as a new view defaults to Personal; "Shared with team" appears only when the team scope is writable, and a team view always stores `filters.teams = [teamId]`.                                                                         | Your call. Matches the server rule that a team view is filtered to exactly its team, and preserves the private-first habit. Rejected: defaulting to team on a team view (accidental shared writes). | Most views are meant to be shared from the first save.  | `docs/features/views.md` |
| 3   | "Set as default view" / "Clear default view" lives in the view settings (Display) popover and stores the current selection ref for the team.                                                                                                  | Your call. Keeps per-view actions next to display settings without another toolbar button. Rejected: a separate toolbar control.                                                                    | Members cannot find it.                                 | `docs/features/views.md` |
| 4   | Resolution order is explicit URL `?view=` / desktop tab `view`, then `defaultViewsByTeam[teamId]`, then All issues; an unreadable or archived default is skipped silently.                                                                    | Source: requested behavior and existing `resolveSelection` contract. Rejected: rewriting the URL/tab with the default.                                                                              | Members expect the URL to be rewritten.                 | `docs/features/views.md` |
| 5   | Save changes updates the selected saved view only when the server would accept it; Save as new view always stores the current draft display and filters.                                                                                      | Source: server `updateView` / `createView` rules and requested behavior. Rejected: silent write on every display click.                                                                             | Team views become writable by every member.             | `docs/features/views.md` |
| 6   | Edit, archive and move permissions mirror the server: only the creator moves a view; a team view is edited or archived by its creator, the team lead or an admin with team write access; a newer-version view is archive-only where editable. | Source: `convex/model/views.ts` (`requireCanEdit`, `moveView`, `requireEditableFilters`). Rejected: optimistic UI permissions that differ from the server.                                          | The server rules change.                                | `docs/features/views.md` |
| 7   | Shared team views show a subtle `Users` icon in the tab list (private views keep the lock) and the existing `ScopeChip`; the toolbar pin uses a Pin icon with Pin/Unpin text.                                                                 | Your call. Two distinct glyphs read at 11 px without a new divider or menu. Rejected: text-only labels.                                                                                             | Tab labels become too crowded.                          | `docs/features/views.md` |
| 8   | The display popover uses StyleX and Base UI primitives only; grouping/ordering are radio-style buttons, never a native `<select>`.                                                                                                            | Source: repo web-ui rules and requested behavior. Switching grouping away from status clears the Board layout draft to List.                                                                        | A native control is required by an accessibility audit. | `docs/features/views.md` |
| 9   | Release strategy is `safe`; no server or schema change is needed because the contracts already exist on `main`.                                                                                                                               | Source: the existing `views` and `memberPrefs` mutations and tests. Rejected: adding server shortcuts for pins/defaults.                                                                            | The server contract cannot express a needed operation.  | `docs/features/views.md` |

## Layers

| #   | Goal                                                                                      | Criteria | Risk      | Depends on |
| --- | ----------------------------------------------------------------------------------------- | -------- | --------- | ---------- |
| 1   | Publish one ready PR with sync hooks, both app surfaces, docs and one independent review. | AC1–AC5  | 🟡 Medium | —          |

## Open questions

None blocking; every choice above is a `Your call.` assumption the owner can veto.

## Out of scope

- Workspace-wide (`ws`) views.
- Editing which fields an issue row shows (`display.fields`); only layout, grouping and ordering
  are edited.
- Reordering pins by drag or keyboard; pins keep insertion order and can be added/removed.
- Updating the desktop tab title or the web panel selection marker when the default view applies
  without an explicit `?view=`/tab `view`.
- Server changes or migrations.

## Failures this must protect against

- A duplicate pin or more than 50 pins would make `memberPrefs:updateMemberPrefs` reject the
  whole write: `togglePin` deduplicates by `pinIdOf` and refuses a 51st pin before queueing.
- Queueing a team view whose filters name another team or no team: team creates, updates and
  shares normalize `teams` to `[teamId]` (and only offer the team scope when writable).
- Moving a view the member did not create, or moving a newer-version view, must send nothing.
- Editing/archiving a team view as a plain member who is not its creator must hide the controls.
- Switching `groupBy` away from `status` while the layout is Board must show and store List.
- An unreadable default view (missing, archived, another team's) must fall back to All issues,
  never show empty rows or throw.
- A pin whose target became unreadable stays stored and hidden (existing Home behavior); the
  toolbar unpins the exact ref it pins, and Home's Unpin row removes by `pinId`.

## Acceptance criteria

- [x] **AC1** `@rumik/sync-react` reads `pins` and `defaultViewsByTeam` from `useMemberPrefs()`
      and exposes optimistic `togglePin`, `removePin` and `setTeamDefaultView` writers; `useViewActions`
      creates views in `user:` or `team:`, updates `display` (and filters/name), and moves views between
      scopes with an optimistic scope update; unit tests cover the server contracts and caps.
- [x] **AC2** The team issues toolbar offers Pin/Unpin for the active view/preset; Home's Pins rows
      offer Unpin on hover/focus on web and desktop; the view settings menu offers Set as default view /
      Clear default view; `memberPrefs.defaultViewsByTeam[teamId]` is the fallback after explicit
      view and before All issues on both apps.
- [x] **AC3** Save-as-view offers Personal or Shared with team (when writable); tabs visually
      distinguish private vs shared team views; the creator can Share with team / Make personal; the
      creator, team lead or admin with write access can rename, edit and archive team views; controls
      hide when the server would refuse them.
- [x] **AC4** `display-menu.tsx` edits `groupBy` and `orderBy` live with StyleX + Base UI controls
      (no `<select>`/`NativeSelect`), keeps Board only with `groupBy === "status"` (falling back to
      List), and offers Save changes and Save as new view when filters or display differ from a saved
      selection; both web and desktop wire it with tests.
- [x] **AC5** `docs/features/views.md` promotes the completed deferred items and records the new
      decisions; package builds and `bun run verify` pass on the final head; one independent final
      review runs and its valid findings are applied; a ready PR is open with the `### Review` comment.

---

<details>
<summary>Detail</summary>

The server already validates pins (`MAX_PINS = 50`, duplicates rejected), default-view refs
(team presets must name their key), team view filters (exactly the view's team and ids belonging
to it) and edit/move permissions. Client hooks mirror those rules before queueing so a refused
write never leaves the outbox.

The existing `views:moveView` writes an `exit` in the old scope and an `enter` in the new scope;
the replica already deletes a moved row from a scope that only watched the old feed and keeps one
row when both scopes are warm.

</details>
