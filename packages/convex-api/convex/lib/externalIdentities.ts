/**
 * The only writers of `externalIdentities` and the deployment-wide installation lookup: they read
 * and write through the raw db because the policy denies a client every write to the identity rows
 * (a member patching their own row could claim another person's GitHub login) and hides other
 * workspaces' installations. `ctx.sys` wraps them, so only `github:confirmFlow` (a verified OAuth
 * result) and the member's own disconnect reach them, and an agent is refused first.
 */
import { newLogicalId, scopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appError } from "./errors";
import type { Access } from "./guard";
import { appendOperationWith } from "./guard";

const PROVIDER = "github";

/** The member's own live GitHub identity rows (there is at most one; a stray extra one is archived too). */
async function liveIdentities(
  db: GenericDatabaseWriter<DataModel>,
  access: Access,
): Promise<Doc<"externalIdentities">[]> {
  return (
    await db
      .query("externalIdentities")
      .withIndex("by_ws_member", (q) =>
        q.eq("workspaceId", access.workspaceId).eq("memberId", access.member.id),
      )
      .collect()
  ).filter((row) => row.provider === PROVIDER && row.archivedAt === undefined);
}

async function archiveRow(
  db: GenericDatabaseWriter<DataModel>,
  sysDb: GenericDatabaseWriter<DataModel>,
  access: Access,
  row: Doc<"externalIdentities">,
): Promise<void> {
  const now = Date.now();
  const rev = row.rev + 1;
  await db.patch(row._id, { archivedAt: now, rev, updatedAt: now });
  await appendOperationWith(sysDb, access.workspaceId, access.actor, {
    kind: "archive",
    scopeKey: scopeKey.ws(),
    rootKind: "externalIdentity",
    rootId: row.id,
    rootRev: rev,
    entityKind: "externalIdentity",
    entityId: row.id,
    patch: { archivedAt: now },
  });
}

/**
 * Links the caller's member to a verified GitHub account. The same account again only refreshes
 * its login; a different account archives the previous row first. A GitHub account already linked
 * to another active member of the workspace is `CONFLICT`: one person, one identity per workspace.
 * Each change appends a `ws` operation, so every synced client sees it.
 */
export async function upsertExternalIdentity(
  db: GenericDatabaseWriter<DataModel>,
  sysDb: GenericDatabaseWriter<DataModel>,
  access: Access,
  input: { externalUserId: string; login: string },
): Promise<{ id: string; created: boolean }> {
  const holders = await db
    .query("externalIdentities")
    .withIndex("by_provider_external", (q) =>
      q.eq("provider", PROVIDER).eq("externalUserId", input.externalUserId),
    )
    .collect();
  for (const holder of holders) {
    if (
      holder.workspaceId !== access.workspaceId ||
      holder.archivedAt !== undefined ||
      holder.memberId === access.member.id
    ) {
      continue;
    }
    const owner = await db
      .query("members")
      .withIndex("by_logical_id", (q) => q.eq("id", holder.memberId))
      .first();
    if (owner !== null && owner.status !== "removed") {
      throw appError("CONFLICT", "This GitHub account is already linked to another member.", {
        field: "githubAccount",
      });
    }
    // A removed member's row must not shadow the new holder: free the account before it is taken.
    await archiveRow(db, sysDb, access, holder);
  }

  const mine = await liveIdentities(db, access);
  const same = mine.find((row) => row.externalUserId === input.externalUserId);
  for (const row of mine) if (row !== same) await archiveRow(db, sysDb, access, row);

  const now = Date.now();
  if (same !== undefined) {
    if (same.login !== input.login) {
      const rev = same.rev + 1;
      await db.patch(same._id, { login: input.login, rev, updatedAt: now });
      await appendOperationWith(sysDb, access.workspaceId, access.actor, {
        kind: "update",
        scopeKey: scopeKey.ws(),
        rootKind: "externalIdentity",
        rootId: same.id,
        rootRev: rev,
        entityKind: "externalIdentity",
        entityId: same.id,
        patch: { login: input.login },
      });
    }
    return { id: same.id, created: false };
  }

  const row = {
    id: newLogicalId(),
    workspaceId: access.workspaceId,
    scopeKey: scopeKey.ws(),
    rev: 1,
    createdAt: now,
    updatedAt: now,
    createdBy: access.actor,
    memberId: access.member.id,
    provider: PROVIDER,
    externalUserId: input.externalUserId,
    login: input.login,
  };
  await db.insert("externalIdentities", row);
  await appendOperationWith(sysDb, access.workspaceId, access.actor, {
    kind: "create",
    scopeKey: scopeKey.ws(),
    rootKind: "externalIdentity",
    rootId: row.id,
    rootRev: 1,
    entityKind: "externalIdentity",
    entityId: row.id,
    patch: row,
  });
  return { id: row.id, created: true };
}

/** Archives the caller's own GitHub identity row, if any; never another member's. */
export async function archiveOwnExternalIdentity(
  db: GenericDatabaseWriter<DataModel>,
  sysDb: GenericDatabaseWriter<DataModel>,
  access: Access,
): Promise<boolean> {
  const mine = await liveIdentities(db, access);
  for (const row of mine) await archiveRow(db, sysDb, access, row);
  return mine.length > 0;
}

/**
 * Every `githubInstallations` row for a GitHub installation id, across workspaces: the policy db
 * shows a workspace its own rows only, and the uniqueness of a binding is deployment-wide.
 */
export async function installationBindings(
  db: GenericDatabaseWriter<DataModel>,
  installationId: string,
): Promise<{ id: string; workspaceId: string; status: Doc<"githubInstallations">["status"] }[]> {
  const rows = await db
    .query("githubInstallations")
    .withIndex("by_installation_id", (q) => q.eq("installationId", installationId))
    .collect();
  return rows.map((row) => ({ id: row.id, workspaceId: row.workspaceId, status: row.status }));
}
