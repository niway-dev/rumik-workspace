# 01 — Scope primitives in `@rumik/domain`

Priority `P0` · Depends on `None` · Branch `feat/domain-scope-primitives` · Spec layer 0

## Problem

Every later issue needs the same small vocabulary on the server, in the web app and on the desktop:
logical ids, scope keys, actors and the operation envelope (spec §1, §4). None exists, and the spec's
layer 0 asks for "the shared core package".

Verified on `92f921b`:

- `packages/domain/package.json:18-25` exports `./constants`, `./repositories`, `./schemas`,
  `./testing`, `./types`, each pointing at `src/**/index.ts`; `publishConfig.exports` mirrors them
  with `./dist/<name>.mjs`.
- `packages/domain/tsdown.config.ts` lists one `entry` per subpath; a subpath survives only if it
  is an entry there (comment in that file).
- `packages/domain/package.json:45-47`: the only dependency is `zod` (`catalog:`, 4.3.6).
- `packages/domain/vitest.config.ts` includes `src/**/*.test.ts`.

## Scope

In scope:

- A new `./scope` subpath of `@rumik/domain` with ids, scope keys, actors and the operation envelope.
- The dependency `uuidv7` pinned to `1.2.1`.

Out of scope:

- Any Convex validator (issue 07 writes the Convex mirror of these types).
- Changing existing subpaths or the Todo schemas.
- A new `@rumik/core` package (decision in the overview).

## Design

Files to touch:

| Action | Path                                                | Change                                                                                                                                                                                                                                                                                                                                                                          |
| ------ | --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Create | `packages/domain/src/scope/ids.ts`                  | Branded ids and `newLogicalId`, `isLogicalId`                                                                                                                                                                                                                                                                                                                                   |
| Create | `packages/domain/src/scope/scope-key.ts`            | `ScopeKey` type, builders, `parseScopeKey`, `isScopeKey`, `ScopeKeyError`                                                                                                                                                                                                                                                                                                       |
| Create | `packages/domain/src/scope/actor.ts`                | `Actor` union and `actorSchema`                                                                                                                                                                                                                                                                                                                                                 |
| Create | `packages/domain/src/scope/operation.ts`            | `operationEnvelopeSchema` and `OperationEnvelope`                                                                                                                                                                                                                                                                                                                               |
| Create | `packages/domain/src/scope/index.ts`                | Re-exports the four files                                                                                                                                                                                                                                                                                                                                                       |
| Create | `packages/domain/src/scope/__tests__/scope.test.ts` | Tests below                                                                                                                                                                                                                                                                                                                                                                     |
| Modify | `packages/domain/package.json`                      | Add `"uuidv7": "1.2.1"` to `dependencies` by hand. Do not hand-edit `exports` or `publishConfig.exports`: tsdown owns them (`exports: { devExports: true }`), and `bun run build` regenerates both with `./scope` once the entry below exists. Commit the regenerated file (the repo tracks it); expect `"./scope": "./src/scope/index.ts"` and `"./scope": "./dist/scope.mjs"` |
| Modify | `packages/domain/tsdown.config.ts`                  | Add `scope: "src/scope/index.ts"` to `entry`; without it the `./scope` subpath does not survive a build                                                                                                                                                                                                                                                                         |

Contract:

