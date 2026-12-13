import { customMutation, customQuery } from "convex-helpers/server/customFunctions";
import { v } from "convex/values";
import { internalMutation, internalQuery } from "../_generated/server";
import { buildAgentCtx, markGuard } from "./guard";

// The agent counterparts of `guardedQuery` and `guardedMutation`. Internal functions: the HTTP
// action behind `/agent/v1/*` calls them with the hash of the bearer key, never a client. They never
// read `ctx.auth`; the key hash is the whole credential.
const agentArgs = {
  keyHash: v.string(),
  source: v.optional(v.union(v.literal("cli"), v.literal("mcp"))),
};

const rawAgentQuery = customQuery(internalQuery, {
  args: agentArgs,
  input: async (ctx, { keyHash, source }) => ({
    ctx: await buildAgentCtx(ctx, keyHash, source),
    args: {},
  }),
});
const rawAgentMutation = customMutation(internalMutation, {
  args: agentArgs,
  input: async (ctx, { keyHash, source }) => ({
    ctx: await buildAgentCtx(ctx, keyHash, source),
    args: {},
  }),
});

/** ctx `{ access, db (wrapped reader), sys: { db } }` of the agent behind the key. */
export const agentQuery = markGuard(rawAgentQuery, "agent");
/** ctx `{ access, db (wrapped writer), sys: Sys }` of the agent behind the key. */
export const agentMutation = markGuard(rawAgentMutation, "agent");
