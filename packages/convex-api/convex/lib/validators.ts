import { v, type Infer } from "convex/values";
import type { Actor } from "@rumik/domain/scope";

// Mirrors `Actor` in `@rumik/domain/scope`; Convex cannot express the `team:${string}` template
// type, so scope keys are plain strings. Today only `appendOperation` checks them with
// `parseScopeKey`; no insert path through `ctx.db` does.
export const actorValidator = v.union(
  v.object({ kind: v.literal("member"), id: v.string() }),
  v.object({ kind: v.literal("agent"), id: v.string() }),
  v.object({ kind: v.literal("integration"), id: v.literal("github") }),
  v.object({ kind: v.literal("system"), id: v.literal("system") }),
);

export const scopeKeyValidator = v.string();

export const roleValidator = v.union(v.literal("owner"), v.literal("admin"), v.literal("member"));
export const memberStatusValidator = v.union(
  v.literal("active"),
  v.literal("suspended"),
  v.literal("removed"),
);
export const teamRoleValidator = v.union(v.literal("lead"), v.literal("member"));
export const joinStatusValidator = v.union(
  v.literal("pending"),
  v.literal("approved"),
  v.literal("declined"),
);

export const statusCategoryValidator = v.union(
  v.literal("backlog"),
  v.literal("unstarted"),
  v.literal("started"),
  v.literal("review"),
  v.literal("completed"),
  v.literal("canceled"),
);
export const projectStateValidator = v.union(
  v.literal("planned"),
  v.literal("started"),
  v.literal("paused"),
  v.literal("completed"),
  v.literal("canceled"),
);
export const changesetStatusValidator = v.union(
  v.literal("open"),
  v.literal("published"),
  v.literal("discarded"),
);
/** The sources a client may name; `system` is never accepted for a changeset. */
export const changesetSourceValidator = v.union(
  v.literal("app"),
  v.literal("cli"),
  v.literal("mcp"),
  v.literal("file"),
);
export const changesetOpTypeValidator = v.union(
  v.literal("create"),
  v.literal("update"),
  v.literal("archive"),
);
export const leaseValidator = v.object({
  agentId: v.string(),
  tokenHash: v.string(),
  expiresAt: v.number(),
  runUrl: v.optional(v.string()),
});

/** The fields every synced root row carries (overview, "Root fields"). */
export const rootFields = {
  id: v.string(),
  workspaceId: v.string(),
  scopeKey: scopeKeyValidator,
  rev: v.number(),
  createdAt: v.number(),
  updatedAt: v.number(),
  archivedAt: v.optional(v.number()),
  createdBy: actorValidator,
};

type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : never) : never;
type Assert<T extends true> = T;
/** Exported so a drift between the domain `Actor` and `actorValidator` fails `check-types`. */
export type ActorMatchesDomain = Assert<Equal<Actor, Infer<typeof actorValidator>>>;
