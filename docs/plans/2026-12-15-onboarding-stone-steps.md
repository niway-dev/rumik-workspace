# Plan: onboarding as stone steps with a live preview

Working document. The PR that ships it deletes this file.

## Problem (observed 2026-12-15)

`/onboarding` (`apps/fullstack-fn-and-convex/src/routes/_authenticated/onboarding.tsx`) is one form
of seven empty fields. A new user does not know what a **team key** is; issue prefix and team key
accept text the server rejects (`CS-` fails `validateUppercaseKey`: 2 to 5 capital letters);
the first team has placeholders but no values; the time zone is a free text field.

Facts that shape the copy:

- The issue key uses the **workspace issue prefix** (`formatIssueKey(workspace.issuePrefix, n)`):
  `CS-1`. The team key does **not** appear in issue keys; it names the team in links
  (`/w/<slug>/team/<KEY>/issues`) and menus.
- `workspaces.timezone` is the fallback for "Today" when a member has not set their own zone, and
  teams inherit it for sprint closing (`docs/specs/2026-12-12-views-and-today-design.md`, decision 6).
  So it stays, prefilled with the device zone, and is chosen from a list.

## Design

Four steps, each one a **stone** in a small dry-stone wall (the Rumik mark). A step's stone is dim
while upcoming, outlined in the accent while current, filled when done; it settles with a short
drop that `prefers-reduced-motion` disables. Next to the form, a **preview** shows what will be
created, live as the user types.

| Step          | Fields (defaults)                                                                                                                                                               | Help text                                                                                                                             |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 1. You        | Your name (session user's name)                                                                                                                                                 | "How teammates and agents see you."                                                                                                   |
| 2. Workspace  | Workspace name; URL slug (derived until edited); Issue prefix (derived from the name until edited: initials of the words, else the first letters; 2 to 5 capitals, never `DOC`) | Prefix: "Every issue starts with it: CS-1, CS-2."                                                                                     |
| 3. First team | Team name (`Core`); Team key (derived from the team name until edited, default `CORE`)                                                                                          | Key: "A short code for the team, used in links and menus, like /team/CORE. Issues keep the workspace prefix."                         |
| 4. Time zone  | Select of `Intl.supportedValuesOf("timeZone")`, device zone preselected                                                                                                         | "Decides which day is Today for members who haven't set their own zone, and when sprints close. Each person can change theirs later." |

Preview card: the workspace name and `/w/<slug>`, your initials avatar, the team row `Core · CORE`,
and a sample issue `<PREFIX>-1  Your first issue`.

Behavior: Enter advances when the step is valid; Back returns; the last step's button is
**Create workspace** and calls the existing `api.workspaces.createWorkspace` with the same payload.
Prefix and key inputs uppercase as you type and drop characters outside A to Z, max 5.
A server error still shows as a toast.

## Code layout

- `apps/fullstack-fn-and-convex/src/components/onboarding/`:
  `onboarding-wizard.tsx` (steps, state), `stone-steps.tsx` (the stones), `workspace-preview-card.tsx`,
  `derive.ts` (pure: `prefixFromName`, `keyFromName`, `sanitizeKey`, `listTimeZones`), and tests in
  `__tests__/` (`derive.test.ts`, `onboardingWizard.test.tsx`).
- The route file stays thin: it renders the wizard.
- Styles: StyleX with `@rumik/tokens` v5 tokens, components from `@rumik/web-ui` (`Select` exists).
- Docs: update the `/onboarding` line in `docs/features/workspace-and-teams.md`.

## Done when

`bun run verify` passes at the repo root (lint, format, types, tests).
