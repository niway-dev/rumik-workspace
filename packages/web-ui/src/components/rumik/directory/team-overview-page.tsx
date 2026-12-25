import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { Chip } from "../chip";
import { PageHeader } from "../page-header";
import { Section } from "./section";

const styles = stylex.create({
  page: { boxSizing: "border-box", maxWidth: "860px", padding: "16px" },
  description: {
    color: v5.ink2,
    fontSize: typeScale.ui,
    margin: "0 0 4px",
    whiteSpace: "pre-wrap",
  },
  muted: { color: v5.ink3, fontSize: typeScale.small, margin: 0 },
  list: { listStyle: "none", margin: 0, padding: 0 },
  row: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: "flex",
    gap: "8px",
    minHeight: "32px",
    paddingBlock: "4px",
  },
  grow: { flexGrow: 1 },
  name: { color: v5.ink, fontSize: typeScale.ui },
  counts: { display: "flex", gap: "24px" },
  count: { color: v5.ink, fontSize: typeScale.h2, fontWeight: 500 },
  countLabel: { color: v5.ink3, fontSize: typeScale.small },
  link: {
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5.ink,
    cursor: "pointer",
    font: "inherit",
    padding: 0,
    textAlign: "left",
    textDecoration: "underline",
  },
  gate: {
    alignItems: "flex-start",
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "dashed",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "12px",
  },
});

export type TeamOverviewWorkView =
  | { state: "hidden" }
  | { state: "loading" }
  | {
      state: "ready";
      openIssues: number;
      docs: number;
      sharedIn: {
        grantId: string;
        docId: string;
        title: string;
        fromTeamKey: string;
        role: "view" | "edit";
      }[];
      sharedOut:
        | { docId: string; title: string; toTeamKey: string; role: "view" | "edit" }[]
        | null;
    };

export type TeamOverviewPageProps = {
  team: { id: string; key: string; name: string; description: string | null };
  /** The three views: a member sees the work, a non-member the roster only, an admin outside is told to join. */
  view: "member" | "non-member" | "admin-outside";
  viewer: { isLead: boolean; isAdmin: boolean };
  leads: { id: string; displayName: string }[];
  members: { id: string; displayName: string; role: "lead" | "member"; isYou: boolean }[];
  agentsState: "ready" | "unavailable";
  agents: { id: string; name: string; delegatorName: string }[];
  work: TeamOverviewWorkView;
  onJoin?: () => void;
  onRequestToJoin?: () => void;
  /** A join request of the viewer is pending: the page says "Requested" and offers Cancel. */
  requested?: boolean;
  onCancelRequest?: () => void;
  onLeave?: () => void;
  onOpenSettings?: () => void;
  /** Where an admin outside the team reads its issues. */
  onOpenIssues?: () => void;
  onOpenDoc?: (docId: string) => void;
};

