import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import {
  actorValidator,
  changesetOpTypeValidator,
  changesetSourceValidator,
  changesetStatusValidator,
  joinStatusValidator,
  leaseValidator,
  memberStatusValidator,
  projectStateValidator,
  roleValidator,
  statusCategoryValidator,
  rootFields,
  teamRoleValidator,
} from "./lib/validators";

export default defineSchema({
  workspaces: defineTable({
    ...rootFields,
    name: v.string(),
    slug: v.string(),
    issuePrefix: v.string(),
    previousPrefixes: v.array(v.string()),
    timezone: v.string(),
    /** Branch name template (`{type}/{key}-{slug}` when absent); validated to hold `{key}` or `{KEY}`. */
    branchNameTemplate: v.optional(v.string()),
  })
    .index("by_logical_id", ["id"])
    .index("by_slug", ["slug"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  issueCounters: defineTable({
    workspaceId: v.string(),
    next: v.number(),
  }).index("by_ws", ["workspaceId"]),

  scopeSequences: defineTable({
    workspaceId: v.string(),
    scopeKey: v.string(),
    lastSeq: v.number(),
  }).index("by_ws_scope", ["workspaceId", "scopeKey"]),

  members: defineTable({
    ...rootFields,
    userId: v.string(),
    email: v.string(),
    role: roleValidator,
    status: memberStatusValidator,
    accessVersion: v.number(),
    displayName: v.string(),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_user", ["workspaceId", "userId"])
    .index("by_user", ["userId"])
    .index("by_ws_status", ["workspaceId", "status"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  teams: defineTable({
    ...rootFields,
    name: v.string(),
    key: v.string(),
    timezone: v.optional(v.string()),
    parentTeamId: v.optional(v.string()),
    defaultStatusId: v.optional(v.string()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_key", ["workspaceId", "key"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  teamMembers: defineTable({
    ...rootFields,
    teamId: v.string(),
    memberId: v.string(),
    role: teamRoleValidator,
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_team_member", ["workspaceId", "teamId", "memberId"])
    .index("by_ws_member", ["workspaceId", "memberId"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  teamJoinRequests: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    teamId: v.string(),
    memberId: v.string(),
    message: v.optional(v.string()),
    status: joinStatusValidator,
    decidedBy: v.optional(v.string()),
    createdAt: v.number(),
    decidedAt: v.optional(v.number()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_team_status", ["workspaceId", "teamId", "status"])
    .index("by_ws_member", ["workspaceId", "memberId"]),

  invitations: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    email: v.string(),
    role: roleValidator,
    teamIds: v.array(v.string()),
    tokenHash: v.string(),
    invitedBy: v.string(),
    expiresAt: v.number(),
    acceptedAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_logical_id", ["id"])
    .index("by_token_hash", ["tokenHash"])
    .index("by_ws_email", ["workspaceId", "email"]),

  statuses: defineTable({
    ...rootFields,
    teamId: v.string(),
    name: v.string(),
    category: statusCategoryValidator,
    position: v.number(),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_team", ["workspaceId", "teamId", "position"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  labels: defineTable({
    ...rootFields,
    name: v.string(),
    color: v.string(),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  projects: defineTable({
    ...rootFields,
    name: v.string(),
    state: projectStateValidator,
    leadMemberId: v.optional(v.string()),
    startDate: v.optional(v.string()),
    targetDate: v.optional(v.string()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  issues: defineTable({
    ...rootFields,
    number: v.number(),
    teamId: v.string(),
    title: v.string(),
    statusId: v.string(),
    priority: v.number(),
    labelIds: v.array(v.string()),
    assigneeMemberId: v.optional(v.string()),
    lease: v.optional(leaseValidator),
    projectId: v.optional(v.string()),
    sprintId: v.optional(v.string()),
    parentIssueId: v.optional(v.string()),
    estimate: v.optional(v.number()),
    startDate: v.optional(v.string()),
    dueDate: v.optional(v.string()),
    sortKey: v.string(),
    completedAt: v.optional(v.number()),
    canceledAt: v.optional(v.number()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_number", ["workspaceId", "number"])
    .index("by_ws_team_sort", ["workspaceId", "teamId", "sortKey"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  changesets: defineTable({
    ...rootFields,
    ownerMemberId: v.string(),
    name: v.string(),
    status: changesetStatusValidator,
    source: changesetSourceValidator,
    publishedAt: v.optional(v.number()),
    opCount: v.number(),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_owner_status", ["workspaceId", "ownerMemberId", "status"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  changesetOps: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    scopeKey: v.string(),
    changesetId: v.string(),
    seq: v.number(),
    opType: changesetOpTypeValidator,
    targetKind: v.literal("issue"),
    targetId: v.string(),
    targetScopeKey: v.string(),
    baseRev: v.optional(v.number()),
    unknownBase: v.optional(v.literal(true)),
    patch: v.any(),
    createdAt: v.number(),
  })
    .index("by_logical_id", ["id"])
    .index("by_changeset_seq", ["changesetId", "seq"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  // Children of an issue root: no `scopeKey` of their own, they inherit the root's (policy `child`).
  bodies: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    rootKind: v.literal("issue"),
    rootId: v.string(),
    /** The `baseRev` counter: 1 after the first save, +1 per save. */
    rev: v.number(),
    /** The `seq` of the last save's pointer operation. */
    headRev: v.number(),
    schemaVersion: v.literal(1),
    /** A ProseMirror JSON document (`type: "doc"`). */
    /** The ProseMirror document as JSON text: a stored Convex document nests at most 16 levels. */
    contentJson: v.string(),
    updatedAt: v.number(),
    updatedBy: actorValidator,
  })
    .index("by_logical_id", ["id"])
    .index("by_root", ["rootId"]),

  comments: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    rootKind: v.literal("issue"),
    rootId: v.string(),
    parentCommentId: v.optional(v.string()),
    /** Markdown; `""` once deleted. */
    body: v.string(),
    author: actorValidator,
    createdAt: v.number(),
    editedAt: v.optional(v.number()),
    deletedAt: v.optional(v.number()),
  })
    .index("by_logical_id", ["id"])
    .index("by_root_created", ["rootId", "createdAt"]),

  externalIdentities: defineTable({
    ...rootFields,
    memberId: v.string(),
    provider: v.string(),
    externalUserId: v.string(),
    login: v.string(),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_member", ["workspaceId", "memberId"])
    .index("by_provider_external", ["provider", "externalUserId"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  operations: defineTable({
    workspaceId: v.string(),
    operationId: v.string(),
    scopeKey: v.string(),
    seq: v.number(),
    kind: v.string(),
    fromScopeKey: v.optional(v.string()),
    rootKind: v.string(),
    rootId: v.string(),
    rootRev: v.optional(v.number()),
    entityKind: v.string(),
    entityId: v.string(),
    patch: v.any(),
    actor: actorValidator,
    onBehalfOf: v.optional(actorValidator),
    source: v.string(),
    ruleId: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_operation_id", ["operationId"])
    .index("by_ws_scope_seq", ["workspaceId", "scopeKey", "seq"])
    .index("by_ws_root", ["workspaceId", "rootId"]),
});