```ts
// ids.ts
import { uuidv7 } from "uuidv7";
declare const brand: unique symbol;
export type Brand<T, B extends string> = T & { readonly [brand]: B };
export type LogicalId = Brand<string, "LogicalId">;
export type WorkspaceId = Brand<string, "WorkspaceId">;
export type MemberId = Brand<string, "MemberId">;
export type TeamId = Brand<string, "TeamId">;
export const LOGICAL_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function newLogicalId(): LogicalId;       // uuidv7() from "uuidv7", cast to LogicalId
export function isLogicalId(value: string): boolean; // LOGICAL_ID_PATTERN.test(value)

// scope-key.ts
import { z } from "zod";
import { isLogicalId } from "./ids";
export type ScopeKey = "ws" | `team:${string}` | `user:${string}`;
export type ParsedScope =
  | { kind: "ws" }
  | { kind: "team"; teamId: string }
  | { kind: "user"; memberId: string };
export class ScopeKeyError extends Error {
  readonly value: string;
  constructor(value: string) {
    super(`Invalid scope key: ${value}`);
    this.name = "ScopeKeyError";
    this.value = value;
  }
}
export const scopeKey: {
  ws(): "ws";
  team(teamId: string): `team:${string}`;   // throws ScopeKeyError if !isLogicalId(teamId)
  user(memberId: string): `user:${string}`; // throws ScopeKeyError if !isLogicalId(memberId)
};
export function parseScopeKey(value: string): ParsedScope; // throws ScopeKeyError
export function isScopeKey(value: string): value is ScopeKey;
// No cast: zod 4.3.6 narrows the output type when `refine` gets a type guard
// (`Ch extends (arg: any) => arg is infer R ? this & ZodType<R, input> : this`,
// node_modules/zod/v4/classic/schemas.d.ts:38). Leave it without a type annotation.
export const scopeKeySchema = z.string().refine(isScopeKey, { message: "Invalid scope key" });
// scopeKeySchema's output type is ScopeKey, so z.infer of the envelope has `scopeKey: ScopeKey`.

// actor.ts
import { z } from "zod";
export type Actor =
  | { kind: "member"; id: string }
  | { kind: "agent"; id: string }
  | { kind: "integration"; id: "github" }
  | { kind: "system"; id: "system" };
export const actorSchema: z.ZodType<Actor>; // z.discriminatedUnion("kind", [...])

// operation.ts
import { z } from "zod";
import { LOGICAL_ID_PATTERN } from "./ids";
import { scopeKeySchema } from "./scope-key";
import { actorSchema } from "./actor";
export const OPERATION_KINDS = ["create", "update", "archive", "exit", "enter", "pointer"] as const;
export const OPERATION_SOURCES = ["app", "cli", "mcp", "file", "system"] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];
export type OperationSource = (typeof OPERATION_SOURCES)[number];
// operationId is not a UUIDv7 check: clients mint UUIDv7, and server-derived ids such as
// `${operationId}:${seq}` (issue 12) are allowed too.
export const operationEnvelopeSchema = z
  .object({
    operationId: z.string().min(1).max(200),
    kind: z.enum(OPERATION_KINDS),
    scopeKey: scopeKeySchema,
    fromScopeKey: scopeKeySchema.optional(),
    rootKind: z.string().min(1),
    rootId: z.string().regex(LOGICAL_ID_PATTERN),
    entityKind: z.string().min(1),
    entityId: z.string().regex(LOGICAL_ID_PATTERN),
    patch: z.record(z.string(), z.unknown()),
    actor: actorSchema,
    source: z.enum(OPERATION_SOURCES),
  })
  .superRefine((op, ctx) => {
    if (op.kind === "exit" && op.fromScopeKey === undefined) {
      ctx.addIssue({ code: "custom", path: ["fromScopeKey"], message: "fromScopeKey is required for exit" });
    }
  });
export type OperationEnvelope = z.infer<typeof operationEnvelopeSchema>;
```

AC tests use one valid `create` envelope fixture (ids are UUIDv7 literals):

```ts
const validCreate = {
  operationId: "op-1", kind: "create", rootKind: "issue",
  rootId: "01900000-0000-7000-8000-000000000001", entityKind: "issue",
  entityId: "01900000-0000-7000-8000-000000000001",
  scopeKey: "team:01900000-0000-7000-8000-000000000002", patch: { title: "A" },
  actor: { kind: "member", id: "01900000-0000-7000-8000-000000000003" }, source: "app",
};
```

