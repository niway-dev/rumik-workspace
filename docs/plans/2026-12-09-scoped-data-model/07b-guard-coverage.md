# 07b — Guard coverage test and public allowlist

Priority `P0` · Depends on `07` · Branch `feat/guard-coverage` · Spec layer 2

## Problem

A test must fail on any public Convex function that skips the guard (spec §2, AC2), and the few
functions that cannot use it need a reviewed, reasoned list. Issue 07 builds the guard and marks
every function its wrappers register; nothing yet checks that every public function is marked.

Verified on `92f921b` plus issues 02 and 07:

- `convex/lib/publicAllowlist.ts` and `tests/guardCoverage.test.ts` do not exist; issue 07 moved
  them here. Issue 07's wrappers set `fn.__rumikGuard = "workspace" | "identity"` on the registered
  function; Convex registered functions carry `isPublic` and `isInternal`.
- Public functions left after issue 07 deletes `todos.ts` and `categories.ts` (8 at `92f921b`):
  `auth.ts` `getCurrentUser` (issue 02), identity-only. Outcome O1 counts it: 9 once issue 02 adds
  it, 1 once issue 07 lands.
- `docs/architecture.md:33-36` ("The server is the authority", not built: layer 2) and `:46-50`
  ("Stable logical IDs", layer 2 part). Issue 03 edits `:14-18` of the same file first.

## Scope

In scope:

- `PUBLIC_ALLOWLIST` and the coverage test (module-key rule, glob, marker check).
- Outcome O1's measurement (see `outcomes.md`).
- Rewriting the two architecture bullets: "Enforced by" names this test, so it follows it.

Out of scope:

- The wrappers and the marker itself (issue 07). Allowlist entries for issues 08-09 (they add them).
- A lint rule banning raw `./_generated/server` imports (overview "Deferred").

## Design

| Action | Path                                                | Change                                                                                                                                                                                             |
| ------ | --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create | `packages/convex-api/convex/lib/publicAllowlist.ts` | Contract below                                                                                                                                                                                     |
| Create | `packages/convex-api/tests/guardCoverage.test.ts`   | Tests below                                                                                                                                                                                        |
| Modify | `docs/architecture.md:33-36,46-50`                  | Match the quoted text, not the line numbers: replace `:33-36` ("The server is the authority") with the text in "Architecture text" below, and `:46-50` ("Stable logical IDs") with the second text |

Architecture text (builder pastes these verbatim, line breaks included, without re-wrapping). Replacement for `:33-36`:

> - **The server is the authority:** UI, CLI and MCP share validation, but sessions, membership,
>   scope, conflicts and timestamps are decided on the Convex server; every public function uses
>   the guard or is listed, with a reason, in the public allowlist. _Enforced by:_
>   `packages/convex-api/convex/lib/guard.ts`, `lib/policy.ts` and `tests/guardCoverage.test.ts`,
>   which fails on a public function that is neither guarded nor allowlisted. _Rejected:_ trusting
>   client writes or client clocks. _Reopen when:_ never.

Replacement for `:46-50`:

> - **Stable logical IDs:** every entity (workspace, member, team, project, issue, doc, view,
>   sprint, changeset) has a portable UUIDv7 independent of Convex's `_id`, and every operation
>   carries an `operationId`, so offline creation, idempotent retries and tenant migration work.
>   _Built:_ the schema for layers 2–3a (the convention `rootFields` in `convex/lib/validators.ts`);
>   the functions land in issues 08–12. _Not built yet:_ layers 5 to 7 (views, sprints,
>   docs). _Rejected:_ exposing Convex `_id` as a foreign key. _Reopen when:_ never.

Allowlist: `export const PUBLIC_ALLOWLIST: Record<string, string>` maps `"module:export"` to a one-line
reason. Initial entry: `"auth:getCurrentUser"` → "returns the caller's own auth user; no workspace
data". Issues 08-09 add their identity-only functions.

`tests/guardCoverage.test.ts` exports a pure helper and uses it on the real tree:

```ts
export function findOffenders(mods: Record<string, Record<string, unknown>>, allow: Record<string, string>):
  { unguarded: string[]; staleKeys: string[] };
```

`mods` is keyed by module name (`lib/x`, `workspaces`), not by glob key: the test converts each glob
key by stripping the `../convex/` prefix and the `.ts` suffix (`../convex/workspaces.ts` gives
`workspaces`) before calling it.

