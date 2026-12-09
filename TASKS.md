# Tasks: feat/auth-in-convex

Source: `docs/plans/2026-12-09-scoped-data-model/02-auth-in-convex.md` (on `origin/plan/scoped-data-model`).

## Done

- Convex side of issue 02 committed: identity helper, Better Auth hosted in Convex, docs.
- Env schema for the web app declares only `VITE_CONVEX_URL` and `VITE_CONVEX_SITE_URL`
  (`apps/fullstack-fn-and-convex/.env.schema`), `src/env/client.ts` exports both, and
  `src/env.generated.ts` is regenerated. `bun run env:check` passes (app and root).

## Left

- Web app rewiring (AC1 and the rest of the Design table): another worker owns it. The app
  does not type-check or build until that lands.
- Workflows still reference the removed env names: `deploy-production.yml`,
  `pr-integration.yml`, `pr-validation.yml`. Issue 03 adds the `.site` line to `pr-validation.yml`.
  The doc says no CI run breaks in between, since those workflows are `workflow_dispatch` only
  or run only on the `production` branch.

## Next step

Rewire the web app to `VITE_CONVEX_URL` and `VITE_CONVEX_SITE_URL` (auth-server, router,
sign-up form), then run the app type-check and build.
