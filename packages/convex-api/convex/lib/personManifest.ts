import { Presence } from "@convex-dev/presence";
import { scopeKey, type ScopeKey } from "@rumik/domain/scope";
import type { PaginationOptions, PaginationResult } from "convex/server";
import { components, internal } from "../_generated/api";
import type { Doc, TableNames } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { dropUndo, positionValidator, purgeBatch, START, type Position } from "../trashRetention";
import { deleteAttachmentRow, deleteExportFile, type ExportFile } from "./attachmentGc";
import type { Budget } from "./batchBudget";
import { presenceRoomId } from "./docOt";
import { appendOperationWith } from "./guard";
import {
  DELETED_AGENT_NAME,
  DELETED_PERSON_NAME,
  deletedUserId,
  redactedNotification,
  redactedPatch,
} from "./personRedaction";
import {
  AUTH_MAIL_KINDS,
  actorBucketKey,
  recipientKey,
  type RATE_LIMIT_CONFIGS,
} from "./rateLimits";
import { cancelJob } from "./workspacePurge";

// See docs/features/data-export-and-deletion.md.

export { positionValidator };

const presence = new Presence(components.presence);
const SYSTEM = { kind: "system", id: "system" } as const;
const BUCKET_ROWS = 1000;
const PRESENCE_DOCS_PER_PAGE = 10;
const PRESENCE_ROOM_LIMIT = 500;

export type Subject = {
  userId: string;
  tokenIdentifier: string;
  email: string | null;
  sessionTokens: readonly string[];
};

export type Membership = {
  subject: Subject;
  workspaceId: string;
  memberId: string;
  userScope: ScopeKey;
  purging: boolean;
  agentIds: ReadonlySet<string>;
  agentNames: ReadonlySet<string>;
  identityIds: ReadonlySet<string>;
};

export type Target = Subject | { subject: Subject; workspaceId: string } | Membership;
export type Level = "account" | "workspace" | "member";

type Row = { _id: string; _creationTime: number };
export type Rows<R> = {
  take(limit: number): Promise<R[]>;
  paginate(options: PaginationOptions): Promise<PaginationResult<R>>;
};

export type Source = {
  level: Level;
  walk: boolean;
  limit: number;
  rows(ctx: QueryCtx, on: never): Rows<object>;
  matches(ctx: QueryCtx, row: never, on: never): boolean | Promise<boolean>;
  erase?(
    ctx: MutationCtx,
    row: never,
    on: never,
    run: { budget: Budget; resume?: Position },
  ): Promise<Position | null | void>;
};

type On = {
  account: Subject;
  workspace: { subject: Subject; workspaceId: string };
  member: Membership;
};

type Definition<L extends Level, R> = {
  rows: (ctx: QueryCtx, on: On[L]) => Rows<R>;
  matches?: (ctx: QueryCtx, row: R, on: On[L]) => boolean | Promise<boolean>;
  erase?: (
    ctx: MutationCtx,
    row: R,
    on: On[L],
    run: { budget: Budget; resume?: Position },
  ) => Promise<Position | null | void>;
};

const source = <L extends Level, R extends object>(
  level: L,
  walk: boolean,
  limit: number,
  definition: Definition<L, R>,
): Source => ({ level, walk, limit, matches: () => true, ...definition }) as unknown as Source;

const each = <L extends Level, R extends object>(level: L, definition: Definition<L, R>) =>
  source(level, false, 1, definition);
const few = <L extends Level, R extends object>(level: L, definition: Definition<L, R>) =>
  source(level, false, 200, definition);
const walk = <L extends Level, R extends object>(level: L, definition: Definition<L, R>) =>
  source(level, true, 50, definition);
const walkRooms = <L extends Level, R extends object>(level: L, definition: Definition<L, R>) =>
  source(level, true, PRESENCE_DOCS_PER_PAGE, definition);

const deleted = async (ctx: MutationCtx, row: object) => {
  await ctx.db.delete((row as Doc<TableNames>)._id);
};

