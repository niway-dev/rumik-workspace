# Navigation, Home and Desktop Polish

- **Status:** building (2026-12-20).
- **Release strategy:** safe — local UI, docs and one additive desktop location kind; no schema
  migration, no deployment and no server contract break. Rollback is reverting the branch.

## Summary (one minute)

Four focused polish changes across Home, the desktop shell and team settings: readable civil sprint
dates in the Home SprintCard; the desktop account control moved into the rail foot with web parity;
a dedicated desktop no-team Issues destination instead of an unresponsive rail button and `G I`
chord; and a team timezone picker (IANA zone or inherit the workspace zone) in Team settings for
leads and admins. The PR also updates the owning feature docs, rebuilds packages, runs
`bun run verify` and takes one independent verifier review.

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                     | Why                                                                                                                                                                                                     | Reopen when                                                 | Lands in                               |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | -------------------------------------- |
| D1  | Format sprint civil dates with English short month labels (`Dec 14 – Dec 27`; both years shown only when they differ) using a strict `YYYY-MM-DD` UTC parser and `Intl.DateTimeFormat("en-US", { timeZone: "UTC" })`.                                                        | Source: acceptance criteria. UTC avoids local-timezone day shifts; fixed English labels keep the shared web-ui component free of a new localized date copy contract.                                    | The product requires localized month names from app copy.   | `docs/features/workspace-and-teams.md` |
| D2  | Mount a desktop `AccountMenu` (avatar trigger: email, Preferences, Sign out, Sign out and remove local data) in the `NavShell` rail foot; the panel-header workspace switcher keeps the server row only and the panel footer keeps `SyncFooter` / `RejectedDrawer`.          | Your call. Matches the web rail account slot and removes duplicate account controls from the workspace menu. Rejected: leaving sign-out in the panel-header switcher while adding a second avatar menu. | The desktop workspace switcher needs account actions again. | `docs/features/desktop-tauri.md`       |
| D3  | Add `{ kind: "issues-empty" }`, mapped to the `issues` area, as the desktop Issues rail/`G I` destination when the member has no teams; render a shared `Empty` canvas with Workspace/Teams plus Agents open/copy actions while the Issues panel still shows the Agents row. | Your call. Makes the rail button and chord responsive and gives a clear next step; rejected: making Issues fall back to Home or keeping `null`.                                                         | Desktop gains a team-less issues screen with its own data.  | `docs/features/desktop-tauri.md`       |
| D4  | Add a Team-settings Time zone control for leads and admins using the web-ui `Combobox` `TimeZoneField` plus an inherit action that saves `timezone: null`; the current value reads `Inherit workspace timezone (<workspaceTimezone>)` when unset.                            | Your call. Reuses the general-settings timezone selector pattern and the existing `teams:updateTeam` `timezone` contract, with no native select.                                                        | Team timezone needs its own page or bulk editing.           | `docs/features/sprints.md`             |

## Layers

| #   | What it builds                                                | Criteria | Risk   | Depends on |
| --- | ------------------------------------------------------------- | -------- | ------ | ---------- |
| 1   | Home SprintCard date formatting and tests                     | AC1      | Low    | —          |
| 2   | Desktop rail AccountMenu and footer cleanup                   | AC2      | Medium | —          |
| 3   | Desktop `issues-empty` location, canvas empty state and tests | AC3      | Medium | —          |
| 4   | Team settings timezone control and tests                      | AC4      | Low    | —          |
| 5   | Feature docs, full verification, independent review and PR    | AC5      | Low    | 1–4        |

## Out of scope

- No server schema or deploy changes; `teams:updateTeam` already accepts `timezone`.
- No localization catalog change for Home's date labels.
- No live Tauri window visual verification in this run; automated Vitest coverage only.

## Acceptance criteria

- [ ] **AC1** `SprintCard` in `packages/web-ui/src/components/rumik/home-blocks.tsx` shows formatted civil dates (for example `Dec 14 – Dec 27`, and `Dec 28, 2026 – Jan 10, 2027` across years), parsed strictly as UTC civil dates, with unit tests in `home-view.test.tsx`.
- [ ] **AC2** `DesktopShell` mounts the desktop `AccountMenu` in `NavShell`'s rail `account` slot with web parity; `SyncFooter` / `RejectedDrawer` stay in the panel footer and no duplicate account controls remain in the workspace switcher; tests cover the rail slot in `desktopShell.test.tsx` and account actions remain covered.
- [ ] **AC3** `areaPlace("issues", context)` returns `{ kind: "issues-empty" }` when the member has no teams; the new kind is mapped to `"issues"` in `DESKTOP_AREA_BY_KIND` and supported in `desktop-location.ts`, `tab-title.ts` and `tabs-storage.ts`; the canvas shows an empty state with Workspace/Teams and Agents open/copy actions while the Issues panel keeps its Agents row; tests cover `desktopNav.test.ts`, `desktopShell.test.tsx`, `desktopLocation.test.ts` and `tabsStorage.test.ts`.
- [ ] **AC4** Team settings shows a non-native Timezone control inside the Team section for leads/admins, displays the team's timezone or `Inherit workspace timezone (<workspaceTimezone>)`, saves a picked IANA zone and resets to inherit (`timezone: null`), with tests covering display, save and reset.
- [ ] **AC5** Feature docs are updated (`workspace-and-teams.md`, `sprints.md`, `desktop-tauri.md`), packages are rebuilt, `bun run verify` is 100% green, one independent verifier review is recorded, and a ready non-draft PR is open against `main`.
