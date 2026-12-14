import { convexQuery } from "@convex-dev/react-query";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link, Navigate } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { RumikMark } from "@rumik/web-ui";
import { v5 } from "@rumik/tokens/v5.stylex";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { Bot, Lock, Zap, type LucideIcon } from "lucide-react";

export const Route = createFileRoute("/")({
  component: HomePage,
});

const styles = stylex.create({
  page: {
    backgroundColor: "var(--background)",
    boxSizing: "border-box",
    color: "var(--foreground)",
    display: "flex",
    flexDirection: "column",
    minHeight: "100svh",
  },
  header: {
    alignItems: "center",
    borderBottomColor: "var(--border)",
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    height: "52px",
    justifyContent: "space-between",
    paddingInline: "20px",
  },
  brand: {
    alignItems: "center",
    color: "var(--foreground)",
    display: "inline-flex",
    fontSize: "14px",
    fontWeight: 600,
    gap: "8px",
    letterSpacing: "-0.01em",
  },
  nav: { alignItems: "center", display: "flex", gap: "6px" },
  main: {
    alignItems: "center",
    boxSizing: "border-box",
    display: "flex",
    flex: 1,
    flexDirection: "column",
    gap: "56px",
    justifyContent: "center",
    paddingBlock: "64px",
    paddingInline: "20px",
  },
  hero: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: "18px",
    maxWidth: "620px",
    textAlign: "center",
  },
  tile: {
    alignItems: "center",
    backgroundColor: "var(--card)",
    borderColor: "var(--border)",
    borderRadius: "12px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    display: "inline-flex",
    height: "52px",
    justifyContent: "center",
    width: "52px",
  },
  title: {
    fontSize: "34px",
    fontWeight: 600,
    letterSpacing: "-0.025em",
    lineHeight: 1.15,
    margin: 0,
    textWrap: "balance",
  },
  subtitle: {
    color: "var(--muted-foreground)",
    fontSize: "15px",
    lineHeight: 1.55,
    margin: 0,
    maxWidth: "520px",
    textWrap: "balance",
  },
  ctas: {
    display: "flex",
    flexWrap: "wrap",
    gap: "10px",
    justifyContent: "center",
    marginTop: "6px",
  },
  button: {
    alignItems: "center",
    borderRadius: "8px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "inline-flex",
    fontSize: "13px",
    fontWeight: 500,
    height: "36px",
    justifyContent: "center",
    outline: "none",
    paddingInline: "16px",
    textDecoration: "none",
    transitionDuration: "120ms",
    transitionProperty: "background-color, border-color",
  },
  buttonCompact: { height: "30px", paddingInline: "12px" },
  primary: {
    backgroundColor: {
      ":hover": "color-mix(in oklab, var(--primary) 85%, transparent)",
      default: "var(--primary)",
    },
    borderColor: "transparent",
    boxShadow: {
      ":focus-visible": "0 0 0 2px var(--background), 0 0 0 4px var(--ring)",
      default: "none",
    },
    color: "var(--primary-foreground)",
    fontWeight: 600,
  },
  outline: {
    backgroundColor: {
      ":hover": "var(--accent)",
      default: "transparent",
    },
    borderColor: "var(--input)",
    boxShadow: {
      ":focus-visible": "0 0 0 2px var(--background), 0 0 0 4px var(--ring)",
      default: "none",
    },
    color: "var(--foreground)",
  },
  ghost: {
    backgroundColor: {
      ":hover": "var(--accent)",
      default: "transparent",
    },
    borderColor: "transparent",
    boxShadow: {
      ":focus-visible": "0 0 0 2px var(--background), 0 0 0 4px var(--ring)",
      default: "none",
    },
    color: "var(--muted-foreground)",
  },
  features: {
    display: "grid",
    gap: "12px",
    gridTemplateColumns: {
      "@media (min-width: 760px)": "repeat(3, 1fr)",
      default: "1fr",
    },
    listStyle: "none",
    margin: 0,
    maxWidth: "880px",
    padding: 0,
    width: "100%",
  },
  feature: {
    backgroundColor: "var(--card)",
    borderColor: "var(--border)",
    borderRadius: "10px",
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    padding: "16px",
  },
  featureHead: {
    alignItems: "center",
    color: "var(--foreground)",
    display: "flex",
    fontSize: "13.5px",
    fontWeight: 500,
    gap: "8px",
  },
  featureIcon: { color: "var(--muted-foreground)", flexShrink: 0 },
  featureText: {
    color: "var(--muted-foreground)",
    fontSize: "13px",
    lineHeight: 1.5,
    margin: 0,
  },
  footer: {
    alignItems: "center",
    borderTopColor: "var(--border)",
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    color: "var(--muted-foreground)",
    display: "flex",
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
    justifyContent: "center",
    paddingBlock: "18px",
  },
});

