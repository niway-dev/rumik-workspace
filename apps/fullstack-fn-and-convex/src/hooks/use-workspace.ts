import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { api } from "@rumik/convex-api/convex/_generated/api";

type WorkspaceRole = "owner" | "admin" | "member";

export type WorkspaceState =
  | { status: "loading" }
  | { status: "missing" }
  | { status: "ready"; workspaceId: string; role: WorkspaceRole };

/** Finds `slug` among the caller's workspaces; `loading` while the live query has no data yet. */
export function useWorkspaceBySlug(slug: string): WorkspaceState {
  const { data } = useQuery(convexQuery(api.workspaces.listMyWorkspaces, {}));
  if (data === undefined) return { status: "loading" };
  const found = data.find((workspace) => workspace.slug === slug);
  if (found === undefined) return { status: "missing" };
  return { status: "ready", workspaceId: found.workspaceId, role: found.role };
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
      isMember: boolean;
      myRole: "lead" | "member" | null;
    };

/** Finds `key` among the workspace's teams (`listTeams`). */
export function useTeamByKey(workspaceId: string, key: string): TeamState {
  const { data } = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  if (data === undefined) return { status: "loading" };
  const found = data.find((team) => team.key === key);
  if (found === undefined) return { status: "missing" };
  return { status: "ready", ...found };
}
