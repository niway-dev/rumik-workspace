import * as stylex from "@stylexjs/stylex";
import { ArrowRight, ArrowUpRight, Lock, ShieldCheck } from "lucide-react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import {
  Avatar,
  Chip,
  IssueCard,
  LeaseChip,
  RumikMark,
  StatusGlyph,
  SyncStatus,
} from "@rumik/web-ui";
import { GITHUB_URL, appHref } from "../../lib/site";
import { DEMO_LEASE_EXPIRES, DEMO_NOW, type PreviewTab } from "./workspace-preview";

const styles = stylex.create({
  band: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
  },
  container: {
    marginInline: "auto",
    maxWidth: "1200px",
    paddingBlock: {
      default: "80px",
      "@media (max-width: 720px)": "56px",
    },
    paddingInline: {
      default: "24px",
      "@media (max-width: 640px)": "16px",
    },
  },
  eyebrow: {
    color: v5.ink3,
    display: "block",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    letterSpacing: "0.09em",
    marginBottom: "14px",
    textTransform: "uppercase",
  },
  thesisPrimary: {
    color: v5.ink,
    fontSize: {
      default: "42px",
      "@media (max-width: 720px)": "28px",
    },
    fontWeight: 600,
    letterSpacing: "-0.035em",
    lineHeight: 1.15,
    margin: 0,
    maxWidth: "960px",
  },
  thesisMuted: {
    color: v5.ink2,
    display: "block",
    marginTop: "6px",
  },
  sectionTitle: {
    color: v5.ink,
    fontSize: {
      default: "38px",
      "@media (max-width: 720px)": "28px",
    },
    fontWeight: 600,
    letterSpacing: "-0.035em",
    lineHeight: 1.12,
    margin: 0,
    maxWidth: "680px",
  },
  sectionSub: {
    color: v5.ink2,
    fontSize: "16px",
    lineHeight: 1.55,
    margin: 0,
    marginTop: "12px",
    maxWidth: "620px",
  },
  problemGrid: {
    display: "grid",
    gap: "28px",
    gridTemplateColumns: {
      default: "repeat(3, minmax(0, 1fr))",
      "@media (max-width: 820px)": "1fr",
    },
    marginTop: "40px",
  },
  problemCol: {
    borderTopColor: v5.line2,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    paddingTop: "18px",
  },
  problemMeta: {
    color: v5.ink3,
    display: "block",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    marginBottom: "10px",
  },
  cardHeading: {
    color: v5.ink,
    fontSize: "18px",
    fontWeight: 600,
    letterSpacing: "-0.02em",
    lineHeight: 1.3,
    margin: 0,
    marginBottom: "8px",
  },
  bodyCopy: {
    color: v5.ink2,
    fontSize: "14px",
    lineHeight: 1.6,
    margin: 0,
  },
  bentoGrid: {
    display: "grid",
    gap: "16px",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      "@media (max-width: 860px)": "1fr",
    },
    marginTop: "40px",
  },
  bentoCard: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "12px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "20px",
    padding: {
      default: "26px",
      "@media (max-width: 640px)": "18px",
    },
  },
  bentoWide: {
    gridColumn: {
      default: "1 / -1",
      "@media (max-width: 860px)": "auto",
    },
  },
  bentoWideInner: {
    alignItems: "center",
    display: "grid",
    gap: "24px",
    gridTemplateColumns: {
      default: "minmax(0, 0.9fr) minmax(0, 1.35fr)",
      "@media (max-width: 920px)": "1fr",
    },
  },
  bentoTagDraft: {
    color: v5.dink,
    display: "block",
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    marginBottom: "10px",
    textTransform: "uppercase",
  },
  bentoTagAgent: {
    color: v5.agent,
    display: "block",
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    marginBottom: "10px",
    textTransform: "uppercase",
  },
  bentoTagNeutral: {
    color: v5.ink3,
    display: "block",
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    marginBottom: "10px",
    textTransform: "uppercase",
  },
  bentoTitle: {
    color: v5.ink,
    fontSize: "22px",
    fontWeight: 600,
    letterSpacing: "-0.025em",
    lineHeight: 1.25,
    margin: 0,
    marginBottom: "10px",
  },
  inlineCode: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "4px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: "12.5px",
    paddingBlock: "1px",
    paddingInline: "5px",
  },
  compareGrid: {
    display: "grid",
    gap: "12px",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      "@media (max-width: 640px)": "1fr",
    },
  },
  compareCol: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  },
  compareCap: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
  },
  compareCapDraft: {
    color: v5.dink,
  },
  miniDraftBar: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.dline,
    borderRadius: "10px",
    borderStyle: "dashed",
    borderWidth: "1px",
    color: v5.ink2,
    display: "inline-flex",
    flexWrap: "wrap",
    fontSize: "12px",
    gap: "10px",
    marginTop: "12px",
    paddingBlock: "6px",
    paddingInline: "10px",
  },
  draftPill: {
    alignItems: "center",
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: "999px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.dink,
    display: "inline-flex",
    fontSize: "10.5px",
    fontWeight: 600,
    gap: "5px",
    height: "20px",
    paddingInline: "8px",
  },
  miniAction: {
    backgroundColor: {
      ":hover": v5.hov,
      default: "transparent",
    },
    borderStyle: "none",
    borderRadius: "6px",
    color: v5.ink,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12px",
    fontWeight: 500,
    height: "24px",
    paddingInline: "8px",
  },
  miniPublish: {
    backgroundColor: v5.pub,
    borderStyle: "none",
    borderRadius: "6px",
    color: v5.pubInk,
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "12px",
    fontWeight: 600,
    height: "24px",
    paddingInline: "10px",
  },
  agentShowcase: {
    backgroundColor: v5.bg,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    padding: "16px",
  },
  agentChips: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
  },
  govPill: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "5px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    gap: "5px",
    height: "22px",
    paddingInline: "7px",
  },
  codeBlock: {
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: "12px",
    lineHeight: 1.65,
    margin: 0,
    overflowX: "auto",
    padding: "12px 14px",
  },
  codeDim: {
    color: v5.ink3,
  },
  codeLive: {
    color: v5.live,
  },
  aiRow: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    flexWrap: "wrap",
    fontSize: "11.5px",
    gap: "6px",
  },
  splitMirror: {
    display: "grid",
    gap: "10px",
    gridTemplateColumns: {
      default: "repeat(2, minmax(0, 1fr))",
      "@media (max-width: 640px)": "1fr",
    },
  },
  mirrorBox: {
    backgroundColor: v5.bg,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "14px",
  },
  mirrorRow: {
    alignItems: "center",
    display: "flex",
    fontSize: "12px",
    justifyContent: "space-between",
    gap: "8px",
  },
  mirrorKey: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11px",
  },
  mirrorVal: {
    alignItems: "center",
    color: v5.ink,
    display: "inline-flex",
    gap: "6px",
  },
  mirrorLink: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderStyle: "none",
    color: v5Accent.acc,
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
    gap: "4px",
    padding: 0,
    width: "fit-content",
  },
  mirrorPrompt: {
    backgroundColor: v5.bg,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    padding: "10px 12px",
  },
  mirrorPromptLabel: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10px",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
  },
  mirrorPromptText: {
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
    lineHeight: 1.5,
  },
  mirrorPromptFile: {
    color: v5Accent.acc,
  },
  syncShowcase: {
    backgroundColor: v5.bg,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    padding: "16px",
  },
  syncPills: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "16px",
  },
  syncFlow: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "grid",
    fontFamily: v5.fontMono,
    fontSize: "12px",
    gap: "12px",
    gridTemplateColumns: {
      default: "auto 1fr auto",
      "@media (max-width: 640px)": "1fr",
    },
    padding: "14px 16px",
  },
  syncNode: {
    backgroundColor: v5.col,
    borderColor: v5.line2,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    paddingBlock: "6px",
    paddingInline: "10px",
    textAlign: "center",
  },
  syncScopes: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    paddingInline: "8px",
  },
  deployGrid: {
    display: "grid",
    gap: "16px",
    gridTemplateColumns: {
      default: "repeat(3, minmax(0, 1fr))",
      "@media (max-width: 860px)": "1fr",
    },
    marginTop: "36px",
  },
  deployCard: {
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "12px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    padding: "24px",
  },
  deployCardFeatured: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    boxShadow: v5.sheen,
  },
  deployHead: {
    alignItems: "center",
    display: "flex",
    gap: "8px",
    justifyContent: "space-between",
  },
  deployLabel: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11px",
  },
  deployTitle: {
    color: v5.ink,
    fontSize: "24px",
    fontWeight: 600,
    letterSpacing: "-0.025em",
    margin: 0,
  },
  deployCta: {
    alignItems: "center",
    backgroundColor: {
      ":hover": v5.hov,
      default: "transparent",
    },
    borderColor: v5.line2,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    display: "inline-flex",
    fontSize: "13.5px",
    fontWeight: 500,
    gap: "6px",
    height: "40px",
    justifyContent: "center",
    marginTop: "auto",
    textDecorationLine: "none",
  },
  deployCtaPrimary: {
    backgroundColor: v5.cta,
    borderColor: v5.cta,
    color: v5.ctaInk,
    fontWeight: 600,
  },
  mathStrip: {
    alignItems: "center",
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    marginTop: "16px",
    paddingBlock: "16px",
    paddingInline: "20px",
    textAlign: "center",
  },
  mathEq: {
    color: v5.ink,
    fontFamily: v5.fontMono,
    fontSize: "13px",
    fontWeight: 500,
  },
  mathSub: {
    color: v5.ink3,
    fontSize: "12.5px",
  },
  longevityGrid: {
    display: "grid",
    gap: "24px",
    gridTemplateColumns: {
      default: "repeat(4, minmax(0, 1fr))",
      "@media (max-width: 860px)": "repeat(2, minmax(0, 1fr))",
      "@media (max-width: 520px)": "1fr",
    },
    marginTop: "32px",
  },
  longevityItem: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    paddingTop: "14px",
  },
  longevityKey: {
    color: v5.ink,
    display: "block",
    fontFamily: v5.fontMono,
    fontSize: "12.5px",
    fontWeight: 600,
    marginBottom: "6px",
  },
  ctaBox: {
    alignItems: "flex-start",
    backgroundColor: v5.col,
    borderColor: v5.line2,
    borderRadius: "14px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "16px",
    padding: {
      default: "40px",
      "@media (max-width: 640px)": "24px",
    },
  },
  ctaRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: "10px",
    marginTop: "6px",
  },
  btnPrimary: {
    alignItems: "center",
    backgroundColor: v5.cta,
    borderColor: v5.cta,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ctaInk,
    display: "inline-flex",
    fontSize: "14px",
    fontWeight: 600,
    gap: "8px",
    height: "42px",
    paddingInline: "18px",
    textDecorationLine: "none",
  },
  btnSecondary: {
    alignItems: "center",
    backgroundColor: {
      ":hover": v5.hov,
      default: "transparent",
    },
    borderColor: v5.line2,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    display: "inline-flex",
    fontSize: "14px",
    fontWeight: 500,
    gap: "8px",
    height: "42px",
    paddingInline: "18px",
    textDecorationLine: "none",
  },
  footer: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    paddingBlock: "48px",
    paddingInline: {
      default: "24px",
      "@media (max-width: 640px)": "16px",
    },
  },
  footerInner: {
    display: "grid",
    gap: "32px",
    gridTemplateColumns: {
      default: "1.4fr repeat(4, minmax(0, 1fr))",
      "@media (max-width: 780px)": "1fr",
    },
    marginInline: "auto",
    maxWidth: "1200px",
  },
  footerBrand: {
    alignItems: "center",
    color: v5.ink,
    display: "inline-flex",
    fontSize: "15px",
    fontWeight: 600,
    gap: "8px",
    marginBottom: "10px",
  },
  footerColTitle: {
    color: v5.ink3,
    display: "block",
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    marginBottom: "10px",
    textTransform: "uppercase",
  },
  footerLinks: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
  },
  footerLink: {
    color: {
      ":hover": v5.ink,
      default: v5.ink2,
    },
    fontSize: "13.5px",
    textDecorationLine: "none",
    width: "fit-content",
  },
});

