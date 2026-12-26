import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useReplicaRows, useReplicaScopes } from "@rumik/sync-react";
import { env } from "@/env/client";
import { wipeRevokedWorkspace } from "@/lib/sync/open-web-replica";
import { forgetWorkspace, readWorkspaceHint, rememberWorkspaces } from "@/lib/sync/workspace-hint";

export type WorkspaceRole = "owner" | "admin" | "member";

export type WorkspaceState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "ready"; workspaceId: string; role: WorkspaceRole };

const noopSubscribe = () => () => {};

/**
 * Finds `slug` among the caller's workspaces. While the live query has no data yet, the id the
 * last live answer gave for this slug stands in (stale-while-revalidate), so a reload of a warm
 * workspace mounts the replica and paints cached rows before Convex answers. The stand-in never
 * grants more than `member`: the live role replaces it. `loading` when there is neither. A
 * workspace the last answer listed and this one does not has its replica folder deleted.
 */
export function useWorkspaceBySlug(slug: string): WorkspaceState {
  const { data } = useQuery(convexQuery(api.workspaces.listMyWorkspaces, {}));
  const userId = useRouteContext({ strict: false, select: (context) => context.userId });
  // The server and the first client render never read storage: both render `loading`.
  const hinted = useSyncExternalStore(
    noopSubscribe,
    () =>
      userId == null
        ? null
        : readWorkspaceHint(safeLocalStorage(), env.VITE_CONVEX_URL, userId, slug),
    () => null,
  );
  useEffect(() => {
    if (data === undefined || userId == null) return;
    const removed = rememberWorkspaces(safeLocalStorage(), env.VITE_CONVEX_URL, userId, data);
    // A workspace the member no longer sees (removed or revoked while this browser was away) leaves
    // its OPFS folder behind: delete it. Never throws, and waits for any lock another tab holds.
    for (const workspaceId of removed) {
      void wipeRevokedWorkspace({ deploymentUrl: env.VITE_CONVEX_URL, userId, workspaceId });
    }
  }, [data, userId]);

  if (data === undefined) {
    return hinted === null
      ? { status: "loading" }
      : { status: "ready", workspaceId: hinted, role: "member" };
  }
  const found = data.find((workspace) => workspace.slug === slug);
  if (found === undefined) return { status: "missing" };
  return { status: "ready", workspaceId: found.workspaceId, role: found.role };
}

/** The workspace's hint is dropped when access is lost, so the next reload does not paint it. */
export function forgetWorkspaceHint(userId: string, workspaceId: string): void {
  forgetWorkspace(safeLocalStorage(), env.VITE_CONVEX_URL, userId, workspaceId);
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export type TeamState =
  | { status: "loading" }
  | { status: "missing" }
  | {
      status: "ready";
      teamId: string;
      name: string;
      key: string;
      /** Where a new issue lands; `null` for a team created before issue 11. */
      defaultStatusId: string | null;
      /** The team's own IANA zone, or `null` when it inherits the workspace's zone. */
      timezone: string | null;
      isMember: boolean;
      myRole: "lead" | "member" | null;
    };

/**
 * Finds `key` among the workspace's teams (`listTeams`). With `fromReplica`, a warm team in the
 * local replica stands in while the live query has no data yet (the issues screen paints from
 * OPFS on reload); `myRole` is then `null`, because the replica does not know the caller's
 * member id and the live answer replaces it within a round trip.
 *
 * With `followRename`, the team already found at `key` is still found once its key changes. A page
 * that renames the key hears of it before its address moves, and would otherwise read as missing.
 */
export function useTeamByKey(
  workspaceId: string,
  key: string,
  options?: { fromReplica?: boolean; followRename?: boolean },
): TeamState {
  const { data } = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const rows = useReplicaRows("teams");
  const scopes = useReplicaScopes();
  const [held, setHeld] = useState<{ workspaceId: string; key: string; teamId: string }>();
  const atKey = data?.find((team) => team.key === key);
  const isHeld = held?.workspaceId === workspaceId && held.key === key;
  // Adjusted while rendering, so the render that loses the key already knows the team.
  if (
    options?.followRename === true &&
    atKey !== undefined &&
    !(isHeld && held.teamId === atKey.teamId)
  ) {
    setHeld({ workspaceId, key, teamId: atKey.teamId });
  }
  if (data === undefined) {
    if (options?.fromReplica !== true || rows === undefined || scopes === undefined) {
      return { status: "loading" };
    }
    const row = rows.find((team) => team.data.key === key && team.data.archivedAt === undefined);
    if (row === undefined || !scopes.warm.includes(`team:${row.id}`)) {
      return { status: "loading" };
    }
    const defaultStatusId = row.data.defaultStatusId;
    return {
      status: "ready",
      teamId: row.id,
      name: typeof row.data.name === "string" ? row.data.name : key,
      key,
      defaultStatusId: typeof defaultStatusId === "string" ? defaultStatusId : null,
      timezone: typeof row.data.timezone === "string" ? row.data.timezone : null,
      isMember: true,
      myRole: null,
    };
  }
  const found = atKey ?? (isHeld ? data.find((team) => team.teamId === held.teamId) : undefined);
  if (found === undefined) return { status: "missing" };
  return { status: "ready", ...found, timezone: found.timezone ?? null };
}