/** A team's page, in the three views the viewer's access allows. */
export function TeamOverviewPage(props: TeamOverviewPageProps) {
  const { team, view, viewer, work } = props;
  const isMember = view === "member";
  const canSettings = viewer.isAdmin || (isMember && viewer.isLead);

  return (
    <>
      <PageHeader
        title={`Team · ${team.key}`}
        actions={
          <>
            {canSettings && props.onOpenSettings !== undefined ? (
              <Button variant="outline" size="sm" onClick={props.onOpenSettings}>
                Settings
              </Button>
            ) : null}
            {isMember && props.onLeave !== undefined ? (
              <Button variant="ghost" size="sm" onClick={props.onLeave}>
                Leave
              </Button>
            ) : null}
          </>
        }
      />
      <div {...stylex.props(styles.page)}>
        <Section title={team.name}>
          {team.description === null || team.description.trim() === "" ? (
            <p {...stylex.props(styles.muted)}>No description yet.</p>
          ) : (
            // Plain text: React escapes it, and no Markdown or HTML is interpreted.
            <p {...stylex.props(styles.description)}>{team.description}</p>
          )}
          <p {...stylex.props(styles.muted)}>
            {props.leads.length === 0
              ? "No lead"
              : `Lead ${props.leads.map((lead) => lead.displayName).join(", ")}`}
            {isMember ? " · You are a member" : ""}
          </p>
        </Section>

        {isMember ? (
          <MemberWork work={work} onOpenDoc={props.onOpenDoc} />
        ) : view === "non-member" ? (
          <div {...stylex.props(styles.gate)}>
            <span {...stylex.props(styles.name)}>Join to see its work</span>
            <p {...stylex.props(styles.muted)}>
              Issues and docs belong to the team's members. You see who is in it.
            </p>
            {props.requested === true ? (
              <div style={{ display: "flex", gap: "8px" }}>
                <Chip>Requested</Chip>
                {props.onCancelRequest === undefined ? null : (
                  <Button size="sm" variant="ghost" onClick={props.onCancelRequest}>
                    Cancel
                  </Button>
                )}
              </div>
            ) : props.onRequestToJoin === undefined ? null : (
              <Button size="sm" onClick={props.onRequestToJoin}>
                Request to join
              </Button>
            )}
          </div>
        ) : (
          <div {...stylex.props(styles.gate)}>
            <span {...stylex.props(styles.name)}>Join to load its work here</span>
            <p {...stylex.props(styles.muted)}>
              Admins read every team, but this device holds the team's work only after you join.
            </p>
            <div style={{ display: "flex", gap: "8px" }}>
              {props.onJoin === undefined ? null : (
                <Button size="sm" onClick={props.onJoin}>
                  Join
                </Button>
              )}
              {props.onOpenIssues === undefined ? null : (
                <button type="button" onClick={props.onOpenIssues} {...stylex.props(styles.link)}>
                  Open its issues
                </button>
              )}
            </div>
          </div>
        )}

        <Section title="Members" hint={`${props.members.length}`}>
          <ul {...stylex.props(styles.list)}>
            {props.members.map((member) => (
              <li key={member.id} {...stylex.props(styles.row)}>
                <span {...stylex.props(styles.name, styles.grow)}>
                  {member.displayName}
                  {member.isYou ? " (you)" : ""}
                </span>
                <Chip>{member.role === "lead" ? "Lead" : "Member"}</Chip>
              </li>
            ))}
          </ul>
        </Section>

        <Section
          title="Agents working here"
          hint={props.agentsState === "ready" ? `${props.agents.length}` : undefined}
        >
          {props.agentsState === "unavailable" ? (
            <p {...stylex.props(styles.muted)}>Agents need a connection to show here.</p>
          ) : props.agents.length === 0 ? (
            <p {...stylex.props(styles.muted)}>No agent works here yet.</p>
          ) : (
            <ul {...stylex.props(styles.list)}>
              {props.agents.map((agent) => (
                <li key={agent.id} {...stylex.props(styles.row)}>
                  <Chip tone="agent">{agent.name}</Chip>
                  <span {...stylex.props(styles.muted)}>for {agent.delegatorName}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>
    </>
  );
}

function MemberWork({
  work,
  onOpenDoc,
}: {
  work: TeamOverviewWorkView;
  onOpenDoc?: (docId: string) => void;
}) {
  if (work.state !== "ready") {
    return (
      <Section title="Work">
        <p {...stylex.props(styles.muted)}>
          {work.state === "loading" ? "Loading this team's work…" : "Work is not available."}
        </p>
      </Section>
    );
  }
  const docLink = (docId: string, title: string) =>
    onOpenDoc === undefined ? (
      <span {...stylex.props(styles.name, styles.grow)}>{title}</span>
    ) : (
      <button
        type="button"
        onClick={() => onOpenDoc(docId)}
        {...stylex.props(styles.link, styles.grow)}
      >
        {title}
      </button>
    );
  return (
    <>
      <Section title="Work">
        <div {...stylex.props(styles.counts)}>
          <div>
            <div {...stylex.props(styles.count)}>{work.openIssues}</div>
            <div {...stylex.props(styles.countLabel)}>open issues</div>
          </div>
          <div>
            <div {...stylex.props(styles.count)}>{work.docs}</div>
            <div {...stylex.props(styles.countLabel)}>docs</div>
          </div>
        </div>
      </Section>
      <Section title="Shared with this team" hint={`${work.sharedIn.length}`}>
        {work.sharedIn.length === 0 ? (
          <p {...stylex.props(styles.muted)}>No other team shares a doc here.</p>
        ) : (
          <ul {...stylex.props(styles.list)}>
            {work.sharedIn.map((grant) => (
              <li key={grant.grantId} {...stylex.props(styles.row)}>
                {docLink(grant.docId, grant.title)}
                <Chip>from {grant.fromTeamKey}</Chip>
                <Chip>{grant.role === "edit" ? "edit" : "view"}</Chip>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="This team shares">
        {work.sharedOut === null ? (
          <p {...stylex.props(styles.muted)}>What this team shares needs a connection.</p>
        ) : work.sharedOut.length === 0 ? (
          <p {...stylex.props(styles.muted)}>This team shares no doc.</p>
        ) : (
          <ul {...stylex.props(styles.list)}>
            {work.sharedOut.map((grant) => (
              <li key={`${grant.docId}:${grant.toTeamKey}`} {...stylex.props(styles.row)}>
                {docLink(grant.docId, grant.title)}
                <Chip>to {grant.toTeamKey}</Chip>
                <Chip>{grant.role === "edit" ? "edit" : "view"}</Chip>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
