import type { Actor, OperationSource, ScopeKey } from "@rumik/domain/scope";
import type { GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appendOperationWith } from "./guard";
import type { DocRemoval } from "./validators";

/** What can be in the Trash, and so can be purged. */
export type PurgeableRow = Doc<"issues"> | Doc<"docs">;

/**
 * Sets `purgingAt` and writes the root's `exit` operation in one transaction, so a row with
 * `purgingAt` has always left every replica and nothing writes a second `exit`. The exit leaves the
 * row's own scope (`fromScopeKey === scopeKey`): no scope gets an `enter`.
 */
export async function markPurging(
  db: GenericDatabaseWriter<DataModel>,
  sysDb: GenericDatabaseWriter<DataModel>,
  row: PurgeableRow,
  rootKind: "issue" | "doc",
  op: { actor: Actor; operationId: string; source?: OperationSource; onBehalfOf?: Actor },
): Promise<void> {
  const rev = row.rev + 1;
  const now = Date.now();
  await db.patch(row._id, { purgingAt: now, rev, updatedAt: now });
  await appendOperationWith(sysDb, row.workspaceId, op.actor, {
    operationId: op.operationId,
    ...(op.source === undefined ? {} : { source: op.source }),
    ...(op.onBehalfOf === undefined ? {} : { onBehalfOf: op.onBehalfOf }),
    kind: "exit",
    scopeKey: row.scopeKey as ScopeKey,
    fromScopeKey: row.scopeKey as ScopeKey,
    rootKind,
    rootId: row.id,
    rootRev: rev,
    entityKind: rootKind,
    entityId: row.id,
    patch: {},
  });
}

/**
 * The patch keys that hold a purged item's text: its own, the copies a grant or a notification
 * keeps, and the manual and inline tags.
 */
const TEXT_KEYS = new Set([
  "title",
  "slug",
  "docTitle",
  "docSlug",
  "issueTitle",
  "preview",
  "tags",
  "inlineTags",
]);

/**
 * The patch with every text key emptied at any depth (an `enter` patch nests `move`). A string
 * becomes `""` and a list `[]`, so a row built from the patch keeps its shape; `null` means "cleared"
 * on the feed and stays. Returns `null` when there was nothing to empty.
 */
export function scrubbedPatch(patch: unknown): Record<string, unknown> | null {
  let changed = false;
  const walk = (value: unknown, key?: string): unknown => {
    if (key !== undefined && TEXT_KEYS.has(key)) {
      if (typeof value === "string" && value !== "") {
        changed = true;
        return "";
      }
      if (Array.isArray(value) && value.length > 0) {
        changed = true;
        return [];
      }
      return value;
    }
    if (Array.isArray(value)) return value.map((entry) => walk(entry));
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(
      Object.entries(value).map(([name, entry]) => [name, walk(entry, name)]),
    );
  };
  const result = walk(patch) as Record<string, unknown>;
  return changed ? result : null;
}

/**
 * A `docRemoval` with every text emptied: the title becomes `""`, the team name is dropped and so is
 * the removed doc id (the purge index key), while `reason` stays for the activity entry. `null`
 * when nothing needs scrubbing.
 */
export function scrubbedDocRemoval(docRemoval: DocRemoval): DocRemoval | null {
  if (
    docRemoval.title === "" &&
    docRemoval.teamName === undefined &&
    docRemoval.docId === undefined
  ) {
    return null;
  }
  return { title: "", reason: docRemoval.reason };
}
