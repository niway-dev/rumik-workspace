import { newLogicalId, scopeKey } from "@rumik/domain/scope";
import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Id, TableNames } from "./_generated/dataModel";
import {
  internalAction,
  internalMutation,
  internalQuery,
  type ActionCtx,
  type DatabaseReader,
} from "./_generated/server";
import {
  findConfirmedUser,
  findMemberships,
  findTombstone,
  normaliseEmail,
} from "./accountDeletion";
import { deleteExportFile } from "./lib/attachmentGc";
import { operatorAuditActor, writeAuditEvent } from "./lib/auditLog";
import { BATCH_ROWS } from "./lib/batchBudget";
import { appError } from "./lib/errors";
import { erasureOverlaps } from "./lib/personRedaction";
import { MANIFEST_TABLES, ruleOf } from "./lib/workspaceManifest";
import { findWorkspaceById } from "./workspaceDeletion";
import { toLine } from "./workspaceExport";

// See docs/features/data-export-and-deletion.md.

const EXPORT_PAGE = { numItems: 50, maximumBytesRead: 4 * 1024 * 1024 };
const PRIVATE_SCOPE_PREFIX = "user:";
const LISTED_EXPORTS = 100;
const PRIVATE_TABLES = [
  "docFolders",
  "labels",
  "projects",
  "views",
  "notes",
  "noteBodies",
  "memberPrefs",
  "notifications",
  "changesets",
  "changesetOps",
  "docPublishUndos",
  "docDraftVersions",
  "docDraftVersionBodies",
] as const;
type PrivateTable = (typeof PRIVATE_TABLES)[number];

const isPrivateTable = (table: TableNames): table is PrivateTable =>
  (PRIVATE_TABLES as readonly TableNames[]).includes(table);

type Actor = { kind: string; id: string };
type Row = Record<string, unknown> & {
  id?: string;
  memberId?: string;
  delegatingMemberId?: string;
  agentId?: string;
  scopeKey?: string;
  rootKind?: "doc" | "issue";
  rootId?: string;
  createdBy?: Actor;
  author?: Actor;
  updatedBy?: Actor;
  uploadedBy?: Actor;
};

type Person = {
  workspaceId: string;
  memberId: string;
  userScope: string;
  agentIds: ReadonlySet<string>;
};

const wrote = (actor: Actor | undefined, person: Person) =>
  actor !== undefined && (actor.id === person.memberId || person.agentIds.has(actor.id));

const inPrivateScope = (row: Row, person: Person) => row.scopeKey === person.userScope;
const ofMember = (row: Row, person: Person) => row.memberId === person.memberId;
const isPrivate = (row: Row) => row.scopeKey?.startsWith(PRIVATE_SCOPE_PREFIX) === true;
const ownRoot = (row: Row, person: Person) =>
  inPrivateScope(row, person) || (!isPrivate(row) && wrote(row.createdBy, person));

async function findRoot(db: DatabaseReader, row: Row, person: Person): Promise<Row | null> {
  if (row.rootId === undefined) return null;
  const rootId = row.rootId;
  const root = await db
    .query(row.rootKind === "issue" ? "issues" : "docs")
    .withIndex("by_logical_id", (q) => q.eq("id", rootId))
    .first();
  return root !== null && root.workspaceId === person.workspaceId ? root : null;
}

type Belongs = (db: DatabaseReader, row: Row, person: Person) => boolean | Promise<boolean>;

const ofPrivateRoot: Belongs = async (db, row, person) => {
  const root = await findRoot(db, row, person);
  return root !== null && inPrivateScope(root, person);
};

const EXPORTED: Partial<Record<TableNames, Belongs>> = {
  members: (_db, row, person) => row.id === person.memberId,
  teamMembers: (_db, row, person) => ofMember(row, person),
  teamJoinRequests: (_db, row, person) => ofMember(row, person),
  externalIdentities: (_db, row, person) => ofMember(row, person),
  agents: (_db, row, person) => row.delegatingMemberId === person.memberId,
  agentKeys: (_db, row, person) => person.agentIds.has(row.agentId ?? ""),
  docs: (_db, row, person) => ownRoot(row, person),
  issues: (_db, row, person) => ownRoot(row, person),
  bodies: async (db, row, person) => {
    const root = await findRoot(db, row, person);
    if (root === null) return false;
    if (isPrivate(root)) return inPrivateScope(root, person);
    // Keep shared text to its last writer: docs/features/data-export-and-deletion.md
    return wrote(row.updatedBy, person);
  },
  comments: async (db, row, person) =>
    wrote(row.author, person) || (await ofPrivateRoot(db, row, person)),
  docRevisions: async (db, row, person) =>
    wrote(row.author, person) || (await ofPrivateRoot(db, row, person)),
  docRevisionBodies: async (db, row, person) => {
    const revisionId = String(row["revisionId"]);
    const revision = await db
      .query("docRevisions")
      .withIndex("by_logical_id", (q) => q.eq("id", revisionId))
      .first();
    if (revision?.workspaceId !== person.workspaceId) return false;
    return wrote(revision.author, person) || (await ofPrivateRoot(db, row, person));
  },
  attachments: (_db, row, person) => wrote(row.uploadedBy, person),
  ...Object.fromEntries(
    PRIVATE_TABLES.map((table) => [
      table,
      (_db: DatabaseReader, row: Row, person: Person) => inPrivateScope(row, person),
    ]),
  ),
};

