// The data beside Home's panel: the counts of its filters and the member's pins. It reads two
// small snapshots (the member's issues, and the day groups Today already reads) rather than the
// whole of Home, because the shell keeps it mounted on every screen.
import { useMemo } from "react";
import type { ILocalStore } from "@rumik/domain/repositories";
import { useReplicaSnapshot } from "./hooks";
import { useHomePins, type HomePin } from "./home-pins";
import { useMyDay } from "./my-day";

/** The counts beside Home's panel filters; a count is absent until the replica can answer. */
export type HomePanelCounts = Partial<{ today: number; assigned: number; created: number }>;

type CountsSnapshot = { assigned: number; created: number } | undefined;

const COUNT_TABLES = ["$access", "$cursors", "teams", "statuses", "issues"] as const;

/**
 * Open issues assigned to the member and created by them, across every team they are in. Waits
 * for the `ws`, `user:` and team scopes, as Home does, so a half-downloaded team never shows a
 * wrong number.
 */
export async function readHomeCountsSnapshot(store: ILocalStore): Promise<CountsSnapshot> {
  const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
  if (access === null) return undefined;
  const userScope = access.scopes.find((scope) => scope.startsWith("user:"));
  const isReady = (scope: string) => access.scopes.includes(scope) && cursors[scope] !== undefined;
  if (userScope === undefined || !isReady(userScope) || !isReady("ws")) return undefined;
  const teamScopes = access.scopes.filter((scope) => scope.startsWith("team:"));
  if (!teamScopes.every(isReady)) return undefined;
  const memberId = userScope.slice("user:".length);
  const teamRows = await store.listRows("teams", { scopeKey: "ws" });
  const liveTeamIds = new Set(
    teamRows.filter((row) => row.data.archivedAt === undefined).map((row) => row.id),
  );
  let assigned = 0;
  let created = 0;
  for (const scopeKey of teamScopes) {
    if (!liveTeamIds.has(scopeKey.slice("team:".length))) continue;
    const [statuses, issues] = await Promise.all([
      store.listRows("statuses", { scopeKey }),
      store.listRows("issues", { scopeKey }),
    ]);
    const closed = new Set(
      statuses
        .filter((row) => row.data.category === "completed" || row.data.category === "canceled")
        .map((row) => row.id),
    );
    for (const row of issues) {
      const { data } = row;
      if (data.archivedAt !== undefined || closed.has(String(data.statusId))) continue;
      if (data.assigneeMemberId === memberId) assigned += 1;
      const actor = data.createdBy as { kind?: unknown; id?: unknown } | null | undefined;
      if (actor?.kind === "member" && actor.id === memberId) created += 1;
    }
  }
  return { assigned, created };
}

/**
 * Home's panel data: the filter counts and the member's pins. Pass `isAdminOnWeb` on the web for
 * an owner or admin, who reads any team without a warm scope.
 */
export function useHomePanel(
  options: { isAdminOnWeb?: boolean; presetLabels?: Readonly<Record<string, string>> } = {},
): {
  counts: HomePanelCounts;
  pins: HomePin[];
} {
  const snapshot = useReplicaSnapshot("home-counts", readHomeCountsSnapshot, COUNT_TABLES);
  const today = useMyDay("today");
  const pins = useHomePins(options);
  const counts = useMemo<HomePanelCounts>(() => {
    const result: HomePanelCounts = {};
    if (snapshot !== undefined) {
      result.assigned = snapshot.assigned;
      result.created = snapshot.created;
    }
    if (today.state === "ready") {
      // Overdue and due today; the "tomorrow" group is a look ahead, not today's work.
      result.today = today.groups
        .filter((group) => group.kind !== "tomorrow")
        .reduce((total, group) => total + group.items.length, 0);
    }
    return result;
  }, [snapshot, today]);
  return { counts, pins };
}
