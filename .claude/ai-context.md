# AI Assistant Context — Rumik

Working notes inherited from the template (Fullstack serverFn + Convex pattern). The reusable patterns (auth, data loading, caching) live in the [general-knowledge hub](https://github.com/csdev19/general-knowledge) —
link out, don't re-document.

## Auth today

Better Auth runs inside the Convex deployment (`packages/convex-api/convex/auth.ts`), and Convex is
the only data store of the app.
The reusable pattern notes are in the [general-knowledge hub](https://github.com/csdev19/general-knowledge).

## Data loading

The TanStack Query server pre-loading pattern (route `loader` + `queryClient.ensureQueryData` sharing
a `queryOptions` factory with the component hook, `keepPreviousData`, `invalidateQueries` on
mutations) is the pattern for non-Convex data. Full write-up:
[web/data-loading](https://github.com/csdev19/general-knowledge/blob/main/web/data-loading.md). The
Convex pattern uses reactive `useQuery` subscriptions instead —
[convex/client-connection](https://github.com/csdev19/general-knowledge/blob/main/convex/client-connection.md).

## Conventions

- **Protected routes:** create under `src/routes/_authenticated/`; session is guaranteed by the
  parent `beforeLoad`. Call `router.invalidate()` after session changes so the root `beforeLoad`
  re-runs.
- **Domain is the source of truth:** Zod schemas/types live in `packages/domain/` and are reused by
  backend validation, client forms, and (Convex pattern) Convex functions.