const rootReference = ({ id, number, createdBy, createdAt }: Row) =>
  JSON.stringify({ id, number, createdBy, createdAt });

function lineOf(table: TableNames, row: Row, person: Person): string {
  const sharedRoot = (table === "docs" || table === "issues") && !inPrivateScope(row, person);
  return sharedRoot ? rootReference(row) : toLine(table, row as never);
}

const EXPORTED_TABLES = MANIFEST_TABLES.filter((table) => table in EXPORTED);

export const listPlaces = internalQuery({
  args: { userId: v.string(), email: v.string() },
  handler: async (ctx, { userId, email }) => {
    if ((await findTombstone(ctx.db, userId)) !== null) {
      throw appError("CONFLICT", "This account is being deleted");
    }
    const places: { workspaceId: string; memberId: string }[] = [];
    for (const member of await findMemberships(ctx, userId, email)) {
      const workspace = await findWorkspaceById(ctx.db, member.workspaceId);
      if (workspace === null || workspace.deletion?.purgingAt !== undefined) continue;
      places.push({ workspaceId: member.workspaceId, memberId: member.id });
    }
    return places;
  },
});

export const exportPage = internalQuery({
  args: {
    workspaceId: v.string(),
    memberId: v.string(),
    table: v.string(),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args): Promise<{ lines: string[]; cursor: string; isDone: boolean }> => {
    const { workspaceId, memberId } = args;
    const table = args.table as TableNames;
    const rule = ruleOf(table);
    const belongs = EXPORTED[table];
    if (!("rows" in rule) || belongs === undefined) return { lines: [], cursor: "", isDone: true };
    const agents = await ctx.db
      .query("agents")
      .withIndex("by_ws_member", (q) =>
        q.eq("workspaceId", workspaceId).eq("delegatingMemberId", memberId),
      )
      .collect();
    const person: Person = {
      workspaceId,
      memberId,
      userScope: scopeKey.user(memberId),
      agentIds: new Set(agents.map((agent) => agent.id)),
    };
    const rows = isPrivateTable(table)
      ? ctx.db
          .query(table)
          .withIndex("by_ws_scope", (q) =>
            q.eq("workspaceId", workspaceId).eq("scopeKey", person.userScope),
          )
      : rule.rows(ctx.db, workspaceId);
    const result = await rows.paginate({ ...EXPORT_PAGE, cursor: args.cursor });
    const lines: string[] = [];
    for (const row of result.page as unknown as Row[]) {
      if (await belongs(ctx.db, row, person)) lines.push(lineOf(table, row, person));
    }
    return { lines, cursor: result.continueCursor, isDone: result.isDone };
  },
});

export const listAccountExports = internalQuery({
  args: { userId: v.string() },
  handler: async (ctx, { userId }) => {
    const found: { exportId: string; createdAt: number }[] = [];
    let after = "";
    while (found.length < LISTED_EXPORTS) {
      const file = await ctx.db
        .query("accountExportFiles")
        .withIndex("by_user_export", (q) => q.eq("userId", userId).gt("exportId", after))
        .first();
      if (file === null) break;
      after = file.exportId;
      found.push({ exportId: file.exportId, createdAt: file.createdAt });
    }
    return found;
  },
});

export const recordFile = internalMutation({
  args: {
    userId: v.string(),
    workspaceId: v.optional(v.string()),
    exportId: v.string(),
    storageId: v.id("_storage"),
    table: v.string(),
    page: v.number(),
    rows: v.number(),
    startedAt: v.number(),
  },
  handler: async (ctx, { startedAt, ...file }): Promise<boolean> => {
    const workspace =
      file.workspaceId === undefined ? null : await findWorkspaceById(ctx.db, file.workspaceId);
    const goingAway =
      (await findTombstone(ctx.db, file.userId)) !== null ||
      (file.workspaceId !== undefined &&
        (workspace === null ||
          workspace.deletion?.purgingAt !== undefined ||
          (await erasureOverlaps(ctx.db, file.workspaceId, startedAt))));
    if (goingAway) {
      await ctx.storage.delete(file.storageId);
      return false;
    }
    await ctx.db.insert("accountExportFiles", { ...file, createdAt: Date.now() });
    return true;
  },
});

