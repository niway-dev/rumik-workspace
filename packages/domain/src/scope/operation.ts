import { z } from "zod";
import { LOGICAL_ID_PATTERN } from "./ids";
import { scopeKeySchema } from "./scope-key";
import { actorSchema } from "./actor";

export const OPERATION_KINDS = ["create", "update", "archive", "exit", "enter", "pointer"] as const;
export const OPERATION_SOURCES = ["app", "cli", "mcp", "file", "system", "integration"] as const;
export type OperationKind = (typeof OPERATION_KINDS)[number];
export type OperationSource = (typeof OPERATION_SOURCES)[number];

// operationId is not a UUIDv7 check: clients mint UUIDv7, and server-derived ids such as
// `${operationId}:${seq}` are allowed too.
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
      ctx.addIssue({
        code: "custom",
        path: ["fromScopeKey"],
        message: "fromScopeKey is required for exit",
      });
    }
  });
export type OperationEnvelope = z.infer<typeof operationEnvelopeSchema>;