type ScopedTable =
  | "changesets"
  | "changesetOps"
  | "docPublishUndos"
  | "docDraftVersions"
  | "docDraftVersionBodies"
  | "docFolders"
  | "labels"
  | "projects"
  | "views"
  | "notes"
  | "noteBodies"
  | "memberPrefs"
  | "scopeSequences";

const privateRows = (
  table: ScopedTable,
  erase: (ctx: MutationCtx, row: Row) => Promise<void> = deleted,
) =>
  each<"member", Row>("member", {
    rows: (ctx, on) =>
      ctx.db
        .query(table)
        .withIndex("by_ws_scope", (q) =>
          q.eq("workspaceId", on.workspaceId).eq("scopeKey", on.userScope),
        ) as unknown as Rows<Row>,
    erase,
  });

export type AuthModel = "user" | "session" | "account" | "twoFactor" | "verification";
type AuthRow = Row & { userId?: string; identifier?: string; value?: string; token?: string };
type Where = { field: string; value: string }[];

export function authRows(ctx: QueryCtx, model: AuthModel, where?: Where): Rows<AuthRow> {
  const paginate = async ({ numItems, cursor }: PaginationOptions) =>
    (await ctx.runQuery(components.betterAuth.adapter.findMany, {
      model,
      ...(where === undefined ? {} : { where }),
      paginationOpts: { numItems, cursor },
    })) as PaginationResult<AuthRow>;
  return {
    paginate,
    take: async (limit) => (await paginate({ numItems: limit, cursor: null })).page,
  };
}

export async function deleteAuthRow(
  ctx: MutationCtx,
  model: AuthModel,
  field: "_id" | "identifier",
  value: string,
): Promise<void> {
  await ctx.runMutation(components.betterAuth.adapter.deleteOne, {
    input: { model, where: [{ field, value }] },
  } as never);
}

const ofUser = (model: "session" | "account" | "twoFactor") =>
  few<"account", AuthRow>("account", {
    rows: (ctx, on) => authRows(ctx, model, [{ field: "userId", value: on.userId }]),
    erase: (ctx, row) => deleteAuthRow(ctx, model, "_id", row._id),
  });

function stringLeaves(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (typeof value !== "object" || value === null) return [];
  return Object.values(value).flatMap(stringLeaves);
}

function parsedLeaves(value: string): string[] {
  try {
    return stringLeaves(JSON.parse(value));
  } catch {
    return [];
  }
}

// Keep the match exact: docs/features/data-export-and-deletion.md
function namesThePerson(row: AuthRow, on: Subject): boolean {
  const { value = "", identifier = "" } = row;
  return [identifier, value, ...parsedLeaves(value)].some(
    (text) =>
      text === on.userId ||
      on.sessionTokens.includes(text) ||
      (on.email !== null && text.toLowerCase() === on.email),
  );
}

type Bucket = { name: keyof typeof RATE_LIMIT_CONFIGS } & ({ key: string } | { keyPrefix: string });
type RateLimit = Doc<"rateLimits">;

function bucketRows(ctx: QueryCtx, buckets: () => Promise<Bucket[]>): Rows<RateLimit> {
  const take = async (limit: number) => {
    const found: RateLimit[] = [];
    for (const bucket of await buckets()) {
      if (found.length >= limit) break;
      const rows = await ctx.db
        .query("rateLimits")
        .withIndex("name", (q) =>
          "key" in bucket
            ? q.eq("name", bucket.name).eq("key", bucket.key)
            : q
                .eq("name", bucket.name)
                .gte("key", `${bucket.keyPrefix}:`)
                .lt("key", `${bucket.keyPrefix};`),
        )
        .take(limit - found.length);
      found.push(...rows);
    }
    return found;
  };
  return {
    take,
    paginate: async () => ({ page: await take(BUCKET_ROWS), isDone: true, continueCursor: "" }),
  };
}

