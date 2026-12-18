import { Link } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { ArrowLeft, Lock, ShieldCheck } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { paperTheme, slatePaper, v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { IssueCard, LeaseChip, RumikMark, SyncStatus } from "@rumik/web-ui";
import { HeroTerrain } from "./hero-terrain";

/** Fixed reference clock so `LeaseChip` renders deterministically in SSR and client. */
const DEMO_NOW = Date.UTC(2026, 11, 14, 12, 0, 0);
const DEMO_LEASE_EXPIRES = DEMO_NOW + 14 * 60_000;
const PUBLIC_SITE_URL = import.meta.env.DEV ? "http://localhost:4321" : "https://rumik.dev";

const styles = stylex.create({
  page: {
    backgroundColor: v5.bg,
    color: v5.ink,
    display: "grid",
    fontFamily: v5.fontUi,
    gridTemplateColumns: {
      default: "minmax(0, 1fr) minmax(0, 1.05fr)",
      "@media (max-width: 960px)": "1fr",
    },
    minHeight: "100svh",
  },
  leftPane: {
    display: "flex",
    flexDirection: "column",
    justifyContent: "space-between",
    minWidth: 0,
    paddingBlock: "24px",
    paddingInline: {
      default: "40px",
      "@media (max-width: 640px)": "20px",
    },
  },
  topBar: {
    alignItems: "center",
    display: "flex",
    gap: "12px",
    justifyContent: "space-between",
  },
  brandLink: {
    alignItems: "center",
    color: v5.ink,
    display: "inline-flex",
    fontSize: "16px",
    fontWeight: 600,
    gap: "9px",
    letterSpacing: "-0.03em",
    textDecorationLine: "none",
  },
  topRight: {
    alignItems: "center",
    display: "flex",
    gap: "10px",
  },
  themeGroup: {
    alignItems: "center",
    backgroundColor: v5.col,
    borderColor: v5.line,
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    display: "inline-flex",
    padding: "2px",
  },
  themeBtn: {
    backgroundColor: "transparent",
    borderStyle: "none",
    borderRadius: "6px",
    color: {
      ":hover": v5.ink,
      default: v5.ink3,
    },
    cursor: "pointer",
    fontFamily: "inherit",
    fontSize: "11.5px",
    fontWeight: 500,
    height: "24px",
    paddingInline: "8px",
  },
  themeBtnActive: {
    backgroundColor: v5.surf,
    boxShadow: v5.sheen,
    color: v5.ink,
  },
  backLink: {
    alignItems: "center",
    color: {
      ":hover": v5.ink,
      default: v5.ink3,
    },
    display: "inline-flex",
    fontSize: "12.5px",
    gap: "5px",
    textDecorationLine: "none",
  },
  centerWrap: {
    marginBlock: "auto",
    marginInline: "auto",
    maxWidth: "400px",
    paddingBlock: "36px",
    width: "100%",
  },
  eyebrow: {
    color: v5.ink3,
    display: "block",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    letterSpacing: "0.08em",
    marginBottom: "10px",
    textTransform: "uppercase",
  },
  title: {
    color: v5.ink,
    fontSize: "28px",
    fontWeight: 600,
    letterSpacing: "-0.035em",
    lineHeight: 1.15,
    margin: 0,
    marginBottom: "8px",
  },
  subtitle: {
    color: v5.ink2,
    fontSize: "14px",
    lineHeight: 1.55,
    margin: 0,
    marginBottom: "24px",
  },
  card: {
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    padding: "22px",
  },
  switchRow: {
    color: v5.ink2,
    fontSize: "13px",
    margin: 0,
    marginTop: "18px",
    textAlign: "center",
  },
  switchLink: {
    color: v5Accent.acc,
    fontWeight: 500,
    textDecorationLine: {
      ":hover": "underline",
      default: "none",
    },
    textUnderlineOffset: "3px",
  },
  leftFooter: {
    alignItems: "center",
    color: v5.ink3,
    display: "flex",
    flexWrap: "wrap",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    gap: "8px",
    justifyContent: "space-between",
  },
  rightPane: {
    backgroundColor: v5.side,
    borderLeftColor: v5.line,
    borderLeftStyle: "solid",
    borderLeftWidth: "1px",
    display: {
      default: "flex",
      "@media (max-width: 960px)": "none",
    },
    flexDirection: "column",
    justifyContent: "space-between",
    overflow: "hidden",
    padding: "40px 44px",
    position: "relative",
  },
  rightContent: {
    display: "flex",
    flexDirection: "column",
    gap: "24px",
    marginBlock: "auto",
    marginInline: "auto",
    maxWidth: "480px",
    position: "relative",
    width: "100%",
    zIndex: 1,
  },
  markRow: {
    alignItems: "center",
    display: "flex",
    justifyContent: "space-between",
  },
  markBadge: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line2,
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    color: v5.ink,
    display: "inline-flex",
    height: "44px",
    justifyContent: "center",
    width: "44px",
  },
  manifesto: {
    color: v5.ink,
    fontSize: "26px",
    fontWeight: 600,
    letterSpacing: "-0.03em",
    lineHeight: 1.2,
    margin: 0,
  },
  manifestoMuted: {
    color: v5.ink2,
    display: "block",
    marginTop: "4px",
  },
  specimenStack: {
    display: "flex",
    flexDirection: "column",
    gap: "12px",
  },
  specimenMeta: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "8px",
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
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    fontWeight: 600,
    gap: "5px",
    height: "22px",
    paddingInline: "9px",
  },
  govPill: {
    alignItems: "center",
    backgroundColor: v5.surf,
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink2,
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    gap: "5px",
    height: "24px",
    paddingInline: "8px",
  },
  rightFoot: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    color: v5.ink3,
    display: "flex",
    fontFamily: v5.fontMono,
    fontSize: "11px",
    justifyContent: "space-between",
    paddingTop: "16px",
    position: "relative",
    zIndex: 1,
  },
});

