import { Link } from "@tanstack/react-router";
import * as stylex from "@stylexjs/stylex";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { RumikMark } from "@rumik/web-ui";
import { setThemePreference, useIsDark } from "@/lib/theme/store";

const GITHUB_URL = "https://github.com/niway-dev/rumik-workspace";

export const legalStyles = stylex.create({
  page: {
    backgroundColor: v5.bg,
    color: v5.ink,
    fontFamily: v5.fontUi,
    minHeight: "100svh",
  },
  header: {
    backdropFilter: "blur(12px)",
    backgroundColor: v5.bg,
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    position: "sticky",
    top: 0,
    zIndex: 40,
  },
  headerInner: {
    alignItems: "center",
    display: "flex",
    gap: "16px",
    height: "56px",
    justifyContent: "space-between",
    marginInline: "auto",
    maxWidth: "820px",
    paddingInline: {
      default: "24px",
      "@media (max-width: 640px)": "16px",
    },
  },
  brand: {
    alignItems: "center",
    color: v5.ink,
    display: "inline-flex",
    fontSize: "16px",
    fontWeight: 600,
    gap: "9px",
    letterSpacing: "-0.03em",
    textDecorationLine: "none",
  },
  headerActions: {
    alignItems: "center",
    display: "flex",
    gap: "12px",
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
    borderRadius: "6px",
    borderStyle: "none",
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
      default: v5.ink2,
    },
    display: "inline-flex",
    fontSize: "13px",
    gap: "5px",
    textDecorationLine: "none",
  },
  main: {
    marginInline: "auto",
    maxWidth: "820px",
    paddingBlock: {
      default: "48px 72px",
      "@media (max-width: 640px)": "32px 56px",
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
    fontSize: "11.5px",
    letterSpacing: "0.08em",
    marginBottom: "10px",
    textTransform: "uppercase",
  },
  title: {
    color: v5.ink,
    fontSize: {
      default: "36px",
      "@media (max-width: 640px)": "28px",
    },
    fontWeight: 600,
    letterSpacing: "-0.04em",
    lineHeight: 1.12,
    margin: 0,
    marginBottom: "12px",
  },
  lead: {
    color: v5.ink2,
    fontSize: "15.5px",
    lineHeight: 1.6,
    margin: 0,
    marginBottom: "14px",
  },
  updated: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "12px",
    margin: 0,
  },
  article: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "28px",
    marginTop: "28px",
    paddingTop: "28px",
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
  },
  h2: {
    color: v5.ink,
    fontSize: "18px",
    fontWeight: 600,
    letterSpacing: "-0.02em",
    lineHeight: 1.3,
    margin: 0,
  },
  h3: {
    color: v5.ink,
    fontSize: "14.5px",
    fontWeight: 600,
    margin: 0,
    marginTop: "4px",
  },
  p: {
    color: v5.ink2,
    fontSize: "14.5px",
    lineHeight: 1.68,
    margin: 0,
  },
  list: {
    color: v5.ink2,
    display: "flex",
    flexDirection: "column",
    fontSize: "14.5px",
    gap: "8px",
    lineHeight: 1.65,
    margin: 0,
    paddingLeft: "20px",
  },
  strong: {
    color: v5.ink,
    fontWeight: 600,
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
  link: {
    color: v5Accent.acc,
    textDecorationLine: {
      ":hover": "underline",
      default: "none",
    },
    textUnderlineOffset: "3px",
  },
  footer: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    marginTop: "48px",
    paddingTop: "24px",
  },
  footerRow: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "12px 20px",
    justifyContent: "space-between",
  },
  footerLinks: {
    alignItems: "center",
    display: "flex",
    flexWrap: "wrap",
    gap: "16px",
  },
  footerLink: {
    color: {
      ":hover": v5.ink,
      default: v5.ink2,
    },
    fontSize: "13px",
    textDecorationLine: "none",
  },
  footerMeta: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
  },
});

const LEGAL_PAGES = [
  { id: "privacy", to: "/privacy", label: "Privacy Policy" },
  { id: "terms", to: "/terms", label: "Terms of Service" },
  { id: "data-protection", to: "/data-protection", label: "Data Protection" },
] as const;

export type LegalPageShellProps = {
  title: string;
  lead: string;
  lastUpdated: string;
  current: (typeof LEGAL_PAGES)[number]["id"];
  children: ReactNode;
};

export function LegalPageShell({
  title,
  lead,
  lastUpdated,
  current,
  children,
}: LegalPageShellProps) {
  const dark = useIsDark();

  return (
    <div {...stylex.props(legalStyles.page)}>
      <header {...stylex.props(legalStyles.header)}>
        <div {...stylex.props(legalStyles.headerInner)}>
          <Link to="/" aria-label="Rumik home" {...stylex.props(legalStyles.brand)}>
            <RumikMark size={22} />
            <span>Rumik</span>
          </Link>

          <div {...stylex.props(legalStyles.headerActions)}>
            <div role="group" aria-label="Theme" {...stylex.props(legalStyles.themeGroup)}>
              <button
                type="button"
                aria-pressed={dark}
                onClick={() => setThemePreference("dark")}
                {...stylex.props(legalStyles.themeBtn, dark && legalStyles.themeBtnActive)}
              >
                Obsidian
              </button>
              <button
                type="button"
                aria-pressed={!dark}
                onClick={() => setThemePreference("light")}
                {...stylex.props(legalStyles.themeBtn, !dark && legalStyles.themeBtnActive)}
              >
                Paper
              </button>
            </div>
            <Link to="/" {...stylex.props(legalStyles.backLink)}>
              <ArrowLeft size={14} aria-hidden /> Home
            </Link>
          </div>
        </div>
      </header>

      <main {...stylex.props(legalStyles.main)}>
        <span {...stylex.props(legalStyles.eyebrow)}>Rumik Cloud · Legal</span>
        <h1 {...stylex.props(legalStyles.title)}>{title}</h1>
        <p {...stylex.props(legalStyles.lead)}>{lead}</p>
        <p {...stylex.props(legalStyles.updated)}>Last updated: {lastUpdated}</p>

        <article {...stylex.props(legalStyles.article)}>{children}</article>

        <footer {...stylex.props(legalStyles.footer)}>
          <div {...stylex.props(legalStyles.footerRow)}>
            <div {...stylex.props(legalStyles.footerLinks)}>
              <Link to="/" {...stylex.props(legalStyles.footerLink)}>
                Home
              </Link>
              {LEGAL_PAGES.filter((page) => page.id !== current).map((page) => (
                <Link key={page.id} to={page.to} {...stylex.props(legalStyles.footerLink)}>
                  {page.label}
                </Link>
              ))}
              <a
                href={`${GITHUB_URL}/blob/main/LICENSE`}
                target="_blank"
                rel="noopener noreferrer"
                {...stylex.props(legalStyles.footerLink)}
              >
                AGPL-3.0 License
              </a>
            </div>
            <span {...stylex.props(legalStyles.footerMeta)}>rumik.dev · operated by Niway</span>
          </div>
        </footer>
      </main>
    </div>
  );
}
