import { newLogicalId, scopeKey, type Actor, type OperationSource } from "@rumik/domain/scope";
import type { GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import { appendOperationWith } from "../lib/guard";

export type StatusCategory = Doc<"statuses">["category"];

/** What an agent's operations carry beside their actor. */
export type OperationStamp = { onBehalfOf?: Actor; source?: OperationSource };

/** The seven default statuses of a new team, in position order (overview decision). */
export const DEFAULT_STATUSES: readonly { name: string; category: StatusCategory }[] = [
  { name: "Backlog", category: "backlog" },
  { name: "Todo", category: "unstarted" },
  { name: "Spec Review", category: "unstarted" },
  { name: "In Progress", category: "started" },
  { name: "In Review", category: "review" },
  { name: "Done", category: "completed" },
  { name: "Canceled", category: "canceled" },
];

/**
 * Inserts the default statuses of a team through `writers.rows` and their `create` operations
 * through `writers.ops` (see `createTeamRows`). `ids` are minted by the caller so the team row can
 * already point at Backlog. Returns the statuses: a guarded `ctx.db` cannot read back a team created
 * in the same call, because its readable scopes were computed before the team existed.
 */
export async function insertDefaultStatuses(
  writers: {
    rows: GenericDatabaseWriter<DataModel>;
    ops: GenericDatabaseWriter<DataModel>;
  },
  workspaceId: string,
  actor: Actor,
  teamId: string,
  ids: readonly string[],
  stamp: OperationStamp = {},
): Promise<{ id: string; category: StatusCategory }[]> {
  const now = Date.now();
  for (const [position, preset] of DEFAULT_STATUSES.entries()) {
    const id = ids[position]!;
    const row = {
      id,
      workspaceId,
      scopeKey: scopeKey.team(teamId),
      rev: 1,
      createdAt: now,
      updatedAt: now,
      createdBy: actor,
      teamId,
      name: preset.name,
      category: preset.category,
      position,
    };
    await writers.rows.insert("statuses", row);
    await appendOperationWith(writers.ops, workspaceId, actor, {
      onBehalfOf: stamp.onBehalfOf,
      source: stamp.source,
      kind: "create",
      scopeKey: row.scopeKey,
      rootKind: "status",
      rootId: id,
      rootRev: 1,
      entityKind: "status",
      entityId: id,
      patch: row,
    });
  }
  return DEFAULT_STATUSES.map(({ category }, position) => ({ id: ids[position]!, category }));
}

/** The mint of the seven status ids, in the order of `DEFAULT_STATUSES`. */
export function mintDefaultStatusIds(): string[] {
  return DEFAULT_STATUSES.map(() => newLogicalId());
}
