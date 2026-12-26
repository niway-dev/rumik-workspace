import { api } from "@rumik/convex-api/convex/_generated/api";
import { useReplicaRows } from "@rumik/sync-react";
import { TeamMembersSettings } from "@rumik/web-ui";
import { useLiveQueryState } from "@/features/docs/use-live-query";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { SettingsFrame, useSettingsWrites, type TeamPageProps } from "./team-frame";

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/**
 * A team's Members page. The roster is in the replica; the join requests are not, so they need a
 * connection.
 */
export function DesktopTeamMembers({ workspaceId, team, canManage }: TeamPageProps) {
  const client = useConvexClient();
  const { copy, online, error, run, clear } = useSettingsWrites();
  const teamMembers = useReplicaRows("teamMembers");
  const members = useReplicaRows("members");
  const requests = useLiveQueryState(
    api.joinRequests.listTeamJoinRequests,
    canManage && online ? { workspaceId, teamId: team.id } : "skip",
  );
  const teamId = team.id;

  const people = new Map(
    (members ?? [])
      .filter((row) => row.data.status === "active" || row.data.status === "suspended")
      .map((row) => [row.id, { displayName: text(row.data.displayName), status: row.data.status }]),
  );
  const roster =
    teamMembers === undefined || members === undefined
      ? undefined
      : teamMembers
          .filter((row) => row.data.teamId === teamId && row.data.archivedAt === undefined)
          .flatMap((row) => {
            const id = text(row.data.memberId);
            const person = people.get(id);
            const role = row.data.role === "lead" ? ("lead" as const) : ("member" as const);
            return person === undefined ? [] : [{ id, displayName: person.displayName, role }];
          })
          .sort((a, b) => a.displayName.localeCompare(b.displayName));
  const inTeam = new Set((roster ?? []).map((member) => member.id));
  const candidates = [...people]
    .filter(([id, person]) => person.status === "active" && !inTeam.has(id))
    .map(([id, person]) => ({ id, displayName: person.displayName }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));

  return (
    <SettingsFrame error={error} onDismiss={clear}>
      <TeamMembersSettings
        teamName={team.name}
        canRead
        canManage={canManage}
        members={roster}
        requests={
          online && !requests.failed
            ? requests.value?.map((request) => ({
                id: request.requestId,
                displayName: request.displayName,
                detail: copy.asked(request.createdAt, request.message ?? null),
              }))
            : []
        }
        candidates={candidates}
        onRoleChange={(memberId, role) =>
          void run(() =>
            client.mutation(api.teams.setTeamMemberRole, { workspaceId, teamId, memberId, role }),
          )
        }
        onRemove={(memberId) =>
          void run(() =>
            client.mutation(api.teams.removeTeamMember, { workspaceId, teamId, memberId }),
          )
        }
        onAdd={(memberId) =>
          void run(() =>
            client.mutation(api.teams.addTeamMember, { workspaceId, teamId, memberId }),
          )
        }
        onDecide={(requestId, approve) =>
          void run(() =>
            client.mutation(api.joinRequests.decideJoinRequest, {
              workspaceId,
              requestId,
              approve,
            }),
          )
        }
        copy={
          online && !requests.failed
            ? copy.members
            : { ...copy.members, noRequests: online ? copy.loadFailed : copy.offlineRead }
        }
      />
    </SettingsFrame>
  );
}
