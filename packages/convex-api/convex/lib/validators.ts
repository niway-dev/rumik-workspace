import { v, type Infer } from "convex/values";
import type { Actor } from "@rumik/domain/scope";
import {
  AUDIT_ACTIONS,
  AUDIT_ACTOR_KINDS,
  AUDIT_OUTCOMES,
  AUDIT_TARGET_KINDS,
} from "@rumik/domain/audit";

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

const literalUnion = <T extends string>(values: readonly T[]) =>
  v.union(v.literal(values[0]!), ...values.slice(1).map((value) => v.literal(value)));

export const auditActionValidator = literalUnion(AUDIT_ACTIONS);
export const auditActorValidator = v.object({
  kind: literalUnion(AUDIT_ACTOR_KINDS),
  id: v.string(),
});
export const auditOutcomeValidator = literalUnion(AUDIT_OUTCOMES);
export const auditTargetValidator = v.object({
  kind: literalUnion(AUDIT_TARGET_KINDS),
  id: v.string(),
});

export const roleValidator = v.union(v.literal("owner"), v.literal("admin"), v.literal("member"));
export const memberStatusValidator = v.union(
  v.literal("active"),
  v.literal("suspended"),
  v.literal("removed"),
);
export const teamRoleValidator = v.union(v.literal("lead"), v.literal("member"));
/** Where a closed sprint's unfinished issues go: the next open sprint, or no sprint. */
export const carryToValidator = v.union(v.literal("next"), v.literal("none"));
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
export const docStatusValidator = v.union(
  v.literal("draft"),
  v.literal("in_review"),
  v.literal("published"),
  v.literal("deprecated"),
);
export const docGrantRoleValidator = v.union(v.literal("view"), v.literal("edit"));
export const DOC_REMOVAL_REASONS = ["unshared", "archived", "deleted", "moved"] as const;
export type DocRemovalReason = (typeof DOC_REMOVAL_REASONS)[number];
export const docRemovalValidator = v.object({
  title: v.string(),
  reason: literalUnion(DOC_REMOVAL_REASONS),
  teamName: v.optional(v.string()),
  /** The removed document, server-only so a document purge can find and scrub the entry. */
  docId: v.optional(v.string()),
});
export type DocRemoval = Infer<typeof docRemovalValidator>;

/** The shape clients and agents see: the removed document id never leaves the server. */
export type PublicDocRemoval = Omit<DocRemoval, "docId">;
export function publicDocRemoval(docRemoval: DocRemoval): PublicDocRemoval {
  const { docId: _docId, ...visible } = docRemoval;
  return visible;
}
export const auditMetadataValidator = v.object({
  memberId: v.optional(v.string()),
  teamId: v.optional(v.string()),
  teamIds: v.optional(v.array(v.string())),
  invitationId: v.optional(v.string()),
  agentId: v.optional(v.string()),
  keyId: v.optional(v.string()),
  docId: v.optional(v.string()),
  granteeTeamId: v.optional(v.string()),
  repoLinkId: v.optional(v.string()),
  repoExternalId: v.optional(v.string()),
  ruleId: v.optional(v.string()),
  installationId: v.optional(v.string()),
  roleBefore: v.optional(roleValidator),
  roleAfter: v.optional(roleValidator),
  teamRoleBefore: v.optional(teamRoleValidator),
  teamRoleAfter: v.optional(teamRoleValidator),
  grantRoleBefore: v.optional(docGrantRoleValidator),
  grantRoleAfter: v.optional(docGrantRoleValidator),
  scopeKeys: v.optional(v.array(v.string())),
  keyScopes: v.optional(v.array(v.string())),
  personalScope: v.optional(v.boolean()),
  count: v.optional(v.number()),
});
export const notificationKindValidator = v.union(
  v.literal("assigned"),
  v.literal("mentioned"),
  v.literal("commented"),
  v.literal("status_changed"),
  v.literal("agent_lease"),
);
export const notificationBucketValidator = v.union(v.literal("waiting"), v.literal("subscribed"));
/** The roots a body, a comment or a changeset op can hang off. */
export const rootKindValidator = v.union(v.literal("issue"), v.literal("doc"));
export const agentStatusValidator = v.union(v.literal("active"), v.literal("archived"));
/** What an agent key may do; a call needs the scope of the route it hits. */
/** The tool an issue or a person was imported from. */
export const importSourceValidator = v.literal("linear");

export const agentKeyScopeValidator = v.union(
  v.literal("read"),
  v.literal("drafts:write"),
  v.literal("publish"),
  v.literal("lease"),
  v.literal("workflow:write"),
  v.literal("structure:write"),
  v.literal("people:import"),
);
/**
 * The public part of an issue lease: who holds it and until when. `agentName` is a snapshot (team
 * readers cannot read the agent row in the delegator's `user:` scope). The token hash and the
 * expiry job id live beside it on the row and never reach a client.
 */
export const leaseHolderValidator = v.object({
  agentId: v.string(),
  agentName: v.string(),
  onBehalfOfMemberId: v.string(),
  claimedAt: v.number(),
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
