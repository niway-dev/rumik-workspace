import { useState } from "react";
import { MembersSettings, type InviteInput, type MemberRoleValue } from "@rumik/web-ui";
import { buildJoinLink, ByocError, validateServerOrigin } from "@rumik/application/byoc";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useWorkspaceDirectory } from "@rumik/sync-react";
import { errorMessage } from "@rumik/convex-api/convex/lib/errors";
import { useLiveQuery } from "@/features/docs/use-live-query";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";
import { CAPABILITIES, useAction, useIsOnline, useWorkspaceAgents } from "./directory-support";

/**
 * Members settings of the desktop, the same shared screen as the web with the same server calls:
 * invite, change a role, suspend, reactivate and remove. The list, the teams and the viewer's
 * role come from the replica (so a member still reads them offline); emails and pending
 * invitations come from the server and need a connection. The viewer's role decides what is shown
 * and the server still refuses anything the role does not allow.
 */
export function DesktopMembersSettings({
  workspaceId,
  siteUrl,
}: {
  workspaceId: string;
  /** The active deployment's Convex site origin, the validated target of a v2 invite link. */
  siteUrl: string;
}) {
  const client = useConvexClient();
  const online = useIsOnline();
  const agents = useWorkspaceAgents(workspaceId);
  const directory = useWorkspaceDirectory({ agents });
  const viewerRole: MemberRoleValue =
    directory.state === "ready" ? directory.viewer.role : "member";
  const isAdmin = viewerRole !== "member";
  const listed = useLiveQuery(api.members.listMembers, online ? { workspaceId } : "skip");
  const invitations = useLiveQuery(
    api.invitations.listInvitations,
    online && isAdmin ? { workspaceId } : "skip",
  );
  const [createdLink, setCreatedLink] = useState<string | null>(null);
  const { error, run } = useAction();

  if (directory.state !== "ready") return null;

  const emailOf = new Map((listed ?? []).map((member) => [member.memberId, member.email]));
  const teamOptions = directory.teams.map((team) => ({
    id: team.id,
    key: team.key,
    name: team.name,
  }));
  const keyOf = (teamId: string, fallback: string) =>
    teamOptions.find((option) => option.id === teamId)?.key ?? fallback;

  return (
    <MembersSettings
      viewerId={directory.viewer.memberId}
      viewerRole={viewerRole}
      members={directory.members.map((member) => {
        const email = emailOf.get(member.id);
        return {
          id: member.id,
          displayName: member.displayName,
          ...(email === undefined || email === null ? {} : { email }),
          role: member.role,
          status: member.status,
          teams: member.teams.map((team) => ({ id: team.id, key: team.key })),
        };
      })}
      {...(agents === undefined ? {} : { agentCount: agents.length })}
      invitationsState={online ? (invitations === undefined ? "loading" : "ready") : "unavailable"}
      invitations={(invitations ?? []).map((invitation) => ({
        id: invitation.invitationId,
        email: invitation.email,
        role: invitation.role === "admin" ? "admin" : "member",
        teams: invitation.teams.map((team) => ({
          id: team.teamId,
          key: keyOf(team.teamId, team.name),
        })),
        expired: invitation.expired,
        invitedBy: invitation.invitedBy,
      }))}
      teamOptions={teamOptions}
      createdLink={createdLink}
      error={error}
      capabilities={CAPABILITIES}
      // A refusal is thrown, not kept in `error`: the dialog is modal, so it shows the message
      // itself and keeps what was typed.
      onInvite={async (input: InviteInput) => {
        if (!online) throw new Error("This needs a connection.");
        try {
          // Validate the deployment origin before creating anything, so an invalid link target
          // cannot leave an invitation committed with no copyable link.
          const serverOrigin = validateServerOrigin(siteUrl).origin;
          const { token } = await client.mutation(api.invitations.createInvitation, {
            workspaceId,
            ...input,
          });
          setCreatedLink(buildJoinLink({ serverOrigin, token }));
        } catch (failure) {
          throw new Error(failure instanceof ByocError ? failure.message : errorMessage(failure));
        }
      }}
      onChangeRole={(memberId, role) =>
        void run(() =>
          client.mutation(api.members.updateMemberRole, { workspaceId, memberId, role }),
        )
      }
      onSuspend={(memberId) =>
        void run(() => client.mutation(api.members.suspendMember, { workspaceId, memberId }))
      }
      onReactivate={(memberId) =>
        void run(() => client.mutation(api.members.reactivateMember, { workspaceId, memberId }))
      }
      onRemove={(memberId) =>
        void run(() => client.mutation(api.members.removeMember, { workspaceId, memberId }))
      }
      onRevokeInvitation={(invitationId) =>
        void run(() =>
          client.mutation(api.invitations.revokeInvitation, { workspaceId, invitationId }),
        )
      }
      // Copying needs no connection, so it does not go through `run`.
      onCopyLink={(link) => void navigator.clipboard.writeText(link).catch(() => undefined)}
    />
  );
}