async function recipientBuckets(email: string | null): Promise<Bucket[]> {
  if (email === null) return [];
  const recipient = await recipientKey(email);
  return [
    { name: "invitationMailsByRecipient", key: recipient },
    ...AUTH_MAIL_KINDS.flatMap((kind): Bucket[] => [
      { name: kind, keyPrefix: recipient },
      { name: `${kind}Ceiling`, key: recipient },
    ]),
  ];
}

async function memberBuckets(ctx: QueryCtx, on: Membership): Promise<Bucket[]> {
  const buckets: Bucket[] = [{ name: "attachmentUploads", key: on.memberId }];
  for (const actorId of [on.memberId, ...on.agentIds]) {
    const key = actorBucketKey(on.workspaceId, actorId);
    buckets.push({ name: "bodySaves", key }, { name: "commentCreates", key });
  }
  for (const agentId of on.agentIds) {
    const keys = await ctx.db
      .query("agentKeys")
      .withIndex("by_ws_agent", (q) => q.eq("workspaceId", on.workspaceId).eq("agentId", agentId))
      .collect();
    for (const { id } of keys) {
      buckets.push({ name: "agentKeyWrites", key: id });
      buckets.push({ name: "agentKeyWritesSoftCap", key: id });
    }
  }
  return buckets;
}

async function emit(
  ctx: MutationCtx,
  on: Membership,
  op: Parameters<typeof appendOperationWith>[3],
): Promise<void> {
  if (on.purging) return;
  await appendOperationWith(ctx.db, on.workspaceId, SYSTEM, { ...op, source: "system" });
}

async function exit(
  ctx: MutationCtx,
  on: Membership,
  rootKind: "teamMember" | "externalIdentity",
  row: Doc<"teamMembers"> | Doc<"externalIdentities">,
): Promise<void> {
  await emit(ctx, on, {
    kind: "exit",
    scopeKey: row.scopeKey as ScopeKey,
    fromScopeKey: row.scopeKey as ScopeKey,
    rootKind,
    rootId: row.id,
    rootRev: row.rev + 1,
    entityKind: rootKind,
    entityId: row.id,
    patch: {},
  });
  await ctx.db.delete(row._id);
}

export async function anonymiseMember(
  ctx: MutationCtx,
  on: Membership,
  member: Doc<"members">,
): Promise<void> {
  const rev = member.rev + 1;
  const updatedAt = Date.now();
  const shown = {
    status: "removed",
    displayName: DELETED_PERSON_NAME,
    email: "",
  } as const;
  await ctx.db.patch(member._id, {
    ...shown,
    username: undefined,
    userId: deletedUserId(member.id),
    accessVersion: member.accessVersion + 1,
    rev,
    updatedAt,
  });
  await emit(ctx, on, {
    kind: "update",
    scopeKey: scopeKey.ws(),
    rootKind: "member",
    rootId: member.id,
    rootRev: rev,
    entityKind: "member",
    entityId: member.id,
    patch: { ...shown, username: null, updatedAt },
  });
}

async function eraseRoot(
  ctx: MutationCtx,
  row: Doc<"docs"> | Doc<"issues">,
  kind: "doc" | "issue",
  run: { budget: Budget; resume?: Position },
) {
  if (kind === "doc") await cancelJob(ctx, (row as Doc<"docs">).otSession?.materializeJobId);
  return await purgeBatch(ctx, { row, kind }, run.resume ?? START, run.budget);
}

const privateRoots = (table: "docs" | "issues", kind: "doc" | "issue") =>
  each<"member", Doc<"docs"> | Doc<"issues">>("member", {
    rows: (ctx, on) =>
      ctx.db
        .query(table)
        .withIndex("by_ws_scope", (q) =>
          q.eq("workspaceId", on.workspaceId).eq("scopeKey", on.userScope),
        ),
    // Keep this skip: docs/features/data-export-and-deletion.md
    matches: (_ctx, _row, on) => !on.purging,
    erase: (ctx, row, _on, run) => eraseRoot(ctx, row, kind, run),
  });