- Load every module under `convex/` except `_generated/` with
  `import.meta.glob(["../convex/**/*.ts", "!../convex/_generated/**"], { eager: true })` (the
  negative glob); the test also asserts no loaded key contains `_generated`.
- Module names follow the conversion above, slashes kept: `../convex/lib/x.ts` gives `lib/x`, so
  the key is `lib/x:name`; `../convex/auth.ts` gives `auth:getCurrentUser`.
- For each export with `isPublic === true`: pass when `__rumikGuard === "workspace"`, or when its
  `"module:export"` key is in the allowlist (an `"identity"` function must be in the allowlist).
  Otherwise it is an offender; fail with the list.
- Also fail on an allowlist key that names no export (`staleKeys`).
- Exports with `isInternal` are ignored, and so is every export whose value is not a registered
  function (constants, types, `default` when it is not one). Predicate: an export is a registered function when
  `typeof value === "function"` and `typeof value.isPublic === "boolean"` or `typeof value.isInternal === "boolean"`. A registered function exported as
  `default` is checked like any other, under the key `<module>:default`. `http.ts` (issue 02) default-exports an
  `httpRouter()` object, which is not a function and is ignored by the non-function-default rule.

| Edge case                                                               | Expected behavior             |
| ----------------------------------------------------------------------- | ----------------------------- |
| Public function built from raw `query`, not allowlisted                 | Offender                      |
| Public function marked `"identity"`, not allowlisted                    | Offender                      |
| Public function with `isPublic` but no `__rumikGuard` (marker lost)     | Offender                      |
| Allowlisted key whose export was renamed or deleted                     | `staleKeys` fails the test    |
| Function in `lib/x.ts`                                                  | Key is `lib/x:name`           |
| Internal function, constant or type export, or a non-function `default` | Ignored                       |
| A registered function exported as `default`                             | Checked as `<module>:default` |
| A loaded key containing `_generated`                                    | The glob assertion fails      |

## Acceptance criteria

- [ ] **AC1** (judgment) `findOffenders` classifies synthetic exports (guarded, identity allowlisted,
      identity unlisted, unmarked, internal, stale key, nested module key) — test `findOffenders
classifies exports` in `tests/guardCoverage.test.ts`; red step: write it first, it fails because
      the helper does not exist. It runs on synthetic module objects, so it needs no codegen; only the glob-based ACs need
      `_generated` (see Stop).
- [ ] **AC2** (mechanical) The real tree has no unguarded, unlisted public function — test `every
public function is guarded or allowlisted`; red step: create `publicAllowlist.ts` with `{}`, run
      it, record the 1 offender (`auth:getCurrentUser`) in the PR (the 8 Todo functions went with
      issue 07), then add the entry and see it pass.
- [ ] **AC3** (mechanical) `docs/architecture.md` holds the two texts above verbatim in place of the "The server is the authority" and "Stable logical IDs" bullets (found by their quoted text; issue 03 shifts the line numbers, and each old bullet ends at the line before the next `- **` bullet); `grep -n guardCoverage docs/architecture.md`
      prints the line.
- [ ] **AC4** (mechanical) Outcome O1 holds (target: 1, `auth:getCurrentUser`, allowlisted, and the `guardCoverage` test passes): `bun run --cwd packages/convex-api test --
guardCoverage` passes, and
      `grep -rhoE '^export const [A-Za-z]+ = (query|mutation|action)\(' packages/convex-api/convex | wc -l`
      prints `1`, the allowlisted `getCurrentUser`.

## Verification

```sh
bun run --cwd packages/convex-api test -- guardCoverage
bun run --cwd packages/convex-api check-types
bun run format
bun run verify
```

## Stop and escalate if

- `import.meta.glob` with `eager: true` cannot load a module under `convex/` in the test runtime
  (for example `auth.ts` needs an env value or a component): report which module and why; do not
  skip it silently.
- The eager glob fails to load `convex/auth.ts` because `_generated/api` lacks the Better Auth component
  (codegen not run): this is the deployment gate; report blocked.
- A registered function loses `isPublic`, or `__rumikGuard` is lost on import (marker check
  cannot pass for a guarded function): report it, with the convex-helpers and `convex` versions.
- The Better Auth component exports public functions from `convex/` that are not `getCurrentUser`
  (list them; the owner decides whether they go on the allowlist).
