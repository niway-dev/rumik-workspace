import * as stylex from "@stylexjs/stylex";
import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { Link, createFileRoute, useNavigate } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Field, FieldLabel, Input, PageHeader, Textarea } from "@rumik/web-ui";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { useReplicaRows } from "@rumik/sync-react";

import {
  Actions,
  FormRow,
  Grow,
  List,
  Muted,
  NativeSelect,
  Notice,
  PageBody,
  Row,
  Section,
} from "@/components/page";
import { TeamGitHubSection } from "@/components/github/team-github-section";
import { LabelsSection } from "@/components/team-settings/labels-section";
import { ProjectsSection } from "@/components/team-settings/projects-section";
import { StatusesSection } from "@/components/team-settings/statuses-section";
import { TeamTimezone } from "@/components/team-settings/team-timezone";
import { useTeamByKey, useWorkspaceBySlug } from "@/hooks/use-workspace";
import { errorMessage } from "@/lib/convex-errors";

const styles = stylex.create({
  description: { resize: "vertical" },
});

export const Route = createFileRoute("/_authenticated/w/$slug/team/$teamKey/settings")({
  component: TeamSettingsPage,
});

function TeamSettingsPage() {
  const { slug, teamKey } = Route.useParams();
  const workspace = useWorkspaceBySlug(slug);
  if (workspace.status !== "ready") return null;
  return (
    <TeamLoader
      slug={slug}
      teamKey={teamKey}
      workspaceId={workspace.workspaceId}
      isAdmin={workspace.role !== "member"}
    />
  );
}

function TeamLoader(props: {
  slug: string;
  teamKey: string;
  workspaceId: string;
  isAdmin: boolean;
}) {
  const team = useTeamByKey(props.workspaceId, props.teamKey);
  if (team.status === "loading") return null;
  if (team.status === "missing") {
    return (
      <Notice>
        <p>Team not found</p>
        <Link to="/w/$slug/workspace" params={{ slug: props.slug }} hash="teams">
          Teams
        </Link>
      </Notice>
    );
  }
  const canManage = props.isAdmin || team.myRole === "lead";
  return (
    <TeamSettings
      key={team.teamId}
      slug={props.slug}
      workspaceId={props.workspaceId}
      team={team}
      canManage={canManage}
      canRead={props.isAdmin || team.isMember}
      isMember={team.isMember}
    />
  );
}

type TeamSettingsProps = {
  slug: string;
  workspaceId: string;
  team: { teamId: string; name: string; key: string; timezone?: string | null };
  canManage: boolean;
  canRead: boolean;
  isMember: boolean;
};

function TeamSettings({
  slug,
  workspaceId,
  team,
  canManage,
  canRead,
  isMember,
}: TeamSettingsProps) {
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
  const workspaceDetails = useQuery(convexQuery(api.workspaces.getWorkspace, { workspaceId }));
  const workspaceRows = useReplicaRows("workspaces");
  const storedWorkspaceZone = workspaceRows?.[0]?.data.timezone;
  const workspaceTimezone =
    typeof workspaceDetails.data?.timezone === "string" && workspaceDetails.data.timezone !== ""
      ? workspaceDetails.data.timezone
      : typeof storedWorkspaceZone === "string" && storedWorkspaceZone !== ""
        ? storedWorkspaceZone
        : "UTC";

  const [candidate, setCandidate] = useState("");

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
    <>
      <PageHeader title={`${team.name} settings`} />
      <PageBody>
        {canManage ? (
          <Section title="Team">
            <NameAndKey slug={slug} workspaceId={workspaceId} team={team} />
            <TeamDescription workspaceId={workspaceId} teamId={team.teamId} />
            <TeamTimezone
              workspaceId={workspaceId}
              teamId={team.teamId}
              timezone={team.timezone ?? null}
              workspaceTimezone={workspaceTimezone}
            />
          </Section>
        ) : null}

        <Section title="Members">
          {!canRead ? (
            <Muted>Join this team to see its members.</Muted>
          ) : (
            <List>
              {(members.data ?? []).map((member) => (
                <Row key={member.memberId}>
                  <Grow>{member.displayName}</Grow>
                  {canManage ? (
                    <Actions>
                      <NativeSelect
                        aria-label={`Role of ${member.displayName}`}
                        value={member.role}
                        onChange={(event) =>
                          run(() =>
                            setRole({
                              workspaceId,
                              teamId,
                              memberId: member.memberId,
                              role: event.target.value as "lead" | "member",
                            }),
                          )
                        }
                      >
                        <option value="lead">Lead</option>
                        <option value="member">Member</option>
                      </NativeSelect>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                          run(() =>
                            removeMember({ workspaceId, teamId, memberId: member.memberId }),
                          )
                        }
                      >
                        Remove
                      </Button>
                    </Actions>
                  ) : (
                    <Muted>{member.role === "lead" ? "Lead" : "Member"}</Muted>
                  )}
                </Row>
              ))}
            </List>
          )}
        </Section>

        {canManage ? (
          <Section title="Pending requests">
            {(requests.data ?? []).length === 0 ? (
              <Muted>No pending requests.</Muted>
            ) : (
              <List>
                {(requests.data ?? []).map((request) => (
                  <Row key={request.requestId}>
                    <Grow>
                      {request.displayName}
                      {request.message ? <Muted>{request.message}</Muted> : null}
                    </Grow>
                    <Actions>
                      <Button
                        size="sm"
                        onClick={() =>
                          run(() =>
                            decide({ workspaceId, requestId: request.requestId, approve: true }),
                          )
                        }
                      >
                        Approve
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          run(() =>
                            decide({ workspaceId, requestId: request.requestId, approve: false }),
                          )
                        }
                      >
                        Decline
                      </Button>
                    </Actions>
                  </Row>
                ))}
              </List>
            )}
          </Section>
        ) : null}

        {canManage ? (
          <Section title="Add member">
            <FormRow
              onSubmit={() => {
                if (candidate === "") return;
                void run(async () => {
                  await addMember({ workspaceId, teamId, memberId: candidate });
                  setCandidate("");
                });
              }}
            >
              <NativeSelect
                aria-label="Member to add"
                value={candidate}
                onChange={(event) => setCandidate(event.target.value)}
              >
                <option value="">Select a member</option>
                {candidates.map((member) => (
                  <option key={member.memberId} value={member.memberId}>
                    {member.displayName}
                  </option>
                ))}
              </NativeSelect>
              <Button type="submit" size="sm" disabled={candidate === ""}>
                Add member
              </Button>
            </FormRow>
          </Section>
        ) : null}

        <StatusesSection
          workspaceId={workspaceId}
          teamId={teamId}
          canManage={canManage}
          canRead={canRead}
        />
        <LabelsSection
          workspaceId={workspaceId}
          teamId={teamId}
          canManage={canManage}
          canRead={canRead}
        />
        <ProjectsSection
          workspaceId={workspaceId}
          teamId={teamId}
          // Team projects need team membership: an admin outside the team reads them only.
          canManage={canManage && isMember}
          canRead={canRead}
        />
        <TeamGitHubSection
          workspaceId={workspaceId}
          teamId={teamId}
          canManage={canManage}
          canRead={canRead}
        />
      </PageBody>
    </>
  );
}

