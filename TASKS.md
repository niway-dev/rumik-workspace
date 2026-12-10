# Issue 08 tasks

Done: `appendOperationWith`, `model/access.ts`, `model/validation.ts`, `model/teams.ts` (`createTeamRows`),
`model/workspaces.ts`, `convex/workspaces.ts` (four functions), allowlist entries, `identityFor`,
`tests/workspaces.test.ts` (AC4), regenerated `_generated/`.

Left: `model/members.ts` + `convex/members.ts`, rest of `model/teams.ts` + `convex/teams.ts`
(`createTeam` reuses `createTeamRows` with `ctx.db` and `ctx.sys.db`; team key CONFLICT check),
`seedWorkspace(t)` in `tests/helpers.ts`, `tests/teamVisibility.test.ts`, `tests/lastOwner.test.ts`,
`tests/teams.test.ts`, `docs/features/workspace-and-teams.md`, re-run codegen after new modules.

Next step: members functions (`listMembers`, role/status mutations) using `requireOwner`, `requireAdmin`,
`assertKeepsAnOwner` from `model/access.ts`.