const FEATURES: ReadonlyArray<{ icon: LucideIcon; title: string; text: string }> = [
  {
    icon: Zap,
    title: "Local-first speed",
    text: "Every edit lands on your device first and syncs in the background, so the app never waits on the network.",
  },
  {
    icon: Lock,
    title: "Private drafts & publish",
    text: "Write in private, then publish when it is ready. Nothing reaches your team until you say so.",
  },
  {
    icon: Bot,
    title: "Agent-native core",
    text: "Agents hold leases and read and write through the same scoped API your team uses.",
  },
];

function HomePage() {
  const { isAuthenticated } = Route.useRouteContext();
  return isAuthenticated ? <WorkspaceRedirect /> : <Landing />;
}

/** Signed in: forward to the first workspace by name, or to onboarding when there is none. */
function WorkspaceRedirect() {
  const { data: workspaces } = useQuery(convexQuery(api.workspaces.listMyWorkspaces, {}));
  if (workspaces === undefined) return null;
  const first = workspaces[0];
  if (first === undefined) return <Navigate to="/onboarding" replace />;
  return <Navigate to="/w/$slug" params={{ slug: first.slug }} replace />;
}

function Landing() {
  return (
    <div {...stylex.props(styles.page)}>
      <header {...stylex.props(styles.header)}>
        <span {...stylex.props(styles.brand)}>
          <RumikMark size={20} />
          Rumik
        </span>
        <nav aria-label="Account" {...stylex.props(styles.nav)}>
          <Link
            to="/auth/login"
            {...stylex.props(styles.button, styles.buttonCompact, styles.ghost)}
          >
            Sign in
          </Link>
          <Link
            to="/auth/signup"
            {...stylex.props(styles.button, styles.buttonCompact, styles.primary)}
          >
            Get started
          </Link>
        </nav>
      </header>

      <main {...stylex.props(styles.main)}>
        <section {...stylex.props(styles.hero)}>
          <span {...stylex.props(styles.tile)}>
            <RumikMark size={28} />
          </span>
          <h1 {...stylex.props(styles.title)}>Local-first workspace for docs, specs and issues</h1>
          <p {...stylex.props(styles.subtitle)}>
            Built for human and AI agent teams on Convex. Keyboard-first, private drafts by default.
          </p>
          <div {...stylex.props(styles.ctas)}>
            <Link to="/auth/signup" {...stylex.props(styles.button, styles.primary)}>
              Create account
            </Link>
            <Link to="/auth/login" {...stylex.props(styles.button, styles.outline)}>
              Sign in
            </Link>
          </div>
        </section>

        <ul {...stylex.props(styles.features)}>
          {FEATURES.map(({ icon: Icon, title, text }) => (
            <li key={title} {...stylex.props(styles.feature)}>
              <span {...stylex.props(styles.featureHead)}>
                <Icon
                  size={15}
                  strokeWidth={1.5}
                  aria-hidden
                  {...stylex.props(styles.featureIcon)}
                />
                {title}
              </span>
              <p {...stylex.props(styles.featureText)}>{text}</p>
            </li>
          ))}
        </ul>
      </main>

      <footer {...stylex.props(styles.footer)}>Rumik · Open-source MIT core</footer>
    </div>
  );
}
