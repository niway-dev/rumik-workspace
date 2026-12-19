# First-run onboarding flow and the Getting started checklist

- **Status:** proposed (2026-12-18), GSD. Tracker: [NIW2-998](https://linear.app/niway/issue/NIW2-998).
  Ships as a three-layer `gh stack`; this spec is deleted in the last layer.
- **Source:** the owner's HTML prototypes `Onboarding.dc.html` (eleven steps) and
  `Onboarding-Checklist.dc.html` (Home card, sidebar chip, empty board coach mark), with the design
  system in `DS-Foundations`, `DS-Controls` and `DS-Components`. Tokens are the existing
  `@rumik/tokens/v5.stylex` (`v5`, `v5Accent`), which match the prototypes one for one.

## Summary (one minute)

The four-step `/onboarding` wizard (You, Workspace, First team, Time zone) creates a workspace but
shows nothing of what Rumik does. It becomes an eleven-step flow: **Welcome, Workspace, Teams,
Invite, Bring your work, Private drafts, Agents, Docs & local files, GitHub, Keyboard, Done**, with
a step rail whose nine-piece stone mark fills one stone per step and a live preview of the product
on the right. Steps 1–3 collect what `createWorkspace` needs and create the workspace when the
Teams step ends; steps 4–10 run inside the new workspace and may be skipped. Every skipped step
waits in a **Getting started** card on Home (7 items with deep links), stored per member in their
`memberPrefs` row so it follows them to every device, offline included. While the card is hidden
and incomplete, the sidebar shows a small chip that brings it back; an empty board shows two
coach-mark tips until dismissed.

## Decisions

| #   | Decision                                                                                                                                                                                                                                                                                                                                                                                                                                                             | Why                                                                                                                                                                                                                                                                                                                                                                        | Reopen when                                                                            | Lands in                               |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | -------------------------------------- |
| 1   | Getting started progress is one optional `gettingStarted` object on the member's `memberPrefs` row (`user:<memberId>` scope): `role`, `done[]`, `skipped[]`, `hidden`, `boardTipsDone`, `startedAt`. Written only through `memberPrefs:updateMemberPrefs`                                                                                                                                                                                                            | Your call. The row is already per member, synced to every device through the scoped feed, offline-writable through the sync engine, and agent-proof (policy reads it for members only). Rejected: a new `onboarding` table (one more root kind, bootstrap table and policy rule for one small object); device-local storage (the prototype requires cross-device progress) | Progress needs history, or outgrows a small object (more than ~20 items)               | `docs/features/workspace-and-teams.md` |
| 2   | The server merges a `gettingStarted` patch: `done` and `skipped` are unions (an item marked done leaves `skipped`), `hidden`, `boardTipsDone` and `role` overwrite. Item ids and roles are a closed list in `@rumik/domain/onboarding`; unknown ids are a `VALIDATION` error                                                                                                                                                                                         | Two devices ticking different items at once must both land; the client applies the same pure merge for its optimistic row, so the replica and the server agree. Rejected: replacing the arrays whole (last write drops the other device's ticks)                                                                                                                           | An item must be un-done by the member                                                  | `docs/features/workspace-and-teams.md` |
| 3   | The card shows only for a member whose row has `gettingStarted` (the flow seeds it when it creates the workspace). Invited members, and members of workspaces created before this change, see no card                                                                                                                                                                                                                                                                | Your call. "Create your workspace" and "Set up your teams" make no sense for someone who joined. Rejected: a card for every member (half its items would be someone else's job)                                                                                                                                                                                            | Invited members need their own short list (e.g. "Connect an agent", "Learn four keys") | `docs/features/workspace-and-teams.md` |
| 4   | Seven items: workspace, teams, invite, keys, issue, agent, github. `workspace` and `teams` are done at creation. `invite`, `issue`, `agent` and `github` are also **derived** on Home from data the client can read (another member or a pending invitation, any issue in the member's teams, an agent in the workspace, a GitHub installation) and latched into `done` the first time they are seen. `keys` is done when the four shortcuts are practiced           | The list must tick itself when the member does the thing anywhere in the app, not only inside the flow; latching keeps a later delete from un-ticking it. Rejected: derived-only (the card would flicker while queries load and items would re-open)                                                                                                                       | A derived signal turns out wrong (for example, an imported issue should not count)     | `docs/features/workspace-and-teams.md` |
| 5   | The workspace is created when the **Teams** step ends (CTA "Create workspace"), not at the Workspace step as in the prototype. Extra teams are created right after with `teams:createTeam`; the time zone moves into the Workspace step                                                                                                                                                                                                                              | Your call. `createWorkspace` needs its first team, and creating at step 2 would force a rename or delete afterwards. It keeps the existing jump back to the step that owns a `CONFLICT` field (`slug` → Workspace, `key` → Teams). Rejected: create at step 2 with a placeholder team                                                                                      | `createWorkspace` accepts a list of teams                                              | `docs/features/workspace-and-teams.md` |
| 6   | Steps 4–10 run on `/onboarding?workspace=<slug>&step=<id>`, outside the workspace layout, calling Convex directly (no replica is open there). Pre-creation steps are read-only once the workspace exists                                                                                                                                                                                                                                                             | A reload resumes at the right step; the full-screen flow does not need the sidebar or the sync engine. Rejected: a `/w/$slug/setup` child route (it would render inside the sidebar layout)                                                                                                                                                                                | The flow needs replica data (for example, a live board of imported issues)             | `docs/features/workspace-and-teams.md` |
| 7   | Real actions only where the app already has them: Invite creates invitation links (`invitations:createInvitation`, joined to the first team). Agents, GitHub and Bring your work are guidance: copyable CLI and MCP snippets and the `rumik import linear` command, plus links to Settings → Agents and Settings → Integrations that open in a new tab. The workspace icon, the template board, the in-app Linear import and the desktop folder picker are not built | Your call. Minting a key or installing the GitHub App inside the flow would duplicate screens that already own those flows and their edge cases. Rejected: copying the Agents key dialog into the flow                                                                                                                                                                     | The Agents screen gains a component small enough to embed                              | `docs/features/workspace-and-teams.md` |
| 8   | The flow and the checklist live on the web only for now. The stone progress mark and the Getting started card are shared `@rumik/web-ui` components with copy passed in, so the desktop Home can mount the card later with i18n catalog strings                                                                                                                                                                                                                      | Desktop has no onboarding route (workspaces are created on the web) and its Home strings must come from the i18n catalogs. Rejected: mounting on desktop in this stack (doubles the copy work for a screen most people reach from the web first)                                                                                                                           | Desktop gains workspace creation, or the owner asks for the card there                 | `docs/features/workspace-and-teams.md` |
| 9   | The Welcome step asks "What do you do?" (Engineering, Design, Product, Leadership, Something else), stored as `gettingStarted.role` and used only to order the open checklist items                                                                                                                                                                                                                                                                                  | Source: prototype. It is the only use; nothing else reads the role                                                                                                                                                                                                                                                                                                         | The role is needed elsewhere (it would then belong on the member)                      | `docs/features/workspace-and-teams.md` |
| 10  | Motion: one `enter` fade-and-rise per step and a stone "settle" on the rail; all of it is off under `prefers-reduced-motion`. Enter submits the current step; the rail is an ordered list of buttons with `aria-current="step"`                                                                                                                                                                                                                                      | Source: prototype and the v7 motion tokens                                                                                                                                                                                                                                                                                                                                 | —                                                                                      | `docs/features/workspace-and-teams.md` |

## Open questions

None blocking. Each `Your call.` row is the owner's to veto on its PR.

## Out of scope

The workspace icon picker (no field on `workspaces`); the template board; an in-app Linear import;
the desktop folder picker and a desktop variant of the card; minting agent keys or installing the
GitHub App inside the flow; emailing invitations from the flow beyond what `createInvitation`
already schedules.

## Layers

1. **Progress model** (`feat(onboarding): store Getting started progress in member prefs`): this
   spec; `@rumik/domain/onboarding` (item ids, roles, merge, ordering, view); the `gettingStarted`
   field and patch on `memberPrefs`; `useGettingStarted` in `@rumik/sync-react`; tests. Release:
   no visible change.
2. **Onboarding flow** (`feat(onboarding): eleven-step first-run flow with a live preview`): the
   new `/onboarding` replacing the wizard; `StoneProgress` in web-ui. Release: visible on the web.
3. **Getting started** (`feat(home): Getting started card, sidebar chip and board coach mark`):
   the shared card, the Home mount with derived items and latching, the sidebar chip, the empty
   board coach mark; decisions move to the feature doc and this spec is deleted.

## Acceptance criteria

- **AC1** `updateMemberPrefs` accepts `gettingStarted`, validates item ids and roles, merges `done`
  and `skipped` as unions with done winning, overwrites the scalars, and an agent cannot write it.
- **AC2** `useGettingStarted` reads the row from the replica, writes through the sync engine with an
  optimistic row produced by the same merge, and reports `status: "absent"` for a row without the field.
- **AC3** `/onboarding` shows eleven steps; Enter continues; steps 5–10 offer "Skip for now"; the
  workspace and every team are created when the Teams step ends; a `CONFLICT` on `slug` or `key`
  returns to Workspace or Teams with the message under the field; the prefix and key rules and hints
  are unchanged.
- **AC4** After creation the flow seeds `gettingStarted` (`role`, `done: [workspace, teams]`), records
  each skipped step that maps to an item, and resumes after a reload from `?workspace=&step=`.
- **AC5** Invite creates one link per email (role and first team), each with Copy; "Invite later"
  marks `invite` skipped.
- **AC6** Home shows the card with 7 items in role order, a deep link per item, "Skipped in setup"
  on skipped ones, a done count, and Hide; derived items latch into `done`; the sidebar chip appears
  while hidden and incomplete and brings the card back.
- **AC7** An empty board shows tip 1 at the New issue button; after the first issue tip 2 shows on
  the first column; "Skip tips" or "Got it" sets `boardTipsDone` and the tips never return.
- **AC8** No animation runs under `prefers-reduced-motion`; every control is reachable by keyboard.
- **AC9** `bun run verify` is green on every layer.