The `exit` fixture is `{ ...validCreate, kind: "exit", fromScopeKey: "ws" }`.

`superRefine` returns the same schema type and `ctx.addIssue` accepts `{ code: "custom", path, message }`
(zod 4.3.6 `node_modules/zod/v4/classic/schemas.d.ts:39`, `node_modules/zod/v4/core/api.d.ts:283`), so `OperationEnvelope` keeps
its object shape.

`parseScopeKey` rules: `"ws"` → `{ kind: "ws" }`; `"team:<id>"` and `"user:<id>"` need a
`<id>` that passes `isLogicalId`; anything else (empty, `"team:"`, `"team:abc"`, `"org:<uuid>"`,
uppercase hex, surrounding spaces) throws `ScopeKeyError`; its `message` is
`Invalid scope key: <value>` (the class above builds it) and `value` is the input unchanged.

| Edge case                                          | Expected behavior                                                                                                      |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `parseScopeKey("ws ")` (trailing space)            | throws `ScopeKeyError`                                                                                                 |
| UUIDv4 inside a team key                           | throws (the version nibble must be `7`)                                                                                |
| `kind: "exit"` without `fromScopeKey`              | `operationEnvelopeSchema.safeParse` fails with path `["fromScopeKey"]`                                                 |
| `operationId` empty, or longer than 200 characters | `safeParse` fails with path `["operationId"]`                                                                          |
| `operationId` `"<uuidv7>:3"` (server-derived)      | accepted                                                                                                               |
| `fromScopeKey` on a non-exit kind                  | allowed and ignored by readers                                                                                         |
| Two `newLogicalId()` calls in the same millisecond | different values, and the second sorts after the first as strings (uuidv7 guarantees monotonic order within a process) |

Decisions: primitives live in `@rumik/domain` rather than a new package (overview decision);
`uuidv7` rather than hand-rolled generation (the library guarantees monotonic order).

## Acceptance criteria

- [ ] **AC1** (mechanical) `@rumik/domain/scope` resolves from another workspace package: run from
      `packages/application`, `bun -e "import('@rumik/domain/scope').then(m=>console.log(typeof m.newLogicalId))"`
      prints `function`. After `bun run build --filter=@rumik/domain` the committed `packages/domain/package.json` has a
      `./scope` key in `exports`. The built file name is whatever tsdown writes (expected
      `dist/scope.mjs`); the criterion checks only the `exports` key, not the file name.
- [ ] **AC2** (judgment) `parseScopeKey` and `scopeKey.*` accept exactly the three valid forms and
      reject every row of the edge-case table — test `parseScopeKey rejects malformed keys` and
      `scopeKey builders round-trip through parseScopeKey` in `src/scope/__tests__/scope.test.ts`.
- [ ] **AC3** (judgment) `newLogicalId` returns values matching `LOGICAL_ID_PATTERN`, 1 000 calls are
      unique and sorted — test `newLogicalId is a monotonic UUIDv7`.
- [ ] **AC4** (judgment) `operationEnvelopeSchema` accepts a valid `create` and a valid `exit`, and
      rejects an `exit` without `fromScopeKey`, an empty `operationId` and one over 200 characters, and
      accepts `"<uuidv7>:3"` — test
      `operationEnvelopeSchema enforces exit and ids`.

## Verification

```sh
bun install
bun run --cwd packages/domain test
bun run build --filter=@rumik/domain
cd packages/application && bun -e "import('@rumik/domain/scope').then(m=>console.log(typeof m.newLogicalId))" && cd ../..   # AC1: prints "function"
bun run format
bun run verify
```

Commit `bun.lock` with the `uuidv7` dependency.

The test file is written first, so the first red is the unresolved `../index` import (the module
does not exist yet); after the change every command exits `0`.

## Stop and escalate if

- `uuidv7@1.2.1` does not export a function named `uuidv7`.
- Adding the `./scope` entry changes the output names of the existing tsdown entries.
