import type { ScopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appendOperationWith, type Access } from "./guard";

type Db = GenericDatabaseWriter<DataModel>;

/** Every active `docGrants` row of a doc, through the raw db (a writer who is not a grantee sees them via policy; an agent does not). */
export async function activeGrantsOf(
  db: Db,
  workspaceId: string,
  docId: string,
): Promise<Doc<"docGrants">[]> {
  const rows = await db
    .query("docGrants")
    .withIndex("by_ws_doc", (q) => q.eq("workspaceId", workspaceId).eq("docId", docId))
    .collect();
  return rows.filter((row) => row.archivedAt === undefined);
}

function opFields(access: Access) {
  return {
    ...(access.onBehalfOf === undefined ? {} : { onBehalfOf: access.onBehalfOf }),
    ...(access.source === undefined ? {} : { source: access.source }),
  };
}

/**
 * Copies the doc's title, slug, icon and status into every active grant (the shell a grantee team
 * paints), with `rev + 1` and an `update` operation on the grantee's scope. Raw db: the caller may
 * be an agent, which never writes a grant directly but whose title edit must still reach it.
 */
export async function refreshGrantSnapshots(
  db: Db,
  sysDb: Db,
  access: Access,
  doc: Doc<"docs">,
): Promise<number> {
  let changed = 0;
  for (const grant of await activeGrantsOf(db, access.workspaceId, doc.id)) {
    if (
      grant.docTitle === doc.title &&
      grant.docSlug === doc.slug &&
      grant.docIcon === doc.icon &&
      grant.docStatus === doc.status
    ) {
      continue;
    }
    const rev = grant.rev + 1;
    await db.patch(grant._id, {
      docTitle: doc.title,
      docSlug: doc.slug,
      docIcon: doc.icon,
      docStatus: doc.status,
      rev,
      updatedAt: Date.now(),
    });
    await appendOperationWith(sysDb, access.workspaceId, access.actor, {
      ...opFields(access),
      kind: "update",
      scopeKey: grant.scopeKey as ScopeKey,
      rootKind: "docGrant",
      rootId: grant.id,
      rootRev: rev,
      entityKind: "docGrant",
      entityId: grant.id,
      patch: {
        docTitle: doc.title,
        docSlug: doc.slug,
        docIcon: doc.icon ?? null,
        docStatus: doc.status,
      },
    });
    changed += 1;
  }
  return changed;
}

/**
 * Revokes a doc's active grants (all of them, or the one for `granteeTeamId`): the row is archived
 * and scrubbed (`docTitle: ""`, `docSlug: ""`, `docIcon` cleared, `docStatus: "revoked"`) so a
 * grantee's replica keeps nothing of the doc, and an `archive` operation rides the grantee's scope.
 */
export async function revokeGrants(
  db: Db,
  sysDb: Db,
  access: Access,
  docId: string,
  granteeTeamId?: string,
): Promise<number> {
  let revoked = 0;
  for (const grant of await activeGrantsOf(db, access.workspaceId, docId)) {
    if (granteeTeamId !== undefined && grant.granteeTeamId !== granteeTeamId) continue;
    const now = Date.now();
    const rev = grant.rev + 1;
    await db.patch(grant._id, {
      archivedAt: now,
      docTitle: "",
      docSlug: "",
      docIcon: undefined,
      docStatus: "revoked",
      rev,
      updatedAt: now,
    });
    await appendOperationWith(sysDb, access.workspaceId, access.actor, {
      ...opFields(access),
      kind: "archive",
      scopeKey: grant.scopeKey as ScopeKey,
      rootKind: "docGrant",
      rootId: grant.id,
      rootRev: rev,
      entityKind: "docGrant",
      entityId: grant.id,
      patch: { archivedAt: now, docTitle: "", docSlug: "", docIcon: null, docStatus: "revoked" },
    });
    revoked += 1;
  }
  return revoked;
}
