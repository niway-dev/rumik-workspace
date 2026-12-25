import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { toast } from "sonner";
import { TeamMembersSettings } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import type { TeamSettingsContext } from "@/components/team-settings/team-settings-page";
import { errorMessage } from "@/lib/convex-errors";
import { formatRelative } from "@/lib/format-relative";

/** A team's Members page: the roster, its join requests and who can still be added. */
export function TeamMembers({ workspaceId, team, canManage, canRead }: TeamSettingsContext) {
  const { teamId } = team;
  const members = useQuery(
    convexQuery(api.teams.listTeamMembers, canRead ? { workspaceId, teamId } : "skip"),
  );
  const requests = useQuery(
    convexQuery(
      api.joinRequests.listTeamJoinRequests,
      canManage ? { workspaceId, teamId } : "skip",
    ),
  );
  const workspaceMembers = useQuery(
    convexQuery(api.members.listMembers, canManage ? { workspaceId } : "skip"),
  );
  const setRole = useMutation(api.teams.setTeamMemberRole);
  const removeMember = useMutation(api.teams.removeTeamMember);
  const addMember = useMutation(api.teams.addTeamMember);
  const decide = useMutation(api.joinRequests.decideJoinRequest);

  const run = async (action: () => Promise<unknown>) => {
    try {
      await action();
    } catch (error) {
      toast.error(errorMessage(error));
    }
  };

  const inTeam = new Set((members.data ?? []).map((member) => member.memberId));
  const candidates = (workspaceMembers.data ?? []).filter(
    (member) => member.status === "active" && !inTeam.has(member.memberId),
  );

  return (
    <TeamMembersSettings
      teamName={team.name}
      canRead={canRead}
      canManage={canManage}
      members={members.data?.map((member) => ({
        id: member.memberId,
        displayName: member.displayName,
        role: member.role,
      }))}
      requests={requests.data?.map((request) => ({
        id: request.requestId,
        displayName: request.displayName,
        detail: [`Asked ${formatRelative(request.createdAt, Date.now())}.`, request.message]
          .filter(Boolean)
          .join(" "),
      }))}
      candidates={candidates.map((member) => ({
        id: member.memberId,
        displayName: member.displayName,
      }))}
      onRoleChange={(memberId, role) =>
        void run(() => setRole({ workspaceId, teamId, memberId, role }))
      }
      onRemove={(memberId) => void run(() => removeMember({ workspaceId, teamId, memberId }))}
      onAdd={(memberId) => void run(() => addMember({ workspaceId, teamId, memberId }))}
      onDecide={(requestId, approve) => void run(() => decide({ workspaceId, requestId, approve }))}
    />
  );
}
