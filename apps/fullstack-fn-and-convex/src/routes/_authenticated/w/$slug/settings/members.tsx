import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import {
  Badge,
  Button,
  Field,
  FieldLabel,
  Input,
  PageHeader,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";

import {
  Actions,
  FormRow,
  Grow,
  List,
  Muted,
  NativeSelect,
  PageBody,
  Row,
  Section,
} from "@/components/page";
import { useWorkspaceBySlug } from "@/hooks/use-workspace";
import { errorMessage } from "@/lib/convex-errors";

export const Route = createFileRoute("/_authenticated/w/$slug/settings/members")({
  component: MembersPage,
});

type Role = "owner" | "admin" | "member";

function MembersPage() {
  const { slug } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <Members
      key={workspace.workspaceId}
      workspaceId={workspace.workspaceId}
      role={workspace.role}
    />
  );
}

async function run(action: () => Promise<unknown>) {
  try {
    await action();
  } catch (error) {
    toast.error(errorMessage(error));
  }
}

function Members({ workspaceId, role }: { workspaceId: string; role: Role }) {
  const isAdmin = role !== "member";
  const isOwner = role === "owner";
  const members = useQuery(convexQuery(api.members.listMembers, { workspaceId }));
  const details = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const updateRole = useMutation(api.members.updateMemberRole);
  const suspend = useMutation(api.members.suspendMember);
  const reactivate = useMutation(api.members.reactivateMember);
  const remove = useMutation(api.members.removeMember);
  const myMemberId = details.data?.me.memberId;

  return (
    <>
      <PageHeader title="Members" />
      <PageBody>
        <Section title="Members">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Email</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                {isAdmin ? <TableHead>Actions</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {(members.data ?? []).map((member) => {
                const isSelf = member.memberId === myMemberId;
                return (
                  <TableRow key={member.memberId}>
                    <TableCell>{member.displayName}</TableCell>
                    <TableCell>{member.email ?? "—"}</TableCell>
                    <TableCell>
                      {isOwner && !isSelf ? (
                        <NativeSelect
                          aria-label={`Role of ${member.displayName}`}
                          value={member.role}
                          onChange={(event) =>
                            run(() =>
                              updateRole({
                                workspaceId,
                                memberId: member.memberId,
                                role: event.target.value as Role,
                              }),
                            )
                          }
                        >
                          <option value="owner">Owner</option>
                          <option value="admin">Admin</option>
                          <option value="member">Member</option>
                        </NativeSelect>
                      ) : (
                        member.role
                      )}
                    </TableCell>
                    <TableCell>
                      <Badge variant={member.status === "active" ? "secondary" : "outline"}>
                        {member.status}
                      </Badge>
                    </TableCell>
                    {isAdmin ? (
                      <TableCell>
                        {isSelf || (member.role === "owner" && !isOwner) ? null : (
                          <Actions>
                            {member.status === "suspended" ? (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                  run(() => reactivate({ workspaceId, memberId: member.memberId }))
                                }
                              >
                                Reactivate
                              </Button>
                            ) : (
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={() =>
                                  run(() => suspend({ workspaceId, memberId: member.memberId }))
                                }
                              >
                                Suspend
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                run(() => remove({ workspaceId, memberId: member.memberId }))
                              }
                            >
                              Remove
                            </Button>
                          </Actions>
                        )}
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Section>

        {isAdmin ? <Invitations workspaceId={workspaceId} isOwner={isOwner} /> : null}
      </PageBody>
    </>
  );
}

export function Invitations({ workspaceId, isOwner }: { workspaceId: string; isOwner: boolean }) {
  const invitations = useQuery(convexQuery(api.invitations.listInvitations, { workspaceId }));
  const teams = useQuery(convexQuery(api.teams.listTeams, { workspaceId }));
  const create = useMutation(api.invitations.createInvitation);
  const revoke = useMutation(api.invitations.revokeInvitation);

  const [email, setEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"admin" | "member">("member");
  const [teamIds, setTeamIds] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [createdInvite, setCreatedInvite] = useState<{ email: string; link: string } | null>(null);

  const toggleTeam = (teamId: string) =>
    setTeamIds((current) =>
      current.includes(teamId) ? current.filter((id) => id !== teamId) : [...current, teamId],
    );

  return (
    <Section title="Invitations">
      <FormRow
        onSubmit={() => {
          const targetEmail = email.trim();
          if (sending || targetEmail === "") return;
          setSending(true);
          void run(async () => {
            try {
              const { token } = await create({
                workspaceId,
                email: targetEmail,
                role: inviteRole,
                teamIds,
              });
              const inviteLink = `${window.location.origin}/invite/${token}`;
              setCreatedInvite({ email: targetEmail, link: inviteLink });
              setEmail("");
              setTeamIds([]);
              toast.success(
                `Invitation created for ${targetEmail}. An email is sent if email delivery is enabled; you can also copy the invite link below.`,
              );
            } finally {
              setSending(false);
            }
          });
        }}
      >
        <Field>
          <FieldLabel htmlFor="invite-email">Email</FieldLabel>
          <Input
            id="invite-email"
            type="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
        </Field>
        <NativeSelect
          aria-label="Role"
          value={inviteRole}
          onChange={(event) => setInviteRole(event.target.value as "admin" | "member")}
        >
          <option value="member">Member</option>
          {isOwner ? <option value="admin">Admin</option> : null}
        </NativeSelect>
        <Button type="submit" size="sm" disabled={sending}>
          {sending ? "Sending..." : "Send invite"}
        </Button>
      </FormRow>

      {(teams.data ?? []).length > 0 ? (
        <Actions>
          <Muted>Teams:</Muted>
          {(teams.data ?? []).map((team) => (
            <label key={team.teamId}>
              <input
                type="checkbox"
                checked={teamIds.includes(team.teamId)}
                onChange={() => toggleTeam(team.teamId)}
              />{" "}
              {team.name}
            </label>
          ))}
        </Actions>
      ) : null}

      {createdInvite !== null ? (
        <>
          <Muted>
            Invitation created for {createdInvite.email}. An email is sent when email delivery is
            enabled on this deployment, or you can copy and share the link directly:
          </Muted>
          <FormRow
            onSubmit={() =>
              run(async () => {
                await navigator.clipboard.writeText(createdInvite.link);
                toast.success("Link copied");
              })
            }
          >
            <Field>
              <FieldLabel htmlFor="invite-link">Invite link</FieldLabel>
              <Input
                id="invite-link"
                readOnly
                value={createdInvite.link}
                onFocus={(e) => e.target.select()}
              />
            </Field>
            <Button type="submit" variant="outline" size="sm">
              Copy
            </Button>
          </FormRow>
        </>
      ) : null}

      <List>
        {(invitations.data ?? []).map((invitation) => (
          <Row key={invitation.invitationId}>
            <Grow>
              {invitation.email}
              <Muted>
                {invitation.role}
                {invitation.teams.length > 0
                  ? ` · ${invitation.teams.map((team) => team.name).join(", ")}`
                  : ""}
              </Muted>
            </Grow>
            {invitation.expired ? <Badge variant="outline">Expired</Badge> : null}
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                run(() => revoke({ workspaceId, invitationId: invitation.invitationId }))
              }
            >
              Revoke
            </Button>
          </Row>
        ))}
      </List>
    </Section>
  );
}
