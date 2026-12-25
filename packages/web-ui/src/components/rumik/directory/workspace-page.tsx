import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useState } from "react";
import { Button } from "../../ui/button";
import { Chip } from "../chip";
import { PageHeader } from "../page-header";
import { RoleCapabilityTable, type RoleCapabilityTableProps } from "./role-capability-table";
import { ScopeCards, type ScopeCardCounts } from "./scope-cards";
import { Section } from "./section";

const styles = stylex.create({
  page: { boxSizing: "border-box", maxWidth: "860px", padding: "16px" },
  description: {
    color: v5.ink2,
    fontSize: typeScale.ui,
    margin: "0 0 4px",
    whiteSpace: "pre-wrap",
  },
  muted: { color: v5.ink3, fontSize: typeScale.small },
  list: { listStyle: "none", margin: 0, padding: 0 },
  row: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
    minHeight: "36px",
    paddingBlock: "6px",
  },
  name: { color: v5.ink, fontSize: typeScale.ui },
  grow: { flexGrow: 1 },
  agentLine: { color: v5.agent, fontSize: typeScale.small, paddingInlineStart: "16px" },
  link: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    font: "inherit",
    padding: 0,
    textAlign: "left",
  },
  textarea: {
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink,
    font: "inherit",
    minHeight: "72px",
    padding: "8px",
    width: "100%",
  },
  actions: { display: "flex", gap: "8px", marginBlockStart: "8px" },
});

export type WorkspaceMemberRow = {
  id: string;
  displayName: string;
  role: "owner" | "admin" | "member";
  status: "active" | "suspended";
  isYou: boolean;
  teams: { id: string; key: string }[];
  /** The agents this member delegates to. An agent has no role of its own. */
  agents: { id: string; name: string; teams: { id: string; key: string }[] }[];
};

export type WorkspaceTeamRow = {
  id: string;
  key: string;
  name: string;
  leads: { id: string; displayName: string }[];
  memberCount: number;
  join: "member" | "can-join" | "can-request";
  /** A join request of the viewer is pending: the row says "Requested" and offers Cancel. */
  requested?: boolean;
};

export type WorkspacePageProps = {
  workspaceName: string;
  description: string | null;
  /** Admins and owners edit the description. */
  canEditDescription: boolean;
  onSaveDescription?: (description: string) => void;
  counts: ScopeCardCounts;
  members: WorkspaceMemberRow[];
  teams: WorkspaceTeamRow[];
  /** `unavailable` when offline: the agents are a server query, so the page says it needs a connection. */
  agentsState: "ready" | "unavailable";
  /** The table behind "What each role can do". */
  capabilities: Pick<RoleCapabilityTableProps, "rows" | "roles">;
  viewerLabel?: string;
  onOpenTeam: (teamKey: string) => void;
  onJoinTeam?: (teamId: string) => void;
  onRequestToJoin?: (teamId: string) => void;
  onCancelRequest?: (teamId: string) => void;
  onOpenMembersSettings?: () => void;
};

const ROLE_LABEL = { owner: "Owner", admin: "Admin", member: "Member" } as const;

