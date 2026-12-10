# Tasks: scoped data model, layer 2 (issue 07, schema and guard)

Branch `feat/schema-and-guard`, stacked on main at `1a76756`. Plan: `docs/plans/2026-12-09-scoped-data-model/07-schema-and-guard.md`
on `origin/plan/scoped-data-model`.

## Done (unit: remove the Todo starter)

- Deleted `packages/convex-api/convex/todos.ts` and `categories.ts`.
- Deleted web `src/hooks/use-convex-todos.ts`, `src/hooks/use-categories.ts`, `src/routes/_authenticated/todos/`.
- Edited web copy and redirects: `routes/index.tsx`, `routes/__root.tsx` comment, `routes/auth/login.tsx`, `routes/auth/signup.tsx`.
- `packages/convex-api/package.json`: added `convex-helpers` `0.1.139`, `@rumik/domain` `workspace:*`, script `check-types`.
- `bun install` exits 0; `bun.lock` updated.
- AC1 Convex half: `grep -rhoE '^export const [A-Za-z]+ = (query|mutation|action)\(' packages/convex-api/convex | wc -l` prints `1`.
- `check-types` (`tsc --noEmit -p convex`) exits 0 on the current schema.
- `bun run format` exits 0.

## Blocked on the owner

`routeTree.gen.ts` cannot be regenerated. The web build fails with `Conflicting configuration paths ... "/"`, between
`routes/_authenticated.tsx` and `routes/index.tsx`. Cause: `_authenticated.tsx` (the sign-in guard and app shell) had only the
deleted `todos` route as a child, so TanStack Router now treats it as a leaf with path `/`.

Options (decide in the plan, then this unit continues):

1. Keep `_authenticated.tsx` as the plan says (issues 04 and 10 keep its `beforeLoad` and shell), and give it a child route now.
   Against: the only child the plan names is issue 10's onboarding route, so this adds a stub page the plan assigns to issue 10.
2. Delete `_authenticated.tsx` now and recreate it in issue 10. Against: the guard and shell (added in `b4f97de`) are lost until
   then, and issues 04 and 10 both assume the file exists.

## Left

- Resolve the blocker above, then run the build from the plan's Verification section to regenerate `routeTree.gen.ts`.
  The AC1 routeTree grep (`grep -n todos apps/fullstack-fn-and-convex/src/routeTree.gen.ts`) must print nothing.
- `packages/convex-api/convex/_generated/api.d.ts` still imports `../todos.js` and `../categories.js`. It is outside the
  `convex` tsconfig program, so `check-types` does not see it. A later worker regenerates `_generated/`.
- `schema.ts` still defines the `todos` and `categories` tables (the later schema worker replaces it).

## Next step

Owner decides option 1 or 2 for `_authenticated.tsx`. Then regenerate `routeTree.gen.ts` and check AC1 again.
