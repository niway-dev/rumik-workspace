import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button } from "../../ui/button";
import { Chip } from "../chip";
import { PageHeader } from "../page-header";
import { Section } from "./section";
import { useUiCopy } from "../../../lib/copy/context";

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
  const { people, team: words } = useUiCopy().directory;
  const isMember = view === "member";
  const canSettings = viewer.isAdmin || (isMember && viewer.isLead);

  return (
    <>
      <PageHeader
        title={words.title({ key: team.key })}
        actions={
          <>
            {canSettings && props.onOpenSettings !== undefined ? (
              <Button variant="outline" size="sm" onClick={props.onOpenSettings}>
                {words.settings}
              </Button>
            ) : null}
            {isMember && props.onLeave !== undefined ? (
              <Button variant="ghost" size="sm" onClick={props.onLeave}>
                {words.leave}
              </Button>
            ) : null}
          </>
        }
      />
      <div {...stylex.props(styles.page)}>
        <Section title={team.name}>
          {team.description === null || team.description.trim() === "" ? (
            <p {...stylex.props(styles.muted)}>{people.noDescription}</p>
          ) : (
            // Plain text: React escapes it, and no Markdown or HTML is interpreted.
            <p {...stylex.props(styles.description)}>{team.description}</p>
          )}
          <p {...stylex.props(styles.muted)}>
            {props.leads.length === 0
              ? people.noLead
              : people.lead({ names: props.leads.map((lead) => lead.displayName).join(", ") })}
            {isMember ? ` · ${words.youAreMember}` : ""}
          </p>
        </Section>

        {isMember ? (
          <MemberWork work={work} onOpenDoc={props.onOpenDoc} />
        ) : view === "non-member" ? (
          <div {...stylex.props(styles.gate)}>
            <span {...stylex.props(styles.name)}>{words.joinToSee}</span>
            <p {...stylex.props(styles.muted)}>{words.belongs}</p>
            {props.requested === true ? (
              <div style={{ display: "flex", gap: "8px" }}>
                <Chip>{people.requested}</Chip>
                {props.onCancelRequest === undefined ? null : (
                  <Button size="sm" variant="ghost" onClick={props.onCancelRequest}>
                    {people.cancel}
                  </Button>
                )}
              </div>
            ) : props.onRequestToJoin === undefined ? null : (
              <Button size="sm" onClick={props.onRequestToJoin}>
                {people.requestToJoin}
              </Button>
            )}
          </div>
        ) : (
          <div {...stylex.props(styles.gate)}>
            <span {...stylex.props(styles.name)}>{words.joinToLoad}</span>
            <p {...stylex.props(styles.muted)}>{words.adminsRead}</p>
            <div style={{ display: "flex", gap: "8px" }}>
              {props.onJoin === undefined ? null : (
                <Button size="sm" onClick={props.onJoin}>
                  {people.join}
                </Button>
              )}
              {props.onOpenIssues === undefined ? null : (
                <button type="button" onClick={props.onOpenIssues} {...stylex.props(styles.link)}>
                  {words.openIssues}
                </button>
              )}
            </div>
          </div>
        )}

        <Section title={people.members} hint={`${props.members.length}`}>
          <ul {...stylex.props(styles.list)}>
            {props.members.map((member) => (
              <li key={member.id} {...stylex.props(styles.row)}>
                <span {...stylex.props(styles.name, styles.grow)}>
                  {member.isYou ? people.you({ name: member.displayName }) : member.displayName}
                </span>
                <Chip>{member.role === "lead" ? people.leadRole : people.member}</Chip>
              </li>
            ))}
          </ul>
        </Section>

        <Section
          title={words.agentsHere}
          hint={props.agentsState === "ready" ? `${props.agents.length}` : undefined}
        >
          {props.agentsState === "unavailable" ? (
            <p {...stylex.props(styles.muted)}>{people.agentsNeedConnection}</p>
          ) : props.agents.length === 0 ? (
            <p {...stylex.props(styles.muted)}>{words.noAgent}</p>
          ) : (
            <ul {...stylex.props(styles.list)}>
              {props.agents.map((agent) => (
                <li key={agent.id} {...stylex.props(styles.row)}>
                  <Chip tone="agent">{agent.name}</Chip>
                  <span {...stylex.props(styles.muted)}>
                    {words.agentFor({ name: agent.delegatorName })}
                  </span>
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
  const words = useUiCopy().directory.team;
  if (work.state !== "ready") {
    return (
      <Section title={words.work}>
        <p {...stylex.props(styles.muted)}>
          {work.state === "loading" ? words.loadingWork : words.workUnavailable}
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
      <Section title={words.work}>
        <div {...stylex.props(styles.counts)}>
          <div>
            <div {...stylex.props(styles.count)}>{work.openIssues}</div>
            <div {...stylex.props(styles.countLabel)}>{words.openIssuesLabel}</div>
          </div>
          <div>
            <div {...stylex.props(styles.count)}>{work.docs}</div>
            <div {...stylex.props(styles.countLabel)}>{words.docsLabel}</div>
          </div>
        </div>
      </Section>
      <Section title={words.sharedIn} hint={`${work.sharedIn.length}`}>
        {work.sharedIn.length === 0 ? (
          <p {...stylex.props(styles.muted)}>{words.noSharedIn}</p>
        ) : (
          <ul {...stylex.props(styles.list)}>
            {work.sharedIn.map((grant) => (
              <li key={grant.grantId} {...stylex.props(styles.row)}>
                {docLink(grant.docId, grant.title)}
                <Chip>{words.from({ team: grant.fromTeamKey })}</Chip>
                <Chip>{grant.role === "edit" ? words.edit : words.view}</Chip>
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title={words.sharedOut}>
        {work.sharedOut === null ? (
          <p {...stylex.props(styles.muted)}>{words.sharedOutOffline}</p>
        ) : work.sharedOut.length === 0 ? (
          <p {...stylex.props(styles.muted)}>{words.noSharedOut}</p>
        ) : (
          <ul {...stylex.props(styles.list)}>
            {work.sharedOut.map((grant) => (
              <li key={`${grant.docId}:${grant.toTeamKey}`} {...stylex.props(styles.row)}>
                {docLink(grant.docId, grant.title)}
                <Chip>{words.to({ team: grant.toTeamKey })}</Chip>
                <Chip>{grant.role === "edit" ? words.edit : words.view}</Chip>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