export const recordExported = internalMutation({
  args: { userId: v.string(), operatorEmail: v.optional(v.string()) },
  handler: async (ctx, { userId, operatorEmail }): Promise<null> => {
    await writeAuditEvent(ctx.db, {
      action: "account.exported",
      actor: await operatorAuditActor(operatorEmail),
      target: { kind: "account", id: userId },
      outcome: "success",
    });
    return null;
  },
});

type ExportedFile = {
  table: string;
  workspaceId?: string;
  page: number;
  rows: number;
  storageId: Id<"_storage">;
};
type ExportResult = {
  userId: string;
  dryRun: boolean;
  counts: Record<string, number>;
  exportId?: string;
  files?: ExportedFile[];
};

export const exportAccount = internalAction({
  args: {
    email: v.string(),
    confirmEmail: v.optional(v.string()),
    operatorEmail: v.optional(v.string()),
  },
  handler: async (ctx, args): Promise<ExportResult> => {
    const user = await findConfirmedUser(ctx, args);
    const userId = user._id;
    const places: { workspaceId: string; memberId: string }[] = await ctx.runQuery(
      internal.accountExport.listPlaces,
      { userId, email: normaliseEmail(args.email) },
    );
    const dryRun = args.confirmEmail === undefined;
    const exportId = newLogicalId();
    const startedAt = Date.now();
    const counts: Record<string, number> = {};
    const files: ExportedFile[] = [];

    const write = async (table: string, lines: string[], workspaceId?: string) => {
      counts[table] = (counts[table] ?? 0) + lines.length;
      if (lines.length === 0 || dryRun) return;
      const storageId = await ctx.storage.store(
        new Blob([`${lines.join("\n")}\n`], { type: "application/x-ndjson" }),
      );
      const page = files.filter((f) => f.table === table && f.workspaceId === workspaceId).length;
      const file = { table, workspaceId, page, rows: lines.length, storageId };
      const recorded: boolean = await ctx.runMutation(internal.accountExport.recordFile, {
        userId,
        exportId,
        startedAt,
        ...file,
      });
      if (!recorded) {
        const written = files.length === 0 ? "" : `. Delete what was written: export ${exportId}`;
        throw appError("CONFLICT", `The data is being deleted, so the export stopped${written}`);
      }
      files.push(file);
    };

    const { email, name, emailVerified, createdAt } = user;
    const profile = { id: userId, email, name, emailVerified, createdAt };
    await write("profile", [JSON.stringify(profile)]);
    for (const { workspaceId, memberId } of places) {
      for (const table of EXPORTED_TABLES) {
        let cursor: string | null = null;
        for (;;) {
          const result: { lines: string[]; cursor: string; isDone: boolean } = await ctx.runQuery(
            internal.accountExport.exportPage,
            { workspaceId, memberId, table, cursor },
          );
          await write(table, result.lines, workspaceId);
          cursor = result.cursor;
          if (result.isDone) break;
        }
      }
    }

    // By email, also from workspaces where this person is not a member.
    let after: string | null = null;
    for (;;) {
      const result: { people: object[]; cursor: string; isDone: boolean } = await ctx.runQuery(
        internal.importedPeople.personalDataPage,
        { email: normaliseEmail(args.email), cursor: after },
      );
      await write(
        "importedPeople",
        result.people.map((person) => JSON.stringify(person)),
      );
      after = result.cursor;
      if (result.isDone) break;
    }

    if (dryRun) return { userId, dryRun, counts };
    await ctx.runMutation(internal.accountExport.recordExported, {
      userId,
      operatorEmail: args.operatorEmail,
    });
    return { userId, dryRun, counts, exportId, files };
  },
});

export const deleteExportBatch = internalMutation({
  args: { userId: v.string(), exportId: v.string() },
  handler: async (ctx, { userId, exportId }): Promise<number> => {
    const files = await ctx.db
      .query("accountExportFiles")
      .withIndex("by_user_export", (q) => q.eq("userId", userId).eq("exportId", exportId))
      .take(BATCH_ROWS);
    for (const file of files) await deleteExportFile(ctx, file);
    return files.length;
  },
});

export const deleteAccountExport = internalAction({
  args: { userId: v.string(), exportId: v.string() },
  handler: async (ctx: ActionCtx, args): Promise<{ files: number }> => {
    let files = 0;
    for (;;) {
      const batch: number = await ctx.runMutation(internal.accountExport.deleteExportBatch, args);
      files += batch;
      if (batch < BATCH_ROWS) break;
    }
    if (files === 0) throw appError("NOT_FOUND", "Export not found");
    return { files };
  },
});