const roomUsers = async (ctx: QueryCtx, on: Membership, doc: Doc<"docs">) => {
  const room = presenceRoomId(on.workspaceId, doc.id);
  const users = await presence.listRoom(ctx, room, false, PRESENCE_ROOM_LIMIT);
  const mine = users.filter((user) => user.userId.startsWith(`${on.memberId}:`));
  return { room, mine };
};

const isUnclaimedUpload = (row: Doc<"attachments">, on: Membership) =>
  row.state !== "attached" &&
  (row.uploadedBy.id === on.memberId || on.agentIds.has(row.uploadedBy.id));

export type PersonStore = TableNames | `betterAuth.${AuthModel}` | "presence";

type PersonRule = { rule: string; sources: readonly Source[] };

const erased = (...sources: Source[]): PersonRule => ({ rule: "erased", sources });
const anonymised = (...sources: Source[]): PersonRule => ({ rule: "anonymised", sources });
const kept = (rule: string): PersonRule => ({ rule, sources: [] });
const withRoot = (...sources: Source[]): PersonRule => ({
  rule: "erased with a private doc or issue; shared ones keep it",
  sources,
});

const WORKSPACE_CONTENT = kept("kept: workspace content");
const NO_PERSON = kept("kept: names nobody");

/** The order of the keys is the order of the deletion: docs/features/data-export-and-deletion.md. */
export const PERSON_MANIFEST = {
  members: anonymised(
    few<"member", Doc<"members">>("member", {
      rows: (ctx, on) =>
        ctx.db.query("members").withIndex("by_logical_id", (q) => q.eq("id", on.memberId)),
      matches: (_ctx, row, on) => row.userId !== deletedUserId(on.memberId),
      erase: (ctx, row, on) => anonymiseMember(ctx, on, row),
    }),
  ),
  invitations: anonymised(
    each<"account", Doc<"invitations">>("account", {
      rows: (ctx, on) =>
        ctx.db.query("invitations").withIndex("by_email", (q) => q.eq("email", on.email ?? "-")),
      erase: async (ctx, row) => {
        const open = row.acceptedAt === undefined && row.revokedAt === undefined;
        await ctx.db.patch(row._id, { email: "", ...(open ? { revokedAt: Date.now() } : {}) });
      },
    }),
    walk<"member", Doc<"invitations">>("member", {
      rows: (ctx, on) =>
        ctx.db
          .query("invitations")
          .withIndex("by_ws_accepted_revoked", (q) =>
            q.eq("workspaceId", on.workspaceId).eq("acceptedAt", undefined),
          ),
      matches: (_ctx, row, on) => row.invitedBy === on.memberId && row.revokedAt === undefined,
      erase: async (ctx, row) => {
        await ctx.db.patch(row._id, { email: "", revokedAt: Date.now() });
      },
    }),
  ),
  signupAllowlist: erased(
    each<"account", Doc<"signupAllowlist">>("account", {
      rows: (ctx, on) =>
        ctx.db
          .query("signupAllowlist")
          .withIndex("by_email", (q) => q.eq("emailNormalized", on.email ?? "-")),
      erase: deleted,
    }),
  ),
  accountExportFiles: erased(
    each<"account", Doc<"accountExportFiles">>("account", {
      rows: (ctx, on) =>
        ctx.db
          .query("accountExportFiles")
          .withIndex("by_user_export", (q) => q.eq("userId", on.userId)),
      erase: (ctx, row) => deleteExportFile(ctx, row),
    }),
    walk<"workspace", Doc<"accountExportFiles">>("workspace", {
      rows: (ctx, on) =>
        ctx.db
          .query("accountExportFiles")
          .withIndex("by_workspace", (q) => q.eq("workspaceId", on.workspaceId)),
      matches: (_ctx, row, on) => row.userId !== on.subject.userId,
      erase: (ctx, row) => deleteExportFile(ctx, row),
    }),
  ),
  githubAppConfig: anonymised(
    few<"account", Doc<"githubAppConfig">>("account", {
      rows: (ctx) => ctx.db.query("githubAppConfig"),
      matches: (_ctx, row, on) =>
        row.createdByUserId === on.tokenIdentifier || row.createdByUserId === on.userId,
      erase: async (ctx, row) => {
        await ctx.db.patch(row._id, { createdByUserId: "deleted" });
      },
    }),
  ),
  "betterAuth.session": erased(ofUser("session")),
  "betterAuth.account": erased(ofUser("account")),
  "betterAuth.twoFactor": erased(ofUser("twoFactor")),
  "betterAuth.verification": erased(
    walk<"account", AuthRow>("account", {
      rows: (ctx) => authRows(ctx, "verification"),
      matches: (_ctx, row, on) => namesThePerson(row, on),
      erase: async (ctx, row) => {
        await deleteAuthRow(ctx, "verification", "_id", row._id);
        if (row.identifier?.startsWith("2fa-")) {
          const attempts = `2fa-attempts-${row.identifier}`;
          await deleteAuthRow(ctx, "verification", "identifier", attempts);
        }
      },
    }),
  ),
  "betterAuth.user": erased(
    few<"account", AuthRow>("account", {
      rows: (ctx, on) => authRows(ctx, "user", [{ field: "_id", value: on.userId }]),
    }),
  ),

  githubOAuthStates: erased(
    walk<"member", Doc<"githubOAuthStates">>("member", {
      rows: (ctx, on) =>
        ctx.db
          .query("githubOAuthStates")
          .withIndex("by_workspace", (q) => q.eq("workspaceId", on.workspaceId)),
      matches: (_ctx, row, on) =>
        row.memberId === on.memberId || row.userId === on.subject.tokenIdentifier,
      erase: deleted,
    }),
  ),
  teamMembers: erased(
    each<"member", Doc<"teamMembers">>("member", {
      rows: (ctx, on) =>
        ctx.db
          .query("teamMembers")
          .withIndex("by_ws_member", (q) =>
            q.eq("workspaceId", on.workspaceId).eq("memberId", on.memberId),
          ),
      erase: (ctx, row, on) => exit(ctx, on, "teamMember", row),
    }),
  ),
  teamJoinRequests: erased(
    each<"member", Doc<"teamJoinRequests">>("member", {
      rows: (ctx, on) =>
        ctx.db
          .query("teamJoinRequests")
          .withIndex("by_ws_member", (q) =>
            q.eq("workspaceId", on.workspaceId).eq("memberId", on.memberId),
          ),
      erase: deleted,
    }),
  ),
  issueLeases: anonymised(
    walk<"member", Doc<"issueLeases">>("member", {
      rows: (ctx, on) =>
        ctx.db
          .query("issueLeases")
          .withIndex("by_issue", (q) => q.eq("workspaceId", on.workspaceId)),
      matches: (_ctx, row, on) => row.holder?.onBehalfOfMemberId === on.memberId,
      erase: async (ctx, row, on) => {
        await cancelJob(ctx, row.expireJobId);
        const rev = row.rev + 1;
        await ctx.db.patch(row._id, {
          holder: undefined,
          tokenHash: undefined,
          expireJobId: undefined,
          rev,
          updatedAt: Date.now(),
        });
        await emit(ctx, on, {
          kind: "update",
          scopeKey: row.scopeKey as ScopeKey,
          rootKind: "issueLease",
          rootId: row.id,
          rootRev: rev,
          entityKind: "issueLease",
          entityId: row.id,
          patch: { holder: null },
        });
      },
    }),
  ),

  docs: erased(privateRoots("docs", "doc")),
  issues: erased(privateRoots("issues", "issue")),
  bodies: withRoot(),
  comments: withRoot(),
  docRevisions: withRoot(),
  docRevisionBodies: withRoot(),
  docLinks: withRoot(),
  docGrants: withRoot(),
  pullRequestLinks: withRoot(),
  issueDocLinks: withRoot(),
  ruleEvaluationState: withRoot(),
  presence: erased(
    walkRooms<"member", Doc<"docs">>("member", {
      rows: (ctx, on) =>
        ctx.db.query("docs").withIndex("by_ws_number", (q) => q.eq("workspaceId", on.workspaceId)),
      matches: async (ctx, row, on) => (await roomUsers(ctx, on, row)).mine.length > 0,
      erase: async (ctx, row, on) => {
        const { room, mine } = await roomUsers(ctx, on, row);
        for (const user of mine) await presence.removeRoomUser(ctx, room, user.userId);
      },
    }),
  ),

  changesets: erased(privateRows("changesets")),
  changesetOps: erased(privateRows("changesetOps")),
  docPublishUndos: erased(
    privateRows("docPublishUndos", (ctx, row) =>
      dropUndo(ctx, row as unknown as Doc<"docPublishUndos">),
    ),
  ),
  docDraftVersions: erased(privateRows("docDraftVersions")),
  docDraftVersionBodies: erased(privateRows("docDraftVersionBodies")),
  docFolders: erased(privateRows("docFolders")),
  labels: erased(privateRows("labels")),
  projects: erased(privateRows("projects")),
  views: erased(privateRows("views")),
  notes: erased(privateRows("notes")),
  noteBodies: erased(privateRows("noteBodies")),
  memberPrefs: erased(privateRows("memberPrefs")),
  attachments: erased(
    walk<"member", Doc<"attachments">>("member", {
      rows: (ctx, on) =>
        ctx.db
          .query("attachments")
          .withIndex("by_workspace", (q) => q.eq("workspaceId", on.workspaceId)),
      matches: (_ctx, row, on) => isUnclaimedUpload(row, on),
      erase: async (ctx, row) => {
        const key = await deleteAttachmentRow(ctx, row);
        if (key === null) return;
        await ctx.scheduler.runAfter(0, internal.attachments.deleteR2Objects, { keys: [key] });
      },
    }),
  ),
  workspaceExportFiles: erased(
    each<"workspace", Doc<"workspaceExportFiles">>("workspace", {
      rows: (ctx, on) =>
        ctx.db
          .query("workspaceExportFiles")
          .withIndex("by_ws_export", (q) => q.eq("workspaceId", on.workspaceId)),
      erase: (ctx, row) => deleteExportFile(ctx, row as ExportFile),
    }),
  ),
  rateLimits: erased(
    few<"account", RateLimit>("account", {
      rows: (ctx, on) =>
        bucketRows(ctx, async () => [
          { name: "workspaceCreates", key: on.tokenIdentifier },
          { name: "invitationCreatesByUser", key: on.tokenIdentifier },
          { name: "authTwoFactorAccount", key: on.userId },
          ...(await recipientBuckets(on.email)),
        ]),
      erase: deleted,
    }),
    few<"member", RateLimit>("member", {
      rows: (ctx, on) => bucketRows(ctx, () => memberBuckets(ctx, on)),
      erase: deleted,
    }),
  ),

  notifications: anonymised(
    each<"member", Doc<"notifications">>("member", {
      rows: (ctx, on) =>
        ctx.db
          .query("notifications")
          .withIndex("by_ws_scope", (q) =>
            q.eq("workspaceId", on.workspaceId).eq("scopeKey", on.userScope),
          ),
      erase: deleted,
    }),
    walk<"member", Doc<"notifications">>("member", {
      rows: (ctx, on) =>
        ctx.db
          .query("notifications")
          .withIndex("by_ws_scope", (q) => q.eq("workspaceId", on.workspaceId)),
      matches: (_ctx, row, on) =>
        row.scopeKey !== on.userScope && redactedNotification(row, on) !== null,
      erase: async (ctx, row, on) => {
        const changed = redactedNotification(row, on);
        if (changed === null) return;
        const rev = row.rev + 1;
        await ctx.db.patch(row._id, { ...changed, rev, updatedAt: Date.now() });
        await emit(ctx, on, {
          kind: "update",
          scopeKey: row.scopeKey as ScopeKey,
          rootKind: "notification",
          rootId: row.id,
          rootRev: rev,
          entityKind: "notification",
          entityId: row.id,
          patch: changed,
        });
      },
    }),
  ),
  operations: anonymised(
    walk<"member", Doc<"operations">>("member", {
      rows: (ctx, on) =>
        ctx.db
          .query("operations")
          .withIndex("by_ws_scope_seq", (q) => q.eq("workspaceId", on.workspaceId)),
      matches: (_ctx, row, on) => row.scopeKey === on.userScope || redactedPatch(row, on) !== null,
      erase: async (ctx, row, on) => {
        if (row.scopeKey === on.userScope) return await ctx.db.delete(row._id);
        const patch = redactedPatch(row, on);
        if (patch !== null) await ctx.db.patch(row._id, { patch });
      },
    }),
  ),
  externalIdentities: erased(
    each<"member", Doc<"externalIdentities">>("member", {
      rows: (ctx, on) =>
        ctx.db
          .query("externalIdentities")
          .withIndex("by_ws_member", (q) =>
            q.eq("workspaceId", on.workspaceId).eq("memberId", on.memberId),
          ),
      erase: (ctx, row, on) => exit(ctx, on, "externalIdentity", row),
    }),
  ),
  scopeSequences: erased(privateRows("scopeSequences")),
  agents: anonymised(
    walk<"member", Doc<"agents">>("member", {
      rows: (ctx, on) =>
        ctx.db
          .query("agents")
          .withIndex("by_ws_member", (q) =>
            q.eq("workspaceId", on.workspaceId).eq("delegatingMemberId", on.memberId),
          ),
      matches: (_ctx, row) => row.status !== "archived" || row.name !== DELETED_AGENT_NAME,
      erase: async (ctx, row) => {
        await ctx.db.patch(row._id, {
          status: "archived",
          name: DELETED_AGENT_NAME,
          rev: row.rev + 1,
          updatedAt: Date.now(),
        });
      },
    }),
  ),
  agentKeys: {
    rule: "revoked, label dropped",
    sources: [
      walk<"member", Doc<"agentKeys">>("member", {
        rows: (ctx, on) =>
          ctx.db
            .query("agentKeys")
            .withIndex("by_ws_agent", (q) => q.eq("workspaceId", on.workspaceId)),
        matches: (_ctx, row, on) =>
          on.agentIds.has(row.agentId) && (row.revokedAt === undefined || row.label !== undefined),
        erase: async (ctx, row) => {
          await ctx.db.patch(row._id, {
            revokedAt: row.revokedAt ?? Date.now(),
            label: undefined,
          });
        },
      }),
    ],
  },

  workspaces: WORKSPACE_CONTENT,
  teams: WORKSPACE_CONTENT,
  statuses: WORKSPACE_CONTENT,
  sprints: WORKSPACE_CONTENT,
  automationRules: WORKSPACE_CONTENT,
  repoLinks: WORKSPACE_CONTENT,
  githubInstallations: kept("kept: the workspace's GitHub connection"),
  installationRepos: NO_PERSON,
  githubInstallationTokens: NO_PERSON,
  pullRequestSyncCursors: NO_PERSON,
  linearImportMap: NO_PERSON,
  issueCounters: NO_PERSON,
  docCounters: NO_PERSON,
  workspaceQuotas: NO_PERSON,
  workspaceStorage: NO_PERSON,
  externalEvents: NO_PERSON,
  webhookDeliveryCursors: NO_PERSON,
  webhookRedeliveries: NO_PERSON,
  auditEvents: kept("kept: the security log holds opaque ids only"),
  accountDeletions: kept("kept: opaque ids, so an old token stays refused"),
} satisfies Record<PersonStore, PersonRule>;

export const PERSON_SOURCES: { id: string; store: PersonStore; source: Source }[] = (
  Object.entries(PERSON_MANIFEST) as [PersonStore, PersonRule][]
).flatMap(([store, { sources }]) =>
  sources.map((entry, index) => ({ id: `${store}#${index}`, store, source: entry })),
);
