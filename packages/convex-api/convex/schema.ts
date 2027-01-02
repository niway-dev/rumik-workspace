import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { rateLimitTables } from "convex-helpers/server/rateLimit";
import {
  actorValidator,
  importSourceValidator,
  auditActionValidator,
  auditActorValidator,
  auditMetadataValidator,
  auditOutcomeValidator,
  auditTargetValidator,
  agentKeyScopeValidator,
  agentStatusValidator,
  changesetOpTypeValidator,
  docGrantRoleValidator,
  docRemovalValidator,
  docStatusValidator,
  rootKindValidator,
  changesetSourceValidator,
  changesetStatusValidator,
  joinStatusValidator,
  carryToValidator,
  leaseHolderValidator,
  memberStatusValidator,
  notificationBucketValidator,
  notificationKindValidator,
  projectStateValidator,
  roleValidator,
  statusCategoryValidator,
  rootFields,
  teamRoleValidator,
} from "./lib/validators";

export default defineSchema({
  // `rateLimits`: owned by convex-helpers, serverOnly in `lib/policy.ts`; the limits are in `lib/rateLimits.ts`.
  ...rateLimitTables,

  workspaces: defineTable({
    ...rootFields,
    name: v.string(),
    slug: v.string(),
    issuePrefix: v.string(),
    previousPrefixes: v.array(v.string()),
    timezone: v.string(),
    /** Branch name template (`{type}/{key}-{slug}` when absent); validated to hold `{key}` or `{KEY}`. */
    branchNameTemplate: v.optional(v.string()),
    /** Optional plain text, at most 500 characters, rendered as text and never as Markdown or HTML. */
    description: v.optional(v.string()),
    /** Set from a deletion request on: see docs/features/data-export-and-deletion.md. */
    deletion: v.optional(
      v.object({
        requestedAt: v.number(),
        purgeAfter: v.number(),
        purgingAt: v.optional(v.number()),
        purgeJobId: v.optional(v.id("_scheduled_functions")),
      }),
    ),
  })
    .index("by_logical_id", ["id"])
    .index("by_slug", ["slug"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"])
    .index("by_purge_after", ["deletion.purgeAfter"]),

  issueCounters: defineTable({
    workspaceId: v.string(),
    next: v.number(),
  }).index("by_ws", ["workspaceId"]),

  // Allocates the immutable workspace-wide `DOC-N` numbers; serverOnly, created on first use.
  docCounters: defineTable({
    workspaceId: v.string(),
    next: v.number(),
  }).index("by_ws", ["workspaceId"]),

  scopeSequences: defineTable({
    workspaceId: v.string(),
    scopeKey: v.string(),
    lastSeq: v.number(),
  }).index("by_ws_scope", ["workspaceId", "scopeKey"]),

  /**
   * Server-only. Which Rumik row a Linear object became, so the one-shot Linear importer
   * (`linearImport.ts`) never creates the same object twice. Not part of the sync feed.
   */
  linearImportMap: defineTable({
    workspaceId: v.string(),
    kind: v.string(),
    linearId: v.string(),
    rumikId: v.string(),
    createdAt: v.number(),
  }).index("by_ws_kind_linear", ["workspaceId", "kind", "linearId"]),

  // serverOnly, never synced: what an import kept about an issue it created, and the people of the
  // source tool who are not matched yet. See docs/features/linear-importer.md.
  importedIssues: defineTable({
    workspaceId: v.string(),
    /** The issue's current team: `moveIssue` rewrites it. */
    teamId: v.string(),
    issueId: v.string(),
    source: importSourceValidator,
    externalId: v.string(),
    identifier: v.string(),
    url: v.string(),
    originalCreatedAt: v.number(),
    /** `importedPeople.id`, while a person is linked. */
    personId: v.optional(v.string()),
  })
    .index("by_ws_issue", ["workspaceId", "issueId"])
    .index("by_ws_team_person", ["workspaceId", "teamId", "personId"])
    .index("by_ws_person", ["workspaceId", "personId"]),

  importedPeople: defineTable({
    workspaceId: v.string(),
    id: v.string(),
    source: importSourceValidator,
    externalId: v.string(),
    name: v.string(),
    /** Lowercase. Personal data: no agent response, feed row, log line or workspace export. */
    email: v.string(),
    /** The version of the consent notice the key's owner accepted. */
    noticeVersion: v.string(),
    actor: actorValidator,
    onBehalfOf: actorValidator,
    createdAt: v.number(),
    expiresAt: v.number(),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_source_external", ["workspaceId", "source", "externalId"])
    .index("by_email", ["email"])
    .index("by_expires", ["expiresAt"]),

  members: defineTable({
    ...rootFields,
    userId: v.string(),
    email: v.string(),
    role: roleValidator,
    status: memberStatusValidator,
    accessVersion: v.number(),
    displayName: v.string(),
    // See docs/features/workspace-and-teams.md
    username: v.optional(v.string()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_user", ["workspaceId", "userId"])
    .index("by_ws_username", ["workspaceId", "username"])
    .index("by_user", ["userId"])
    // Operator lookups of a redeemed allowlist email (`signupAllowlist:getAllowlistStatus`); `email` is stored lowercase.
    .index("by_email", ["email"])
    .index("by_ws_status", ["workspaceId", "status"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  teams: defineTable({
    ...rootFields,
    name: v.string(),
    key: v.string(),
    timezone: v.optional(v.string()),
    parentTeamId: v.optional(v.string()),
    defaultStatusId: v.optional(v.string()),
    /** Optional plain text, at most 500 characters, rendered as text and never as Markdown or HTML. */
    description: v.optional(v.string()),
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
    .index("by_ws_email", ["workspaceId", "email"])
    .index("by_ws_accepted_revoked", ["workspaceId", "acceptedAt", "revokedAt"])
    // The sign-up gate asks "does this email hold a live invitation anywhere?" (`email` is stored lowercase).
    .index("by_email", ["email"]),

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
    /** A `PROJECT_ICON_IDS` id. Absent: the cube. */
    icon: v.optional(v.string()),
    /** `#rrggbb`. Absent: clients compute one from the id. */
    color: v.optional(v.string()),
    leadMemberId: v.optional(v.string()),
    startDate: v.optional(v.string()),
    targetDate: v.optional(v.string()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  /**
   * A time box of one team (scope `team:<id>`). `startsOn` and `endsOn` are civil dates in the
   * team's zone, inclusive; sprints of one team never overlap. `closingAt` marks a rollover under
   * way (its target is `rolloverToSprintId`, fixed when it starts) and `closedAt` that it finished.
   * `carryTo` is the policy of a manual close, stored with the `closing` mark and never changed
   * after it: absent (a close by the hourly job, or a row from before) means `"next"`.
   */
  sprints: defineTable({
    ...rootFields,
    teamId: v.string(),
    /** Per team, 1, 2, 3...; assigned by the server and never reused. */
    number: v.number(),
    name: v.optional(v.string()),
    startsOn: v.string(),
    endsOn: v.string(),
    closingAt: v.optional(v.number()),
    closedAt: v.optional(v.number()),
    rolloverToSprintId: v.optional(v.string()),
    carryTo: v.optional(carryToValidator),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"])
    .index("by_ws_team", ["workspaceId", "teamId", "startsOn"])
    .index("by_open_end", ["archivedAt", "closedAt", "endsOn"]),

  issues: defineTable({
    ...rootFields,
    number: v.number(),
    teamId: v.string(),
    title: v.string(),
    statusId: v.string(),
    priority: v.number(),
    labelIds: v.array(v.string()),
    assigneeMemberId: v.optional(v.string()),
    projectId: v.optional(v.string()),
    sprintId: v.optional(v.string()),
    parentIssueId: v.optional(v.string()),
    estimate: v.optional(v.number()),
    startDate: v.optional(v.string()),
    dueDate: v.optional(v.string()),
    sortKey: v.string(),
    /** The actor of the last change to this row; absent on rows never changed since it shipped. */
    updatedBy: v.optional(actorValidator),
    /** Server time of the last Take that assigned the issue; cleared by any other assignee change. */
    takenAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    canceledAt: v.optional(v.number()),
    /** The document that specifies this issue; the doc outlives the issue (`docs/features/docs-bank.md`). */
    specDocId: v.optional(v.string()),
    /** Other documents linked to this issue, in the order added; at most 20, never the spec (`docs/features/issues.md`). */
    docIds: v.optional(v.array(v.string())),
    /** Set while the issue is in the Trash; `archivedAt` is then set too. */
    deletedAt: v.optional(v.number()),
    /**
     * Set once a purge started: the row has left every replica and can no longer be restored
     * (`trashRetention.ts`).
     */
    purgingAt: v.optional(v.number()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_number", ["workspaceId", "number"])
    .index("by_deleted", ["deletedAt"])
    .index("by_purging", ["purgingAt"])
    .index("by_ws_parent", ["workspaceId", "parentIssueId"])
    .index("by_ws_team_sort", ["workspaceId", "teamId", "sortKey"])
    // Live rows in `(sortKey, id)` order: `archivedAt` absent is an index value of its own.
    .index("by_ws_team_archived_sort_id", ["workspaceId", "teamId", "archivedAt", "sortKey", "id"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"])
    .index("by_ws_spec_doc", ["workspaceId", "specDocId"])
    .index("by_ws_sprint", ["workspaceId", "sprintId"]),

  // A folder of the docs bank, in a `ws`, `team:` or `user:` scope. Docs are always leaves of a
  // folder (or of the scope root), never the other way round.
  docFolders: defineTable({
    ...rootFields,
    /** Same workspace and scope as this folder; absent for a folder at the scope root. */
    parentFolderId: v.optional(v.string()),
    /** 1 to 80 characters, NFC; see `lib/docNames.ts`. */
    name: v.string(),
    nameLower: v.string(),
    sortKey: v.string(),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"])
    .index("by_ws_scope_parent_name", ["workspaceId", "scopeKey", "parentFolderId", "nameLower"]),

  // A document: a leaf of a folder. Its body is a `bodies` row (`rootKind: "doc"`).
  docs: defineTable({
    ...rootFields,
    /** The immutable workspace-wide `DOC-N` number (`docCounters`). */
    number: v.number(),
    folderId: v.optional(v.string()),
    title: v.string(),
    slug: v.string(),
    icon: v.optional(v.string()),
    status: docStatusValidator,
    ownerMemberId: v.string(),
    tags: v.array(v.string()),
    /**
     * The `#tags` of the saved body (comparison keys, first appearance first), projected by every
     * body save and OT materialization so a document that is not open can still be filtered by
     * them. Separate from the manual `tags`, which nothing here writes. Absent on a row never
     * saved since the projection existed: read it as no inline tags.
     */
    inlineTags: v.optional(v.array(v.string())),
    publishedAt: v.optional(v.number()),
    /** Set while the doc is in the Trash; `archivedAt` is then set too. */
    deletedAt: v.optional(v.number()),
    /** Set once a purge started: no longer synced or restorable (`trashRetention.ts`). */
    purgingAt: v.optional(v.number()),
    /**
     * `publish`: each member's edits wait in their own draft until they publish. Absent is live
     * editing. Unrelated to `status: "published"` and to `publishDoc`.
     */
    editMode: v.optional(v.literal("publish")),
    /** Bumped on `Publish` or an OT reset; the OT component key is `${id}:${otEpoch}`. */
    otEpoch: v.number(),
    /** Server-owned handover state (layer 7.4); `materializeJobId` never leaves the server. */
    otSession: v.optional(
      v.object({
        epoch: v.number(),
        baseBodyRev: v.number(),
        activeUntil: v.number(),
        /** The component version `bodies.contentJson` was last materialized from (1 = the seed). */
        materializedVersion: v.number(),
        /** The member whose enter or heartbeat last extended the session: the author of its revisions. */
        lastEditorId: v.string(),
        materializeJobId: v.optional(v.id("_scheduled_functions")),
        /** Set when the live OT document exceeds `MAX_BODY_BYTES_OT` and cannot be written to `bodies`. */
        oversized: v.optional(v.literal(true)),
      }),
    ),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_number", ["workspaceId", "number"])
    .index("by_deleted", ["deletedAt"])
    .index("by_purging", ["purgingAt"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"])
    .index("by_ws_scope_folder", ["workspaceId", "scopeKey", "folderId"])
    .index("by_ws_scope_archived_number", ["workspaceId", "scopeKey", "archivedAt", "number"])
    // The drafts one actor created: all an agent key without `personalScope` may read there.
    .index("by_ws_scope_creator_archived_number", [
      "workspaceId",
      "scopeKey",
      "createdBy.id",
      "archivedAt",
      "number",
    ])
    .index("by_ws_scope_folder_archived_number", [
      "workspaceId",
      "scopeKey",
      "folderId",
      "archivedAt",
      "number",
    ]),

  // Children of a doc (policy `child`): revision metadata and payload are split so a history list
  // reads metadata only.
  docRevisions: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    rootKind: v.literal("doc"),
    rootId: v.string(),
    epoch: v.number(),
    rev: v.number(),
    bodyRev: v.number(),
    contentHash: v.string(),
    author: actorValidator,
    changesetId: v.optional(v.string()),
    source: v.union(
      v.literal("save"),
      v.literal("publish"),
      v.literal("ot_snapshot"),
      v.literal("agent"),
      v.literal("mirror"),
    ),
    createdAt: v.number(),
  })
    .index("by_logical_id", ["id"])
    .index("by_root_epoch_rev", ["rootId", "epoch", "rev"])
    .index("by_root_body_rev", ["rootId", "bodyRev"])
    .index("by_workspace", ["workspaceId"]),

  docRevisionBodies: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    rootKind: v.literal("doc"),
    rootId: v.string(),
    revisionId: v.string(),
    /** ProseMirror JSON text, at most `MAX_BODY_BYTES`. */
    contentJson: v.string(),
  })
    .index("by_logical_id", ["id"])
    .index("by_revision", ["revisionId"])
    .index("by_root", ["rootId"])
    .index("by_workspace", ["workspaceId"]),

  // See docs/features/docs-bank.md, "Undo publish".
  docPublishUndos: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    scopeKey: v.string(),
    docId: v.string(),
    draftBodyRev: v.number(),
    draftFolderId: v.optional(v.string()),
    draftPublishedAt: v.optional(v.number()),
    touchedAt: v.optional(v.number()),
    expiresAt: v.number(),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_doc", ["workspaceId", "docId"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  // Safety copies of a member's own draft of a doc, in their `user:` scope; never synced. A
  // `checkpoint` is an earlier text (its payload in `docDraftVersionBodies`); a `discarded` row marks
  // a draft the owner threw away and points at its `changesetOps` row instead of copying it.
  docDraftVersions: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    scopeKey: v.string(),
    changesetId: v.string(),
    docId: v.string(),
    kind: v.union(v.literal("checkpoint"), v.literal("discarded")),
    /** `discarded` rows: the `changesetOps` row that holds the text. */
    opId: v.optional(v.string()),
    /** `checkpoint` rows. */
    contentHash: v.optional(v.string()),
    /** When the draft held this text. */
    savedAt: v.number(),
    /** When the row was written: for a `discarded` row, when the draft was closed. */
    createdAt: v.number(),
  })
    .index("by_logical_id", ["id"])
    .index("by_changeset_kind", ["changesetId", "kind", "createdAt"])
    .index("by_doc_scope", ["docId", "scopeKey", "savedAt"])
    .index("by_workspace", ["workspaceId"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  docDraftVersionBodies: defineTable({
    workspaceId: v.string(),
    scopeKey: v.string(),
    versionId: v.string(),
    /** ProseMirror JSON text, as the draft held it. */
    contentJson: v.string(),
  })
    .index("by_version", ["versionId"])
    .index("by_workspace", ["workspaceId"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  // The wiki links of a doc's body, rebuilt on every body save. A ghost has no `targetId`.
  docLinks: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    rootKind: v.literal("doc"),
    rootId: v.string(),
    targetKind: v.union(v.literal("issue"), v.literal("doc"), v.literal("ghost")),
    targetId: v.optional(v.string()),
    targetKey: v.string(),
    label: v.optional(v.string()),
  })
    .index("by_root", ["rootId"])
    .index("by_ws_target", ["workspaceId", "targetId"]),

  // One row per (workspace, doc, grantee team). `scopeKey` is `team:<granteeTeamId>`, so the shell
  // rides the grantee's warm feed; the doc and its body are read online only.
  docGrants: defineTable({
    ...rootFields,
    docId: v.string(),
    sourceTeamId: v.string(),
    sourceScopeKey: v.string(),
    granteeTeamId: v.string(),
    role: docGrantRoleValidator,
    grantedByMemberId: v.string(),
    docNumber: v.number(),
    docTitle: v.string(),
    docSlug: v.string(),
    docStatus: v.string(),
    docIcon: v.optional(v.string()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"])
    .index("by_ws_doc_grantee", ["workspaceId", "docId", "granteeTeamId"])
    .index("by_ws_doc", ["workspaceId", "docId"])
    .index("by_ws_scope_archived_docNumber", ["workspaceId", "scopeKey", "archivedAt", "docNumber"])
    .index("by_ws_scope_source_archived_docNumber", [
      "workspaceId",
      "scopeKey",
      "sourceScopeKey",
      "archivedAt",
      "docNumber",
    ]),

  // Scope `user:<delegatingMemberId>`; not synced in layer 8a (no root kind), so the feed never
  // carries it. Only the delegator reads it (`rule` in `lib/policy.ts`).
  agents: defineTable({
    ...rootFields,
    delegatingMemberId: v.string(),
    name: v.string(),
    status: agentStatusValidator,
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_member", ["workspaceId", "delegatingMemberId"])
    .index("by_ws_name", ["workspaceId", "name"]),

  // serverOnly and never synced: the plaintext key is shown once at mint and never stored.
  agentKeys: defineTable({
    workspaceId: v.string(),
    id: v.string(),
    agentId: v.string(),
    /** SHA-256 hex of the key; the only form of it the database holds. */
    keyHash: v.string(),
    /** Display prefix: `rmk_` plus 8 characters. */
    keyPrefix: v.string(),
    label: v.optional(v.string()),
    scopes: v.array(agentKeyScopeValidator),
    /** Cuts the delegator's teams down to this subset; absent means all of them. */
    teamIds: v.optional(v.array(v.string())),
    /** Read-only: also read the delegator's other drafts in their `user:` scope. */
    personalScope: v.boolean(),
    /** With `people:import`: the version of the consent notice the minting member saw. */
    peopleNoticeVersion: v.optional(v.string()),
    createdAt: v.number(),
    expiresAt: v.optional(v.number()),
    revokedAt: v.optional(v.number()),
    lastUsedAt: v.optional(v.number()),
  })
    .index("by_key_hash", ["keyHash"])
    .index("by_logical_id", ["id"])
    .index("by_ws_agent", ["workspaceId", "agentId"]),

  // One row per issue, created on the first claim, in the issue's team scope. A sibling root, so a
  // heartbeat bumps this row's `rev` and never the issue's.
  issueLeases: defineTable({
    ...rootFields,
    issueId: v.string(),
    holder: v.optional(leaseHolderValidator),
    /** Server-only (stripped by `toLogicalRow`): SHA-256 hex of the caller's lease token. */
    tokenHash: v.optional(v.string()),
    /** Server-only (stripped by `toLogicalRow`): the scheduled job that expires the holder. */
    expireJobId: v.optional(v.id("_scheduled_functions")),
  })
    .index("by_logical_id", ["id"])
    .index("by_issue", ["workspaceId", "issueId"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  changesets: defineTable({
    ...rootFields,
    ownerMemberId: v.string(),
    name: v.string(),
    status: changesetStatusValidator,
    source: changesetSourceValidator,
    publishedAt: v.optional(v.number()),
    opCount: v.number(),
    /** When the cleanup (`draftRetention.ts`) finished deleting what this closed draft held. */
    detailPrunedAt: v.optional(v.number()),
    /** The ops of a published changeset the cleanup deleted: a retried publish answers from them. */
    publishedRefs: v.optional(
      v.array(v.object({ seq: v.number(), targetKind: rootKindValidator, targetId: v.string() })),
    ),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_owner_status", ["workspaceId", "ownerMemberId", "status"])
    // The cleanup reads only the closed changesets it has not finished.
    .index("by_pruned_status_updated", ["detailPrunedAt", "status", "updatedAt"])
    // Attachment GC reads only the drafts closed within the retention window.
    .index("by_ws_owner_status_updated", ["workspaceId", "ownerMemberId", "status", "updatedAt"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  changesetOps: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    scopeKey: v.string(),
    changesetId: v.string(),
    seq: v.number(),
    opType: changesetOpTypeValidator,
    targetKind: rootKindValidator,
    targetId: v.string(),
    targetScopeKey: v.string(),
    baseRev: v.optional(v.number()),
    unknownBase: v.optional(v.literal(true)),
    patch: v.any(),
    createdAt: v.number(),
    /** Copied from the changeset at append so a policy rule can check ownership synchronously; absent on rows older than layer 8a. */
    createdBy: v.optional(actorValidator),
    /** When `saveDocDraft` last replaced this op's text; absent means `createdAt`. */
    savedAt: v.optional(v.number()),
  })
    .index("by_logical_id", ["id"])
    .index("by_changeset_seq", ["changesetId", "seq"])
    .index("by_changeset_target", ["changesetId", "targetId"])
    .index("by_ws_target", ["workspaceId", "targetId"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  /**
   * A saved view of issues: private (`user:<memberId>` scope) or shared with a team (`team:<id>`
   * scope, with `teamId`). `filters` and `display` are the closed schemas of `@rumik/domain/views`,
   * validated by the writers; a row from a newer build may hold filters this build cannot read.
   */
  views: defineTable({
    ...rootFields,
    teamId: v.optional(v.string()),
    name: v.string(),
    filters: v.any(),
    display: v.any(),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  /**
   * One row per member in their own `user:<memberId>` scope; its `id` is the member id, and the
   * server upserts it by (`workspaceId`, `memberId`) so two devices cannot create two rows.
   */
  memberPrefs: defineTable({
    ...rootFields,
    memberId: v.string(),
    autoStartOnBranchCopy: v.optional(v.boolean()),
    /** An IANA zone name. */
    timezone: v.optional(v.string()),
    /** 1 Monday to 7 Sunday. */
    weekStartsOn: v.optional(v.number()),
    /** Ordered view refs, at most 50 (`@rumik/domain/views`). */
    pins: v.array(v.any()),
    /** Team id to view ref. */
    defaultViewsByTeam: v.record(v.string(), v.any()),
    /**
     * Getting started progress, seeded by the first-run flow (`@rumik/domain/onboarding`). Absent
     * for members who never ran it, who then see no checklist.
     */
    gettingStarted: v.optional(
      v.object({
        role: v.optional(v.string()),
        done: v.array(v.string()),
        skipped: v.array(v.string()),
        hidden: v.boolean(),
        boardTipsDone: v.boolean(),
        startedAt: v.number(),
      }),
    ),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_member", ["workspaceId", "memberId"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  /**
   * A member's private quick note or meeting capture. Its own root, never an issue or doc child
   * (`rootKindValidator` and the `child` policy stay as they are): the scope is always the owner's
   * `user:<memberId>` (policy `rule`, member only, no agent, no admin), and it never draws a `DOC-N`.
   */
  notes: defineTable({
    ...rootFields,
    /** Empty allowed; the UI falls back to a timestamp or the first line. */
    title: v.string(),
    mode: v.union(v.literal("quick"), v.literal("meeting")),
    tags: v.array(v.string()),
    /** Keys of artifacts spawned from this note (e.g. "DOC-42", "RMK-19"). */
    derivedRefs: v.optional(
      v.array(
        v.object({
          kind: v.union(v.literal("doc"), v.literal("issue")),
          id: v.string(),
          key: v.string(),
          createdAt: v.number(),
        }),
      ),
    ),
    /** Plain-text preview (~240 chars) for sidebar rendering without loading `noteBodies`. */
    excerpt: v.optional(v.string()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"])
    .index("by_ws_scope_archived_updated_id", [
      "workspaceId",
      "scopeKey",
      "archivedAt",
      "updatedAt",
      "id",
    ]),

  /**
   * One Inbox notification for a member, always in `user:<recipientMemberId>`. Written only by
   * the server from issue, comment and agent-lease mutations; the recipient marks it read or
   * archives it. Never readable or writable by an agent (policy `rule`, `lib/policy.ts`).
   */
  notifications: defineTable({
    ...rootFields,
    recipientMemberId: v.string(),
    actorMemberId: v.optional(v.string()),
    actorAgentName: v.optional(v.string()),
    kind: notificationKindValidator,
    bucket: notificationBucketValidator,
    issueId: v.string(),
    teamId: v.string(),
    issueKey: v.optional(v.string()),
    issueTitle: v.string(),
    preview: v.optional(v.string()),
    readAt: v.optional(v.number()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"])
    .index("by_ws_scope_read_archived", ["workspaceId", "scopeKey", "readAt", "archivedAt"])
    .index("by_ws_issue", ["workspaceId", "issueId"]),

  // The body of a note, database text like `bodies` (no `workspaceStorage` bytes). Not a root: it
  // never rides the operations feed or a bootstrap, only a `pointer` operation names its head.
  noteBodies: defineTable({
    /** The logical id, equal to the note's. */
    id: v.string(),
    workspaceId: v.string(),
    /** Always `user:<ownerMemberId>`. */
    scopeKey: v.string(),
    noteId: v.string(),
    /** The `baseRev` counter: 1 after the first save, +1 per save (same as `bodies.rev`). */
    rev: v.number(),
    /** The `seq` of the last save's pointer operation. */
    headRev: v.number(),
    /** ProseMirror JSON text, at most `MAX_BODY_BYTES`. */
    contentJson: v.string(),
    updatedAt: v.number(),
  })
    .index("by_note", ["workspaceId", "noteId"])
    .index("by_logical_id", ["id"])
    .index("by_ws_scope", ["workspaceId", "scopeKey"]),

  // Children of an issue root: no `scopeKey` of their own, they inherit the root's (policy `child`).
  bodies: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    rootKind: rootKindValidator,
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
    .index("by_root", ["rootId"])
    .index("by_workspace", ["workspaceId"]),

  comments: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    rootKind: rootKindValidator,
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
    .index("by_root_created", ["rootId", "createdAt"])
    .index("by_workspace", ["workspaceId"]),

  // An image of an issue's description (policy `asyncRule`, see `lib/policy.ts`). A row has no
  // scope of its own: a `pending` row is its uploader's alone, an `attached` or `orphaned` row reads
  // and writes with its root, so a move between teams rewrites nothing. The bytes live in Convex
  // file storage and are served only through the signed route `/files/v1/<id>`.
  attachments: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    rootKind: rootKindValidator,
    rootId: v.string(),
    /**
     * Where the bytes live. A row written before the `FileStorage` port has `storageId` and no
     * `store`, and reads as `convex`; a Convex row has `storageId`, an R2 row has `key`.
     */
    store: v.optional(v.union(v.literal("convex"), v.literal("r2"))),
    storageId: v.optional(v.id("_storage")),
    /** The R2 object key, `files/<id>`. */
    key: v.optional(v.string()),
    /** R2 rows: when `finalize` verified size, checksum and type. An unverified row is never served or claimed. */
    finalizedAt: v.optional(v.number()),
    /** The type detected from the stored bytes (an image, MP4, MOV, WebM or PDF), never the client's header. */
    contentType: v.string(),
    /** The name the member's file had, cleaned; display text and `Content-Disposition` only. */
    fileName: v.optional(v.string()),
    size: v.number(),
    /** Base64 SHA-256 of the bytes: Convex records it in `_storage`; on R2 the client declares it and R2 checks it on write. */
    sha256: v.string(),
    width: v.optional(v.number()),
    height: v.optional(v.number()),
    uploadedBy: actorValidator,
    state: v.union(v.literal("pending"), v.literal("attached"), v.literal("orphaned")),
    createdAt: v.number(),
    attachedAt: v.optional(v.number()),
    orphanedAt: v.optional(v.number()),
  })
    .index("by_logical_id", ["id"])
    .index("by_workspace", ["workspaceId"])
    .index("by_root", ["rootId"])
    .index("by_state_created", ["state", "createdAt"])
    .index("by_state_orphaned", ["state", "orphanedAt"])
    .index("by_storage_id", ["storageId"])
    .index("by_key", ["key"]),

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

  // ---- GitHub integration (Layer 9b). Every table below is unsynced: `serverOnly` tables are
  // reachable through `ctx.sys.db` only, `rule` and `child` tables read live (see `lib/policy.ts`).

  /** Server-only deployment singleton: the encrypted App credentials of the Manifest Flow (9b.2). */
  githubAppConfig: defineTable({
    singletonKey: v.literal("default"),
    appId: v.string(),
    slug: v.string(),
    htmlUrl: v.string(),
    clientId: v.string(),
    /** `v1:<keySource>:<iv_b64>:<ct_b64>`, AAD `"pem"`. */
    encryptedPem: v.string(),
    encryptedWebhookSecret: v.string(),
    encryptedClientSecret: v.string(),
    createdByUserId: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_singleton", ["singletonKey"]),

  /** Server-only short-lived (15 minute) two-step confirmation tokens of the OAuth and install callbacks (9b.2). */
  githubOAuthStates: defineTable({
    /** SHA-256 hex of the 32-byte random token. */
    stateHash: v.string(),
    kind: v.union(v.literal("manifest"), v.literal("install"), v.literal("user_oauth")),
    workspaceId: v.string(),
    memberId: v.string(),
    userId: v.string(),
    returnPath: v.string(),
    /** GitHub-verified metadata saved by the HTTP callback; never a user OAuth token. */
    pendingResult: v.optional(v.any()),
    callbackCompletedAt: v.optional(v.number()),
    expiresAt: v.number(),
    consumedAt: v.optional(v.number()),
  })
    .index("by_state_hash", ["stateHash"])
    .index("by_expires", ["expiresAt"])
    .index("by_workspace", ["workspaceId"]),

  /** Server-only cache of installation access tokens, encrypted at rest (AAD `"installToken"`). */
  githubInstallationTokens: defineTable({
    installationId: v.string(),
    encryptedToken: v.string(),
    /** GitHub's expiry minus a 5 minute safety buffer. */
    expiresAt: v.number(),
  }).index("by_installation_id", ["installationId"]),

  /** Unsynced `rule` table: which GitHub installation a workspace bound (owner-written). */
  githubInstallations: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    provider: v.literal("github"),
    installationId: v.string(),
    accountLogin: v.string(),
    accountType: v.union(v.literal("Organization"), v.literal("User")),
    status: v.union(
      v.literal("active"),
      v.literal("suspended"),
      v.literal("degraded"),
      v.literal("removed"),
    ),
    statusMessage: v.optional(v.string()),
    installedByMemberId: v.string(),
    createdAt: v.number(),
    updatedAt: v.number(),
    archivedAt: v.optional(v.number()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws", ["workspaceId"])
    .index("by_installation_id", ["installationId"])
    .index("by_status", ["status"]),

  /** Server-only cache of the repositories a workspace's installation can reach. */
  installationRepos: defineTable({
    workspaceId: v.string(),
    installationLogicalId: v.string(),
    repoExternalId: v.string(),
    repoFullName: v.string(),
    defaultBranch: v.string(),
    isPrivate: v.boolean(),
    syncedAt: v.number(),
  })
    .index("by_ws_installation", ["workspaceId", "installationLogicalId"])
    .index("by_ws_repo", ["workspaceId", "repoExternalId"]),

  /** Unsynced `rule` table: a repository linked to a team (a team lead or an admin writes it). */
  repoLinks: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    teamId: v.string(),
    installationLogicalId: v.string(),
    provider: v.literal("github"),
    repoExternalId: v.string(),
    repoFullName: v.string(),
    defaultBranch: v.string(),
    createdBy: actorValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
    archivedAt: v.optional(v.number()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_team", ["workspaceId", "teamId"])
    .index("by_ws_repo", ["workspaceId", "repoExternalId"]),

  /** `child` table of an issue (like `bodies` and `comments`): no scope of its own, so a team move writes nothing here. */
  pullRequestLinks: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    rootKind: v.literal("issue"),
    rootId: v.string(),
    provider: v.literal("github"),
    externalId: v.string(),
    repoExternalId: v.string(),
    repoFullName: v.string(),
    number: v.number(),
    url: v.string(),
    title: v.string(),
    state: v.union(v.literal("draft"), v.literal("open"), v.literal("merged"), v.literal("closed")),
    reviewState: v.union(
      v.literal("none"),
      v.literal("requested"),
      v.literal("changes_requested"),
      v.literal("approved"),
    ),
    targetBranch: v.string(),
    isClosing: v.boolean(),
    isFork: v.boolean(),
    authorExternalId: v.string(),
    authorLogin: v.string(),
    /** A display snapshot; rule evaluation always recomputes trust dynamically. */
    trusted: v.boolean(),
    externalUpdatedAt: v.number(),
    unlinkedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_logical_id", ["id"])
    .index("by_root", ["rootId"])
    .index("by_ws_repo_number", ["workspaceId", "repoExternalId", "number"])
    .index("by_ws_state", ["workspaceId", "state"]),

  /** Server-only monotonic fetch watermark: a snapshot fetched before the latest applied one is stale. */
  pullRequestSyncCursors: defineTable({
    workspaceId: v.string(),
    repoExternalId: v.string(),
    number: v.number(),
    lastFetchStartedAt: v.number(),
  }).index("by_ws_repo_number", ["workspaceId", "repoExternalId", "number"]),

  /** Unsynced `rule` table: per-team glob rules that move linked issues (a team lead or an admin writes it). */
  automationRules: defineTable({
    id: v.string(),
    workspaceId: v.string(),
    teamId: v.string(),
    provider: v.literal("github"),
    trigger: v.union(
      v.literal("all_draft"),
      v.literal("any_open"),
      v.literal("any_in_review"),
      v.literal("all_closing_merged"),
      v.literal("all_closed_unmerged"),
      v.literal("any_changes_requested"),
      v.literal("open_without_changes_requested"),
      v.literal("any_approved"),
    ),
    repoLinkId: v.optional(v.string()),
    /** When true the rule may move back to any status, except out of completed/canceled. */
    allowBackward: v.optional(v.boolean()),
    /** At most 128 characters. */
    targetBranchGlob: v.optional(v.string()),
    action: v.union(
      v.object({ kind: v.literal("set_status"), statusId: v.string() }),
      v.object({ kind: v.literal("no_action") }),
    ),
    position: v.number(),
    enabled: v.boolean(),
    /** Bumped by every edit and by archiving; state rows of an older version are stale. */
    stateVersion: v.optional(v.number()),
    createdBy: actorValidator,
    createdAt: v.number(),
    updatedAt: v.number(),
    archivedAt: v.optional(v.number()),
  })
    .index("by_logical_id", ["id"])
    .index("by_ws_team", ["workspaceId", "teamId"]),

  /** Server-only reverse index of `issues.docIds`; written only through `lib/issueDocLinks.ts`. */
  issueDocLinks: defineTable({
    workspaceId: v.string(),
    issueId: v.string(),
    docId: v.string(),
  })
    .index("by_ws_doc", ["workspaceId", "docId"])
    .index("by_ws_issue", ["workspaceId", "issueId"]),

  /** Server-only edge-trigger memory per `(issueId, ruleId)`. */
  ruleEvaluationState: defineTable({
    workspaceId: v.string(),
    issueId: v.string(),
    ruleId: v.string(),
    lastTargetStatusId: v.optional(v.string()),
    /** The rule's `stateVersion` this row was evaluated under; absent means 0. */
    ruleVersion: v.optional(v.number()),
    evaluatedAt: v.number(),
  })
    .index("by_ws_issue_rule", ["workspaceId", "issueId", "ruleId"])
    .index("by_ws_issue", ["workspaceId", "issueId"])
    .index("by_ws_rule", ["workspaceId", "ruleId"]),

  /** Server-only webhook inbox, deduplicated by delivery id. Skipped events are never inserted. */
  externalEvents: defineTable({
    provider: v.literal("github"),
    /** `X-GitHub-Delivery`. */
    deliveryId: v.string(),
    /** `X-GitHub-Event`. */
    event: v.string(),
    action: v.optional(v.string()),
    installationId: v.optional(v.string()),
    repoExternalId: v.optional(v.string()),
    prNumber: v.optional(v.number()),
    status: v.union(
      v.literal("pending"),
      v.literal("processing"),
      v.literal("processed"),
      v.literal("failed"),
      v.literal("handled_terminal"),
    ),
    attempts: v.number(),
    /** Rate-limit answers counted separately from transient `attempts`, capped before giving up. */
    rateLimitAttempts: v.optional(v.number()),
    /** The start of the 5 minute processing lease; an older lease is recoverable. */
    processingStartedAt: v.optional(v.number()),
    nextRetryAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    receivedAt: v.number(),
    processedAt: v.optional(v.number()),
  })
    .index("by_provider_delivery", ["provider", "deliveryId"])
    .index("by_status_processing", ["status", "processingStartedAt"])
    .index("by_received", ["receivedAt"])
    .index("by_status_received", ["status", "receivedAt"])
    .index("by_status_nextRetry", ["status", "nextRetryAt"]),

  /** Server-only recovery watermark over GitHub's `/app/hook/deliveries`. */
  webhookDeliveryCursors: defineTable({
    provider: v.literal("github"),
    singletonKey: v.literal("default"),
    lastCheckedAt: v.number(),
    lastDeliveryId: v.optional(v.union(v.number(), v.string())),
  }).index("by_provider_singleton", ["provider", "singletonKey"]),

  /** Server-only: at most one redelivery per failed `delivery.guid`. */
  webhookRedeliveries: defineTable({
    provider: v.literal("github"),
    deliveryGuid: v.string(),
    redeliveredAt: v.number(),
  })
    .index("by_provider_guid", ["provider", "deliveryGuid"])
    .index("by_redelivered", ["redeliveredAt"]),

  // serverOnly and never synced: per-workspace quota configuration — usage degradation tier
  // (`workspaceQuotas:setWorkspaceQuota`, gated by `USAGE_DEGRADATION_ENFORCED`), storage plan
  // (`workspaceQuotas:setWorkspacePlan`, gated by `STORAGE_QUOTA_ENFORCED`), and Early Access
  // trial cap overrides (`workspaces:setWorkspaceQuota`, gated by `TRIAL_SANDBOX_MODE`).
  workspaceQuotas: defineTable({
    workspaceId: v.string(),
    /** Degradation tier (`lib/usagePolicy.ts`); absent on a trial-override-only row, which reads as `normal`. */
    tier: v.optional(v.union(v.literal("normal"), v.literal("soft_cap"), v.literal("hard_cap"))),
    /** Budget alert thresholds in percent: 75, 90 and 100 unless the operator sets others. */
    alertThresholds: v.optional(v.array(v.number())),
    /** Percent of the budget used when the tier was last set; absent when unknown. */
    budgetUsedPct: v.optional(v.number()),
    /** The storage plan (`lib/storagePlans.ts`): `free`, `pro` or `enterprise`. No row, or no plan, reads as `free`. */
    plan: v.optional(v.union(v.literal("free"), v.literal("pro"), v.literal("enterprise"))),
    /** Operator-only per-workspace trial quota overrides (Rumik Cloud Early Access). */
    maxMembers: v.optional(v.number()),
    maxIssues: v.optional(v.number()),
    maxDocs: v.optional(v.number()),
    allowAgentKeys: v.optional(v.boolean()),
    note: v.optional(v.string()),
    updatedAt: v.number(),
  }).index("by_ws", ["workspaceId"]),

  // serverOnly and never synced: deployment-level sign-up allowlist, enforced only when
  // `SIGNUP_INVITE_ONLY === "true"` (`lib/signupGate.ts`). Managed by the internal functions in
  // `signupAllowlist.ts` and the optional `/ops/v1/allowlist.*` operator routes. Holds a normalized
  // email and operational timestamps only: no waitlist, marketing or lead data.
  signupAllowlist: defineTable({
    /** Lowercase trimmed email address (the unique logical key). */
    emailNormalized: v.string(),
    status: v.union(v.literal("approved"), v.literal("revoked")),
    /** Optional operator tag, e.g. "batch-01". */
    batchLabel: v.optional(v.string()),
    /** Optional short operational note (at most 240 characters). */
    note: v.optional(v.string()),
    approvedAt: v.number(),
    revokedAt: v.optional(v.number()),
    /** First time an account was created under this entry. */
    redeemedAt: v.optional(v.number()),
    updatedAt: v.number(),
  })
    .index("by_email", ["emailNormalized"])
    .index("by_status_updated", ["status", "updatedAt"]),

  // serverOnly and never synced: the bytes and files a workspace's `attachments` rows hold, reserved
  // before an upload and released when a row goes (`lib/storagePlans.ts`). One row per workspace;
  // the quota check and the reservation write it in the same mutation.
  workspaceStorage: defineTable({
    workspaceId: v.string(),
    /** The sum of `size` over the workspace's rows: reserved at `generateUploadUrl`, reconciled at `finalize`. */
    bytes: v.number(),
    files: v.number(),
    updatedAt: v.number(),
  }).index("by_ws", ["workspaceId"]),

  // See docs/features/data-export-and-deletion.md.
  workspaceExportFiles: defineTable({
    workspaceId: v.string(),
    exportId: v.string(),
    storageId: v.id("_storage"),
    table: v.string(),
    page: v.number(),
    rows: v.number(),
    createdAt: v.number(),
  })
    .index("by_ws_export", ["workspaceId", "exportId"])
    .index("by_storage_id", ["storageId"])
    .index("by_created", ["createdAt"]),

  // See docs/features/data-export-and-deletion.md.
  accountDeletions: defineTable({
    userId: v.string(),
    requestedAt: v.number(),
    revokedAt: v.optional(v.number()),
    completedAt: v.optional(v.number()),
    jobId: v.optional(v.id("_scheduled_functions")),
    sessionTokens: v.array(v.string()),
    workspaces: v.array(v.object({ workspaceId: v.string(), memberId: v.optional(v.string()) })),
  })
    .index("by_user", ["userId"])
    .index("by_completed", ["completedAt"]),

  accountExportFiles: defineTable({
    userId: v.string(),
    exportId: v.string(),
    workspaceId: v.optional(v.string()),
    storageId: v.id("_storage"),
    table: v.string(),
    page: v.number(),
    rows: v.number(),
    createdAt: v.number(),
  })
    .index("by_user_export", ["userId", "exportId"])
    .index("by_workspace", ["workspaceId"])
    .index("by_storage_id", ["storageId"])
    .index("by_created", ["createdAt"]),

  auditEvents: defineTable({
    workspaceId: v.optional(v.string()),
    at: v.number(),
    action: auditActionValidator,
    actor: auditActorValidator,
    onBehalfOf: v.optional(auditActorValidator),
    target: v.optional(auditTargetValidator),
    outcome: auditOutcomeValidator,
    metadata: v.optional(auditMetadataValidator),
  })
    .index("by_ws_at", ["workspaceId", "at"])
    .index("by_at", ["at"]),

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
    /** Why a document left an issue; beside `patch` so clients never merge it into the row. */
    docRemoval: v.optional(docRemovalValidator),
    actor: actorValidator,
    onBehalfOf: v.optional(actorValidator),
    source: v.string(),
    ruleId: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_operation_id", ["operationId"])
    .index("by_ws_scope_seq", ["workspaceId", "scopeKey", "seq"])
    .index("by_ws_root", ["workspaceId", "rootId"])
    // A document purge finds the issue operations that carry its `docRemoval`.
    .index("by_ws_doc_removal", ["workspaceId", "docRemoval.docId"])
    // Issue history reads its few kinds without the `pointer` rows of body and comment saves.
    .index("by_ws_root_kind_rev", [
      "workspaceId",
      "rootId",
      "rootKind",
      "kind",
      "rootRev",
      "createdAt",
    ]),
});