const noop = () => {};

type LandingSectionsProps = {
  appUrl: string;
  onJumpToPreview: (tab: PreviewTab) => void;
};

export function LandingSections({ appUrl, onJumpToPreview }: LandingSectionsProps) {
  const signInHref = appHref("/auth/login", appUrl);
  const signUpHref = appHref("/auth/signup", appUrl);
  const privacyHref = appHref("/privacy", appUrl);
  const termsHref = appHref("/terms", appUrl);

  return (
    <>
      {/* Thesis Manifesto Band */}
      <section aria-label="Product thesis" {...stylex.props(styles.band)}>
        <div {...stylex.props(styles.container)}>
          <span {...stylex.props(styles.eyebrow)}>The thesis</span>
          <p {...stylex.props(styles.thesisPrimary)}>
            Your projects. Your data. Your infrastructure.
            <span {...stylex.props(styles.thesisMuted)}>
              Unlimited people and agents. Pay for what you use.
            </span>
          </p>
        </div>
      </section>

      {/* Problem Contrast */}
      <section aria-labelledby="problem-heading" {...stylex.props(styles.band)}>
        <div {...stylex.props(styles.container)}>
          <span {...stylex.props(styles.eyebrow)}>The problem</span>
          <h2 id="problem-heading" {...stylex.props(styles.sectionTitle)}>
            Why existing trackers break with AI agents.
          </h2>
          <div {...stylex.props(styles.problemGrid)}>
            <div {...stylex.props(styles.problemCol)}>
              <span {...stylex.props(styles.problemMeta)}>01 · seats × price</span>
              <h3 {...stylex.props(styles.cardHeading)}>Seat taxes punish automation</h3>
              <p {...stylex.props(styles.bodyCopy)}>
                Adding 30 AI agents or cross-functional teammates should not multiply your monthly
                bill. Per-seat pricing bills you for collaboration itself.
              </p>
            </div>
            <div {...stylex.props(styles.problemCol)}>
              <span {...stylex.props(styles.problemMeta)}>02 · write → live</span>
              <h3 {...stylex.props(styles.cardHeading)}>
                Agents should not edit live boards blindly
              </h3>
              <p {...stylex.props(styles.bodyCopy)}>
                Direct writes pollute backlogs and create race conditions. Agent work needs
                time-limited leases, scoped permissions, and drafts a person can review.
              </p>
            </div>
            <div {...stylex.props(styles.problemCol)}>
              <span {...stylex.props(styles.problemMeta)}>03 · context → silo</span>
              <h3 {...stylex.props(styles.cardHeading)}>
                Your specs should not be trapped in a cloud silo
              </h3>
              <p {...stylex.props(styles.bodyCopy)}>
                You shouldn&apos;t copy-paste specs out of a web wiki into a prompt. Keep decisions
                as local Markdown and JSON files you can point any coding agent at directly.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Core Differentiators Bento */}
      <section aria-labelledby="bento-heading" {...stylex.props(styles.band)}>
        <div {...stylex.props(styles.container)}>
          <span {...stylex.props(styles.eyebrow)}>How Rumik is built</span>
          <h2 id="bento-heading" {...stylex.props(styles.sectionTitle)}>
            The draft, the lease and the file.
          </h2>
          <p {...stylex.props(styles.sectionSub)}>
            Four architectural decisions that keep a workspace safe for agents and fast for people.
          </p>

          <div {...stylex.props(styles.bentoGrid)}>
            {/* Wide 1: Private Drafts */}
            <article {...stylex.props(styles.bentoCard, styles.bentoWide)}>
              <div {...stylex.props(styles.bentoWideInner)}>
                <div>
                  <span {...stylex.props(styles.bentoTagDraft)}>Private drafts</span>
                  <h3 {...stylex.props(styles.bentoTitle)}>
                    Work on tracing paper. Publish on purpose.
                  </h3>
                  <p {...stylex.props(styles.bodyCopy)}>
                    People and agents both draft in private. A changeset lives in your{" "}
                    <code {...stylex.props(styles.inlineCode)}>user</code> scope, follows you across
                    devices, and stays invisible to the team until you review the diff and publish.
                  </p>
                </div>

                <div>
                  <div {...stylex.props(styles.compareGrid)}>
                    <div {...stylex.props(styles.compareCol)}>
                      <span {...stylex.props(styles.compareCap)}>Live · everyone sees it</span>
                      <IssueCard
                        issueKey="RMK-21"
                        title="Version-hinted wait on scope cursor"
                        statusCategory="backlog"
                        statusName="Backlog"
                        priority={3}
                        labels={[{ name: "Core Sync", color: "#6E93C4" }]}
                        assigneeName="Ana L."
                        onOpen={noop}
                      />
                    </div>
                    <div {...stylex.props(styles.compareCol)}>
                      <span {...stylex.props(styles.compareCap, styles.compareCapDraft)}>
                        Private draft · only you
                      </span>
                      <IssueCard
                        issueKey="RMK-19"
                        title="Unsubscribe grace window: 30 s"
                        statusCategory="started"
                        statusName="In Progress"
                        priority={2}
                        labels={[{ name: "Core Sync", color: "#6E93C4" }]}
                        assigneeName="Mika K."
                        draft
                        edited
                        onOpen={noop}
                      />
                    </div>
                  </div>
                  <div {...stylex.props(styles.miniDraftBar)}>
                    <span {...stylex.props(styles.draftPill)}>
                      <Lock size={10} aria-hidden /> Private draft
                    </span>
                    <button
                      type="button"
                      onClick={() => onJumpToPreview("diff")}
                      {...stylex.props(styles.miniAction)}
                    >
                      Review diff
                    </button>
                    <button
                      type="button"
                      onClick={() => onJumpToPreview("diff")}
                      {...stylex.props(styles.miniPublish)}
                    >
                      Publish 3
                    </button>
                  </div>
                </div>
              </div>
            </article>

            {/* Half 2: Agent-Native */}
            <article id="agents" {...stylex.props(styles.bentoCard)}>
              <div>
                <span {...stylex.props(styles.bentoTagAgent)}>Agent-native · server authority</span>
                <h3 {...stylex.props(styles.bentoTitle)}>
                  Local files for context. Scoped leases to act.
                </h3>
                <p {...stylex.props(styles.bodyCopy)}>
                  Reading local <code {...stylex.props(styles.inlineCode)}>.md</code> files gives
                  your AI instant context. When an agent claims an issue or writes back to the
                  workspace, it uses a scoped key over{" "}
                  <code {...stylex.props(styles.inlineCode)}>/agent/v1</code> — holding a lease to
                  prevent collisions, proposing private drafts, and never touching governance.
                </p>
              </div>
              <div {...stylex.props(styles.agentShowcase)}>
                <div {...stylex.props(styles.agentChips)}>
                  <LeaseChip
                    agentName="Claude"
                    expiresAt={DEMO_LEASE_EXPIRES}
                    runUrlMode="text"
                    now={DEMO_NOW}
                  />
                  <span {...stylex.props(styles.govPill)}>
                    <ShieldCheck size={12} aria-hidden /> Scoped to delegator · Never governs
                  </span>
                </div>
                <pre {...stylex.props(styles.codeBlock)}>
                  <code>
                    {`POST /agent/v1/issues.start  {"key":"RMK-11"}\n`}
                    <span {...stylex.props(styles.codeLive)}>
                      {`→ 200 lease 15m · branch rmk-11-tiered-sync\n\n`}
                    </span>
                    {`POST /agent/v1/drafts.create\n`}
                    <span {...stylex.props(styles.codeDim)}>
                      {`→ 200 private draft · awaiting human publish`}
                    </span>
                  </code>
                </pre>
                <div {...stylex.props(styles.aiRow)}>
                  <span>Bring any AI:</span>
                  <Chip>Claude Code</Chip>
                  <Chip>Codex</Chip>
                  <Chip>Custom runners</Chip>
                  <Chip>CLI &amp; MCP</Chip>
                </div>
              </div>
            </article>

            {/* Half 3: Docs Bank + .md Mirror */}
            <article id="docs" {...stylex.props(styles.bentoCard)}>
              <div>
                <span {...stylex.props(styles.bentoTagNeutral)}>Docs bank + local .md mirror</span>
                <h3 {...stylex.props(styles.bentoTitle)}>
                  Point any AI straight at your local files.
                </h3>
                <p {...stylex.props(styles.bodyCopy)}>
                  Specs live as Markdown with structured properties. On desktop, every doc mirrors
                  to a real <code {...stylex.props(styles.inlineCode)}>.md</code> file on disk — so
                  you can open Claude Code, Codex, or Cursor right in your folder and ask how to
                  build a feature using the exact files your team reads.
                </p>
              </div>
              <div {...stylex.props(styles.splitMirror)}>
                <div {...stylex.props(styles.mirrorBox)}>
                  <span {...stylex.props(styles.compareCap)}>In Rumik</span>
                  <div {...stylex.props(styles.mirrorRow)}>
                    <span {...stylex.props(styles.mirrorKey)}>Status</span>
                    <span {...stylex.props(styles.mirrorVal)}>
                      <StatusGlyph category="completed" label="In Review" />
                      <span>In Review</span>
                    </span>
                  </div>
                  <div {...stylex.props(styles.mirrorRow)}>
                    <span {...stylex.props(styles.mirrorKey)}>Spec for</span>
                    <Chip dotColor="#6C8EEF">RMK-11</Chip>
                  </div>
                  <div {...stylex.props(styles.mirrorRow)}>
                    <span {...stylex.props(styles.mirrorKey)}>Owner</span>
                    <span {...stylex.props(styles.mirrorVal)}>
                      <Avatar name="Cris S." />
                      <span>Cris S.</span>
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onJumpToPreview("spec")}
                    {...stylex.props(styles.mirrorLink)}
                  >
                    Open spec preview <ArrowUpRight size={12} aria-hidden />
                  </button>
                </div>

                <div {...stylex.props(styles.mirrorBox)}>
                  <span {...stylex.props(styles.compareCap)}>On disk · RMK-11-tiered-sync.md</span>
                  <pre {...stylex.props(styles.codeBlock)}>
                    <code>{`---
status: in-review
spec_for: RMK-11
owner: cris
---

# Tiered local-first sync`}</code>
                  </pre>
                </div>
              </div>
              <div {...stylex.props(styles.mirrorPrompt)}>
                <span {...stylex.props(styles.mirrorPromptLabel)}>
                  Direct local prompt · no API wrapper needed to read context
                </span>
                <span {...stylex.props(styles.mirrorPromptText)}>
                  &gt; &ldquo;Using{" "}
                  <span {...stylex.props(styles.mirrorPromptFile)}>
                    specs/RMK-11-tiered-sync.md
                  </span>{" "}
                  and <span {...stylex.props(styles.mirrorPromptFile)}>docs/scopes.md</span>,
                  explain the edge cases and plan how we should ship this feature.&rdquo;
                </span>
              </div>
            </article>

            {/* Wide 4: Local-First & Scoped Sync */}
            <article {...stylex.props(styles.bentoCard, styles.bentoWide)}>
              <div {...stylex.props(styles.bentoWideInner)}>
                <div>
                  <span {...stylex.props(styles.bentoTagNeutral)}>
                    Local-first &amp; scoped sync
                  </span>
                  <h3 {...stylex.props(styles.bentoTitle)}>Work through a disconnect.</h3>
                  <p {...stylex.props(styles.bodyCopy)}>
                    The Tauri desktop shell writes to an on-device SQLite replica for instant local
                    reads and offline queues. When you reconnect, Convex syncs workspace, team, and
                    private changes through isolated scoped feeds — preventing cross-team leaks and
                    fanout blowup.
                  </p>
                </div>

                <div {...stylex.props(styles.syncShowcase)}>
                  <div {...stylex.props(styles.syncPills)}>
                    <SyncStatus state="synced" label="Synced · r5 · local 0 ms" />
                    <SyncStatus state="offline" label="Offline · 4 queued" />
                  </div>
                  <div {...stylex.props(styles.syncFlow)}>
                    <span {...stylex.props(styles.syncNode)}>SQLite replica</span>
                    <div {...stylex.props(styles.syncScopes)}>
                      <span>⇄ ws (workspace metadata)</span>
                      <span>⇄ team:&lt;id&gt; (team issues &amp; docs)</span>
                      <span>⇄ user:&lt;memberId&gt; (private drafts)</span>
                    </div>
                    <span {...stylex.props(styles.syncNode)}>Convex authority</span>
                  </div>
                </div>
              </div>
            </article>
          </div>
        </div>
      </section>

      {/* Deployment & Pricing Philosophy */}
      <section id="deployment" aria-labelledby="deploy-heading" {...stylex.props(styles.band)}>
        <div {...stylex.props(styles.container)}>
          <span {...stylex.props(styles.eyebrow)}>Deployment</span>
          <h2 id="deploy-heading" {...stylex.props(styles.sectionTitle)}>
            No per-seat tax. Run it your way.
          </h2>
          <p {...stylex.props(styles.sectionSub)}>
            MIT open source at the core. Invite every engineer and every agent without multiplying
            license fees.
          </p>

          <div {...stylex.props(styles.deployGrid)}>
            <div {...stylex.props(styles.deployCard)}>
              <div {...stylex.props(styles.deployHead)}>
                <span {...stylex.props(styles.deployLabel)}>Self-hosted · MIT</span>
              </div>
              <h3 {...stylex.props(styles.deployTitle)}>Free forever</h3>
              <p {...stylex.props(styles.bodyCopy)}>
                Run the open-source core on Docker and self-hosted Convex with unlimited humans and
                AI agents. Take your <code {...stylex.props(styles.inlineCode)}>.md</code> and{" "}
                <code {...stylex.props(styles.inlineCode)}>.json</code> files anywhere.
              </p>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                {...stylex.props(styles.deployCta)}
              >
                View on GitHub <ArrowUpRight size={14} aria-hidden />
              </a>
            </div>

            <div {...stylex.props(styles.deployCard)}>
              <div {...stylex.props(styles.deployHead)}>
                <span {...stylex.props(styles.deployLabel)}>Bring your own Convex</span>
              </div>
              <h3 {...stylex.props(styles.deployTitle)}>Your cloud, your bill</h3>
              <p {...stylex.props(styles.bodyCopy)}>
                Fork and deploy the MIT repository directly into your own Convex account for full
                data residency and zero vendor lock-in.
              </p>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                {...stylex.props(styles.deployCta)}
              >
                Fork &amp; self-host on GitHub <ArrowUpRight size={14} aria-hidden />
              </a>
            </div>

            <div {...stylex.props(styles.deployCard, styles.deployCardFeatured)}>
              <div {...stylex.props(styles.deployHead)}>
                <span {...stylex.props(styles.deployLabel)}>Managed Cloud</span>
                <Chip dotColor="#3FB984">Early Access</Chip>
              </div>
              <h3 {...stylex.props(styles.deployTitle)}>Usage-based</h3>
              <p {...stylex.props(styles.bodyCopy)}>
                Transparent capacity billing with spending limits. Invite unlimited teammates and AI
                agents on the same workspace — zero seat fees.
              </p>
              <a href={signUpHref} {...stylex.props(styles.deployCta, styles.deployCtaPrimary)}>
                Get Started <ArrowRight size={14} aria-hidden />
              </a>
            </div>
          </div>

          <div {...stylex.props(styles.mathStrip)}>
            <span {...stylex.props(styles.mathEq)}>10 humans + 40 AI agents = 0 seat fees</span>
            <span {...stylex.props(styles.mathSub)}>
              Only actual compute and storage count toward usage.
            </span>
          </div>
        </div>
      </section>

      {/* Technical Guarantees Strip */}
      <section aria-labelledby="longevity-heading" {...stylex.props(styles.band)}>
        <div {...stylex.props(styles.container)}>
          <span {...stylex.props(styles.eyebrow)}>Guarantees</span>
          <h2 id="longevity-heading" {...stylex.props(styles.sectionTitle)}>
            Built for longevity.
          </h2>
          <div {...stylex.props(styles.longevityGrid)}>
            <div {...stylex.props(styles.longevityItem)}>
              <span {...stylex.props(styles.longevityKey)}>MIT License</span>
              <p {...stylex.props(styles.bodyCopy)}>
                The core stays open source with no mandatory central database or SaaS lock-in.
              </p>
            </div>
            <div {...stylex.props(styles.longevityItem)}>
              <span {...stylex.props(styles.longevityKey)}>Server-authoritative</span>
              <p {...stylex.props(styles.bodyCopy)}>
                Membership, scope isolation, conflicts, and agent leases are verified on Convex.
              </p>
            </div>
            <div {...stylex.props(styles.longevityItem)}>
              <span {...stylex.props(styles.longevityKey)}>Open formats</span>
              <p {...stylex.props(styles.bodyCopy)}>
                Markdown with YAML frontmatter, JSON changesets, and portable UUIDv7 IDs.
              </p>
            </div>
            <div {...stylex.props(styles.longevityItem)}>
              <span {...stylex.props(styles.longevityKey)}>Web + Desktop</span>
              <p {...stylex.props(styles.bodyCopy)}>
                Same keyboard-first workspace in the browser and native Tauri desktop app.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* Final Conversion CTA */}
      <section aria-labelledby="cta-heading" {...stylex.props(styles.band)}>
        <div {...stylex.props(styles.container)}>
          <div {...stylex.props(styles.ctaBox)}>
            <h2 id="cta-heading" {...stylex.props(styles.sectionTitle)}>
              Ready for a workspace built for how you actually ship?
            </h2>
            <p {...stylex.props(styles.sectionSub)}>
              Start a workspace, invite your team, or connect your own Convex deployment in minutes.
            </p>
            <div {...stylex.props(styles.ctaRow)}>
              <a href={signUpHref} {...stylex.props(styles.btnPrimary)}>
                Get Started <ArrowRight size={15} aria-hidden />
              </a>
              <a href={signInHref} {...stylex.props(styles.btnSecondary)}>
                Sign In
              </a>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                {...stylex.props(styles.btnSecondary)}
              >
                Explore on GitHub <ArrowUpRight size={15} aria-hidden />
              </a>
            </div>
          </div>
        </div>
      </section>

      {/* Minimal Footer */}
      <footer {...stylex.props(styles.footer)}>
        <div {...stylex.props(styles.footerInner)}>
          <div>
            <div {...stylex.props(styles.footerBrand)}>
              <RumikMark size={20} />
              <span>Rumik</span>
            </div>
            <p {...stylex.props(styles.bodyCopy)}>
              Every piece in its place. MIT-licensed core for human and AI agent teams.
            </p>
          </div>
          <div>
            <span {...stylex.props(styles.footerColTitle)}>Product</span>
            <div {...stylex.props(styles.footerLinks)}>
              <a href="#product" {...stylex.props(styles.footerLink)}>
                Workspace preview
              </a>
              <a href="#agents" {...stylex.props(styles.footerLink)}>
                Agent leases
              </a>
              <a href="#docs" {...stylex.props(styles.footerLink)}>
                Docs &amp; .md mirror
              </a>
              <a href="#deployment" {...stylex.props(styles.footerLink)}>
                Deployment
              </a>
            </div>
          </div>
          <div>
            <span {...stylex.props(styles.footerColTitle)}>Resources</span>
            <div {...stylex.props(styles.footerLinks)}>
              <a href="/docs/" {...stylex.props(styles.footerLink)}>
                Documentation
              </a>
              <a href="/blog/" {...stylex.props(styles.footerLink)}>
                Blog
              </a>
              <a href={signUpHref} {...stylex.props(styles.footerLink)}>
                Create account
              </a>
              <a href={signInHref} {...stylex.props(styles.footerLink)}>
                Sign in
              </a>
            </div>
          </div>
          <div>
            <span {...stylex.props(styles.footerColTitle)}>Open Source</span>
            <div {...stylex.props(styles.footerLinks)}>
              <a
                href={GITHUB_URL}
                target="_blank"
                rel="noopener noreferrer"
                {...stylex.props(styles.footerLink)}
              >
                GitHub repository
              </a>
              <a
                href={`${GITHUB_URL}/blob/main/LICENSE`}
                target="_blank"
                rel="noopener noreferrer"
                {...stylex.props(styles.footerLink)}
              >
                MIT License
              </a>
            </div>
          </div>
          <div>
            <span {...stylex.props(styles.footerColTitle)}>Legal</span>
            <div {...stylex.props(styles.footerLinks)}>
              <a href={privacyHref} {...stylex.props(styles.footerLink)}>
                Privacy Policy
              </a>
              <a href={termsHref} {...stylex.props(styles.footerLink)}>
                Terms of Service
              </a>
            </div>
          </div>
        </div>
      </footer>
    </>
  );
}