/** The Workspace page: description, where things live, people, teams and what each role can do. */
export function WorkspacePage(props: WorkspacePageProps) {
  const { description, members, teams, agentsState } = props;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(description ?? "");
  const startEdit = () => {
    setDraft(description ?? "");
    setEditing(true);
  };

  return (
    <>
      <PageHeader
        title={props.workspaceName}
        actions={
          props.onOpenMembersSettings === undefined ? undefined : (
            <Button variant="outline" size="sm" onClick={props.onOpenMembersSettings}>
              Members settings
            </Button>
          )
        }
      />
      <div {...stylex.props(styles.page)}>
        <Section
          title="About"
          actions={
            props.canEditDescription && !editing ? (
              <Button variant="ghost" size="xs" onClick={startEdit}>
                Edit
              </Button>
            ) : undefined
          }
        >
          {editing ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                props.onSaveDescription?.(draft.trim());
                setEditing(false);
              }}
            >
              <textarea
                aria-label="Workspace description"
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                {...stylex.props(styles.textarea)}
              />
              <div {...stylex.props(styles.actions)}>
                <Button type="submit" size="sm">
                  Save
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setEditing(false)}>
                  Cancel
                </Button>
              </div>
            </form>
          ) : description === null || description.trim() === "" ? (
            <p {...stylex.props(styles.muted)}>No description yet.</p>
          ) : (
            // Plain text: React escapes it, and no Markdown or HTML is interpreted.
            <p {...stylex.props(styles.description)}>{description}</p>
          )}
        </Section>

        <Section title="Where things live" id="where-things-live">
          <ScopeCards workspaceName={props.workspaceName} counts={props.counts} />
        </Section>

        <Section
          title="Members"
          hint={`${members.length} ${members.length === 1 ? "person" : "people"}`}
        >
          {agentsState === "unavailable" ? (
            <p {...stylex.props(styles.muted)}>Agents need a connection to show here.</p>
          ) : null}
          <ul {...stylex.props(styles.list)}>
            {members.map((member) => (
              <li key={member.id} {...stylex.props(styles.row)}>
                <span {...stylex.props(styles.name, styles.grow)}>
                  {member.displayName}
                  {member.isYou ? " (you)" : ""}
                </span>
                <Chip>{ROLE_LABEL[member.role]}</Chip>
                {member.status === "suspended" ? <Chip>Suspended</Chip> : null}
                {member.teams.map((team) => (
                  <Chip key={team.id}>{team.key}</Chip>
                ))}
                {member.agents.map((agent) => (
                  <span
                    key={agent.id}
                    {...stylex.props(styles.agentLine)}
                    style={{ flexBasis: "100%" }}
                  >
                    ↳ agent {agent.name} · active
                    {agent.teams.length === 0
                      ? ""
                      : ` · ${agent.teams.map((t) => t.key).join(", ")}`}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Teams" id="teams" hint={`${teams.length}`}>
          <ul {...stylex.props(styles.list)}>
            {teams.map((team) => (
              <li key={team.id} {...stylex.props(styles.row)}>
                <button
                  type="button"
                  onClick={() => props.onOpenTeam(team.key)}
                  {...stylex.props(styles.link, styles.name)}
                >
                  {team.name}
                </button>
                <Chip>{team.key}</Chip>
                <span {...stylex.props(styles.muted, styles.grow)}>
                  {team.leads.length === 0
                    ? "No lead"
                    : `Lead ${team.leads.map((lead) => lead.displayName).join(", ")}`}
                  {" · "}
                  {team.memberCount} {team.memberCount === 1 ? "member" : "members"}
                </span>
                {team.join === "member" ? (
                  <span {...stylex.props(styles.muted)}>You're a member</span>
                ) : team.join === "can-join" ? (
                  props.onJoinTeam === undefined ? null : (
                    <Button size="xs" variant="outline" onClick={() => props.onJoinTeam?.(team.id)}>
                      Join
                    </Button>
                  )
                ) : team.requested === true ? (
                  <>
                    <Chip>Requested</Chip>
                    {props.onCancelRequest === undefined ? null : (
                      <Button
                        size="xs"
                        variant="ghost"
                        onClick={() => props.onCancelRequest?.(team.id)}
                      >
                        Cancel
                      </Button>
                    )}
                  </>
                ) : props.onRequestToJoin === undefined ? null : (
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => props.onRequestToJoin?.(team.id)}
                  >
                    Request to join
                  </Button>
                )}
              </li>
            ))}
          </ul>
        </Section>

        <Section title="What each role can do">
          <RoleCapabilityTable {...props.capabilities} collapsible defaultOpen={false} />
        </Section>
      </div>
    </>
  );
}
