import { customMutation, customQuery } from "convex-helpers/server/customFunctions";
import { v } from "convex/values";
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

/**
 * ctx `{ access, db (wrapped reader), sys: { db } }` of the agent behind the key.
 * Wraps the handler's return value in {@link AgentReadEnvelope} for `lib/agentRoutes.ts`.
 */
export const agentQuery: typeof rawAgentQuery = ((config: any) => {
  const fn = rawAgentQuery(
    typeof config === "function"
      ? async (ctx: any, args: any) => {
          const data = await config(ctx, args);
          const lastUsedAt = ctx.access.agentKey?.lastUsedAt;
          return {
            data,
            _agentMeta: {
              ws: ctx.access.workspaceId,
              ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
            },
          } satisfies AgentReadEnvelope;
        }
      : {
          ...config,
          handler: async (ctx: any, args: any) => {
            const data = await config.handler(ctx, args);
            const lastUsedAt = ctx.access.agentKey?.lastUsedAt;
            return {
              data,
              _agentMeta: {
                ws: ctx.access.workspaceId,
                ...(lastUsedAt === undefined ? {} : { lastUsedAt }),
              },
            } satisfies AgentReadEnvelope;
          },
        },
  );
  return Object.assign(fn, { __rumikGuard: "agent" as const });
}) as typeof rawAgentQuery;

/** ctx `{ access, db (wrapped writer), sys: Sys }` of the agent behind the key. */
export const agentMutation = markGuard(rawAgentMutation, "agent");
