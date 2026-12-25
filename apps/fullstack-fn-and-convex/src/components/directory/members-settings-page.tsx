import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { MembersSettings, type InviteInput, type MemberRoleValue } from "@rumik/web-ui";
import { buildJoinLink, ByocError, validateServerOrigin } from "@rumik/application/byoc";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useWorkspaceDirectory } from "@rumik/sync-react";

import { env } from "@/env/client";
import { errorMessage } from "@/lib/convex-errors";
import { CAPABILITIES, useDirectoryAction, useWorkspaceAgents } from "./directory-support";

const DAY_MS = 24 * 60 * 60 * 1000;

function expiryOf(expiresAt: number): string {
  const days = Math.max(1, Math.ceil((expiresAt - Date.now()) / DAY_MS));
  return `Expires in ${days} ${days === 1 ? "day" : "days"}.`;
}

/**
 * Members settings of the web app: the shared screen, with today's server calls. The viewer's
 * role decides what is shown (an ordinary member only reads the list) and the server still
 * refuses anything the role does not allow.
 */
export function MembersSettingsPage({
  workspaceId,
  role,
  target,
  targetKey,
}: {
  workspaceId: string;
  role: MemberRoleValue;
  /** The setting the address points at, to light it: `members` or `invitations`. */
  target?: string | null;
  targetKey?: unknown;
}) {
  const isAdmin = role !== "member";
  const members = useQuery(convexQuery(api.members.listMembers, { workspaceId }));
  const details = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const teams = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const invitations = useQuery(
    convexQuery(api.invitations.listInvitations, isAdmin ? { workspaceId } : "skip"),
  );
  const agents = useWorkspaceAgents(workspaceId);
  const directory = useWorkspaceDirectory({ agents });
  const updateRole = useMutation(api.members.updateMemberRole);
  const suspend = useMutation(api.members.suspendMember);
  const reactivate = useMutation(api.members.reactivateMember);
  const remove = useMutation(api.members.removeMember);
  const create = useMutation(api.invitations.createInvitation);
  const revoke = useMutation(api.invitations.revokeInvitation);
  const [createdInvite, setCreatedInvite] = useState<{ email: string; link: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const directoryAction = useDirectoryAction();

  const run = async (action: () => Promise<unknown>): Promise<boolean> => {
    setError(null);
    let ok = false;
    const ran = await directoryAction(async () => {
      try {
        await action();
        ok = true;
      } catch (failure) {
        setError(failure instanceof ByocError ? failure.message : errorMessage(failure));
      }
    });
    return ran && ok;
  };

  const teamOptions = (teams.data ?? []).map((team) => ({
    id: team.teamId,
    key: team.key,
    name: team.name,
  }));
  const teamsOf = new Map(
    directory.state === "ready"
      ? directory.members.map((member) => [
          member.id,
          member.teams.map((team) => ({ id: team.id, key: team.key })),
        ])
      : [],
  );

  return (
    <MembersSettings
      viewerId={details.data?.me.memberId ?? ""}
      viewerRole={role}
      members={(members.data ?? []).map((member) => ({
        id: member.memberId,
        displayName: member.displayName,
        ...(member.email === null ? {} : { email: member.email }),
        role: member.role,
        status: member.status === "suspended" ? "suspended" : "active",
        teams: teamsOf.get(member.memberId) ?? [],
      }))}
      {...(agents === undefined ? {} : { agentCount: agents.length })}
      invitationsState={
        invitations.data !== undefined ? "ready" : invitations.isError ? "error" : "loading"
      }
      invitations={(invitations.data ?? []).map((invitation) => ({
        id: invitation.invitationId,
        email: invitation.email,
        role: invitation.role === "admin" ? "admin" : "member",
        teams: invitation.teams.map((team) => ({
          id: team.teamId,
          key: teamOptions.find((option) => option.id === team.teamId)?.key ?? team.name,
        })),
        expired: invitation.expired,
        expiresLabel: expiryOf(invitation.expiresAt),
        invitedBy: invitation.invitedBy,
      }))}
      teamOptions={teamOptions}
      target={target}
      targetKey={targetKey}
      copy={{ invite: "Invite people" }}
      roleMenu
      createdLink={createdInvite?.link ?? null}
      createdNotice={
        createdInvite === null
          ? null
          : `Invitation created for ${createdInvite.email}. An email is sent when email delivery is enabled on this deployment, or you can copy and share the link directly:`
      }
      error={error}
      capabilities={CAPABILITIES}
      onInvite={(input: InviteInput) =>
        run(async () => {
          // Validate the deployment origin before creating anything, so an invalid link target
          // cannot leave an invitation committed with no copyable link.
          const serverOrigin = validateServerOrigin(env.VITE_CONVEX_SITE_URL).origin;
          const { token } = await create({ workspaceId, ...input });
          const link = buildJoinLink({ serverOrigin, token });
          setCreatedInvite({ email: input.email, link });
          toast.success(
            `Invitation created for ${input.email}. An email is sent if email delivery is enabled; you can also copy the invite link on this page.`,
          );
        })
      }
      onChangeRole={(memberId, next) =>
        void run(() => updateRole({ workspaceId, memberId, role: next }))
      }
      onSuspend={(memberId) => void run(() => suspend({ workspaceId, memberId }))}
      onReactivate={(memberId) => void run(() => reactivate({ workspaceId, memberId }))}
      onRemove={(memberId) => void run(() => remove({ workspaceId, memberId }))}
      onRevokeInvitation={(invitationId) => void run(() => revoke({ workspaceId, invitationId }))}
      onCopyLink={(link) => {
        // A copy writes to the local clipboard, not the server: it still works offline.
        void navigator.clipboard.writeText(link).then(
          () => toast.success("Link copied"),
          (failure) => toast.error(errorMessage(failure)),
        );
      }}
    />
  );
}
