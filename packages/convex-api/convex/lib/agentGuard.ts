import { customMutation, customQuery, type CustomCtx } from "convex-helpers/server/customFunctions";
import type { Expand } from "convex-helpers";
import type { RegisteredQuery } from "convex/server";
import { v, type ObjectType, type PropertyValidators } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import { buildAgentCtx, markGuard } from "./guard";
import { emitMeterTag } from "./metering";

/**
 * Internal metadata attached to `agentQuery` results so `lib/agentRoutes.ts` can attribute the
 * wrapping `httpAction` to `ws` and skip invoking `internal.agentAuth.touchKey` when `lastUsedAt`
 * is still fresh — with zero extra database reads. `agentRoutes.ts` strips `_agentMeta` before
 * returning the HTTP response.
 */
export type AgentReadMeta = {
  ws: string;
  lastUsedAt?: number;
};

export type AgentReadEnvelope<T = unknown> = {
  data: T;
  _agentMeta: AgentReadMeta;
};

// The agent counterparts of `guardedQuery` and `guardedMutation`. Internal functions: the HTTP
// action behind `/agent/v1/*` calls them with the hash of the bearer key, never a client. They never
// read `ctx.auth`; the key hash is the whole credential.
const agentArgs = {
  keyHash: v.string(),
  source: v.optional(v.union(v.literal("cli"), v.literal("mcp"))),
};

const rawAgentQuery = customQuery(internalQuery, {
  args: agentArgs,
  input: async (ctx, { keyHash, source }) => {
    const guarded = await buildAgentCtx(ctx, keyHash, source);
    emitMeterTag({ ws: guarded.access.workspaceId, act: "agent", op: "read" });
    return { ctx: guarded, args: {} };
  },
});
const rawAgentMutation = customMutation(internalMutation, {
  args: agentArgs,
  input: async (ctx, { keyHash, source }) => {
    const guarded = await buildAgentCtx(ctx, keyHash, source);
    emitMeterTag({ ws: guarded.access.workspaceId, act: "agent", op: "write" });
    return { ctx: guarded, args: {} };
  },
});

/** The ctx an `agentQuery` handler receives: `{ access, db (wrapped reader), sys: { db } }`. */
export type AgentReadCtx = CustomCtx<typeof rawAgentQuery>;

/**
 * The one place the `{ data, _agentMeta }` envelope is built, so no read handler can skip it.
 * `lastUsedAt` is read from the already-resolved key (`ctx.access.agentKey`): no extra database read.
 */
function toReadEnvelope<T>(ctx: AgentReadCtx, data: T): AgentReadEnvelope<T> {
  const lastUsedAt = ctx.access.agentKey?.lastUsedAt;
  return {
    data,
    _agentMeta: {
      ws: ctx.access.workspaceId,
      ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
    },
  };
}

/**
 * The type of {@link agentQuery}: a handler returning `T` registers a function returning
 * {@link AgentReadEnvelope}`<T>`, so `lib/agentRoutes.ts` can type its read routes against the
 * envelope and the compiler rejects a read handler that is not built by `agentQuery`.
 */
export type AgentQueryBuilder = <Args extends PropertyValidators, Result>(config: {
  args: Args;
  handler: (ctx: AgentReadCtx, args: ObjectType<Args>) => Promise<Result> | Result;
}) => RegisteredQuery<
  "internal",
  Expand<ObjectType<Args> & ObjectType<typeof agentArgs>>,
  Promise<AgentReadEnvelope<Awaited<Result>>>
>;

/**
 * ctx `{ access, db (wrapped reader), sys: { db } }` of the agent behind the key. The result is
 * wrapped in {@link AgentReadEnvelope} for `lib/agentRoutes.ts`, which strips `_agentMeta` before
 * the HTTP response; that route is the only caller of an agent read.
 */
export const agentQuery: AgentQueryBuilder = (config) => {
  // The raw builder's own generics cannot express the wrapped return type, so the cast is here,
  // once, and the exported `AgentQueryBuilder` type carries the honest signature.
  const registered = rawAgentQuery({
    args: config.args,
    handler: async (ctx: AgentReadCtx, args: ObjectType<typeof config.args>) =>
      toReadEnvelope(ctx, await config.handler(ctx, args)),
  } as never);
  return Object.assign(registered, { __rumikGuard: "agent" as const }) as never;
};

/** ctx `{ access, db (wrapped writer), sys: Sys }` of the agent behind the key. */
export const agentMutation = markGuard(rawAgentMutation, "agent");
