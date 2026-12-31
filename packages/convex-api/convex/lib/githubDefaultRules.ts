import { newLogicalId } from "@rumik/domain/scope";
import type { GenericDatabaseWriter } from "convex/server";
import type { DataModel, Doc } from "../_generated/dataModel";
import type { Actor } from "@rumik/domain/scope";

type Action = Doc<"automationRules">["action"];

/**
 * The starting rules of a team, in position order: a draft moves nothing, an open pull request
 * starts the issue, a reviewed one moves it to review, a closing merge completes it, a closed
 * unmerged one moves nothing. A step the team has no status for is `no_action`. The caller passes
 * `statuses` for a team it just created, whose statuses a guarded `db` cannot read yet.
 */
export async function insertDefaultRules(
  db: GenericDatabaseWriter<DataModel>,
  input: {
    workspaceId: string;
    teamId: string;
    actor: Actor;
    statuses?: readonly Pick<Doc<"statuses">, "id" | "category">[];
  },
): Promise<string[]> {
  const statuses =
    input.statuses ??
    (
      await db
        .query("statuses")
        .withIndex("by_ws_team", (q) =>
          q.eq("workspaceId", input.workspaceId).eq("teamId", input.teamId),
        )
        .collect()
    ).filter((status) => status.archivedAt === undefined);
  const first = (category: Doc<"statuses">["category"]): Action => {
    const status = statuses.find((row) => row.category === category);
    return status === undefined
      ? { kind: "no_action" }
      : { kind: "set_status", statusId: status.id };
  };
  const rules: { position: number; trigger: Doc<"automationRules">["trigger"]; action: Action }[] =
    [
      { position: 10, trigger: "all_draft", action: { kind: "no_action" } },
      { position: 20, trigger: "any_open", action: first("started") },
      { position: 30, trigger: "any_in_review", action: first("review") },
      { position: 40, trigger: "all_closing_merged", action: first("completed") },
      { position: 50, trigger: "all_closed_unmerged", action: { kind: "no_action" } },
    ];
  const now = Date.now();
  const ids: string[] = [];
  for (const rule of rules) {
    const id = newLogicalId();
    ids.push(id);
    await db.insert("automationRules", {
      id,
      workspaceId: input.workspaceId,
      teamId: input.teamId,
      provider: "github",
      trigger: rule.trigger,
      action: rule.action,
      position: rule.position,
      enabled: true,
      createdBy: input.actor,
      createdAt: now,
      updatedAt: now,
    });
  }
  return ids;
}

/**
 * Gives a team the default rules unless it ever had one, so connecting GitHub is all the setup a
 * team needs and a team that archived its rules on purpose does not get them back.
 */
export async function ensureDefaultRules(
  db: GenericDatabaseWriter<DataModel>,
  input: { workspaceId: string; teamId: string; actor: Actor },
): Promise<void> {
  if (await teamHasHadRules(db, input.workspaceId, input.teamId)) return;
  await insertDefaultRules(db, input);
}

/** Has the team ever had an automation rule? An archived one counts: switching them all off is kept. */
async function teamHasHadRules(
  db: GenericDatabaseWriter<DataModel>,
  workspaceId: string,
  teamId: string,
): Promise<boolean> {
  const row = await db
    .query("automationRules")
    .withIndex("by_ws_team", (q) => q.eq("workspaceId", workspaceId).eq("teamId", teamId))
    .first();
  return row !== null;
}

/** Does the team have any live automation rule? */
export async function teamHasRules(
  db: GenericDatabaseWriter<DataModel>,
  workspaceId: string,
  teamId: string,
): Promise<boolean> {
  const rows = await db
    .query("automationRules")
    .withIndex("by_ws_team", (q) => q.eq("workspaceId", workspaceId).eq("teamId", teamId))
    .collect();
  return rows.some((row) => row.archivedAt === undefined);
}