const noop = () => {};

type AuthShellProps = {
  eyebrow: string;
  title: string;
  subtitle: string;
  footerPrompt: string;
  footerLinkLabel: string;
  footerTo: "/auth/login" | "/auth/signup";
  redirect?: string;
  children: ReactNode;
};

export function AuthShell({
  eyebrow,
  title,
  subtitle,
  footerPrompt,
  footerLinkLabel,
  footerTo,
  redirect,
  children,
}: AuthShellProps) {
  const [theme, setTheme] = useState<"obsidian" | "paper">("obsidian");
  const isPaper = theme === "paper";

  useEffect(() => {
    const saved = window.localStorage.getItem("rumik-public-theme");
    if (saved === "paper" || saved === "obsidian") {
      setTheme(saved);
    }
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", !isPaper);
    window.localStorage.setItem("rumik-public-theme", theme);
  }, [isPaper, theme]);

  return (
    <main {...stylex.props(isPaper && paperTheme, isPaper && slatePaper, styles.page)}>
      <section aria-label={title} {...stylex.props(styles.leftPane)}>
        <div {...stylex.props(styles.topBar)}>
          <a href={PUBLIC_SITE_URL} aria-label="Rumik home" {...stylex.props(styles.brandLink)}>
            <RumikMark size={22} />
            <span>Rumik</span>
          </a>

          <div {...stylex.props(styles.topRight)}>
            <div role="group" aria-label="Theme" {...stylex.props(styles.themeGroup)}>
              <button
                type="button"
                aria-pressed={!isPaper}
                onClick={() => setTheme("obsidian")}
                {...stylex.props(styles.themeBtn, !isPaper && styles.themeBtnActive)}
              >
                Obsidian
              </button>
              <button
                type="button"
                aria-pressed={isPaper}
                onClick={() => setTheme("paper")}
                {...stylex.props(styles.themeBtn, isPaper && styles.themeBtnActive)}
              >
                Paper
              </button>
            </div>
            <a href={PUBLIC_SITE_URL} {...stylex.props(styles.backLink)}>
              <ArrowLeft size={13} aria-hidden /> Home
            </a>
          </div>
        </div>

        <div {...stylex.props(styles.centerWrap)}>
          <span {...stylex.props(styles.eyebrow)}>{eyebrow}</span>
          <h1 {...stylex.props(styles.title)}>{title}</h1>
          <p {...stylex.props(styles.subtitle)}>{subtitle}</p>

          <div {...stylex.props(styles.card)}>{children}</div>

          <p {...stylex.props(styles.switchRow)}>
            {footerPrompt}{" "}
            <Link to={footerTo} search={{ redirect }} {...stylex.props(styles.switchLink)}>
              {footerLinkLabel}
            </Link>
          </p>
        </div>

        <div {...stylex.props(styles.leftFooter)}>
          <span>Auth runs inside your Convex deployment</span>
          <span>MIT Core</span>
        </div>
      </section>

      <aside aria-label="Rumik workspace preview" {...stylex.props(styles.rightPane)}>
        <HeroTerrain variant="panel" />

        <div {...stylex.props(styles.rightContent)}>
          <div {...stylex.props(styles.markRow)}>
            <span {...stylex.props(styles.markBadge)}>
              <RumikMark size={24} />
            </span>
            <SyncStatus state="synced" label="Synced · r5 · local 0 ms" />
          </div>

          <p {...stylex.props(styles.manifesto)}>
            Every piece in its place.
            <span {...stylex.props(styles.manifestoMuted)}>
              Specs, issues, and agent drafts under one roof.
            </span>
          </p>

          <div {...stylex.props(styles.specimenStack)}>
            <IssueCard
              issueKey="RMK-11"
              title="Tiered sync: HOT, WARM and COLD scopes"
              statusCategory="started"
              statusName="In Progress"
              priority={1}
              labels={[{ name: "Core Sync", color: "#6E93C4" }]}
              assigneeName="Cris S."
              selected
              lease={{
                agentName: "Claude",
                expiresAt: DEMO_LEASE_EXPIRES,
                runUrlMode: "text",
                now: DEMO_NOW,
              }}
              onOpen={noop}
            />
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
            <div {...stylex.props(styles.specimenMeta)}>
              <span {...stylex.props(styles.draftPill)}>
                <Lock size={10} aria-hidden /> Private draft · only you
              </span>
              <span {...stylex.props(styles.govPill)}>
                <ShieldCheck size={12} aria-hidden /> Scoped permissions
              </span>
              <LeaseChip
                agentName="Claude"
                expiresAt={DEMO_LEASE_EXPIRES}
                runUrlMode="text"
                now={DEMO_NOW}
              />
            </div>
          </div>
        </div>

        <div {...stylex.props(styles.rightFoot)}>
          <span>Unlimited humans &amp; agents</span>
          <span>No per-seat fees</span>
        </div>
      </aside>
    </main>
  );
}