function NameAndKey({
  slug,
  workspaceId,
  team,
}: {
  slug: string;
  workspaceId: string;
  team: { teamId: string; name: string; key: string };
}) {
  const navigate = useNavigate();
  const updateTeam = useMutation(api.teams.updateTeam);
  const [name, setName] = useState(team.name);
  const [key, setKey] = useState(team.key);
  const dirty = name !== team.name || key !== team.key;

  return (
    <FormRow
      onSubmit={async () => {
        try {
          await updateTeam({
            workspaceId,
            teamId: team.teamId,
            ...(name !== team.name ? { name } : {}),
            ...(key !== team.key ? { key } : {}),
          });
          toast.success("Team updated");
          if (key !== team.key) {
            void navigate({
              to: "/w/$slug/team/$teamKey/settings",
              params: { slug, teamKey: key },
              replace: true,
            });
          }
        } catch (error) {
          toast.error(errorMessage(error));
        }
      }}
    >
      <Field>
        <FieldLabel htmlFor="team-name">Name</FieldLabel>
        <Input id="team-name" value={name} onChange={(event) => setName(event.target.value)} />
      </Field>
      <Field>
        <FieldLabel htmlFor="team-key">Key</FieldLabel>
        <Input
          id="team-key"
          value={key}
          maxLength={5}
          onChange={(event) => setKey(event.target.value.toUpperCase())}
        />
      </Field>
      <Button type="submit" size="sm" disabled={!dirty}>
        Save
      </Button>
    </FormRow>
  );
}

const DESCRIPTION_MAX = 500;

/** The team's description: plain text, at most 500 characters, an empty value clears it. */
function TeamDescription({ workspaceId, teamId }: { workspaceId: string; teamId: string }) {
  const updateTeam = useMutation(api.teams.updateTeam);
  const rows = useReplicaRows("teams");
  const stored = rows?.find((row) => row.id === teamId)?.data.description;
  const current = typeof stored === "string" ? stored : "";
  const [draft, setDraft] = useState<string | null>(null);
  const value = draft ?? current;
  const dirty = draft !== null && draft.trim() !== current;

  return (
    <FormRow
      onSubmit={async () => {
        try {
          await updateTeam({ workspaceId, teamId, description: value });
          setDraft(null);
          toast.success("Description updated");
        } catch (error) {
          toast.error(errorMessage(error));
        }
      }}
    >
      <Field>
        <FieldLabel htmlFor="team-description">Description</FieldLabel>
        <Textarea
          id="team-description"
          value={value}
          maxLength={DESCRIPTION_MAX}
          rows={3}
          onChange={(event) => setDraft(event.target.value)}
          style={styles.description}
        />
      </Field>
      <Button type="submit" size="sm" disabled={!dirty}>
        Save
      </Button>
    </FormRow>
  );
}
