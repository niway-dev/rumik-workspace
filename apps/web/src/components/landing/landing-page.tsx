import * as stylex from "@stylexjs/stylex";
import { ArrowDown, ArrowRight, ArrowUpRight, Menu, X } from "lucide-react";
import { useEffect, useState } from "react";
import { paperTheme, slatePaper, v5, v5Accent } from "@rumik/tokens/v5.stylex";
import { RumikMark } from "@rumik/web-ui";
import { APP_URL, GITHUB_URL, appHref } from "../../lib/site";
import { HeroTerrain } from "./hero-terrain";
import { LandingSections } from "./landing-sections";
import { StoneHeroStage } from "./stone-hero-stage";
import { WorkspacePreview, type PreviewTab } from "./workspace-preview";

const styles = stylex.create({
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
    maxWidth: "1200px",
    paddingInline: {
      default: "24px",
      "@media (max-width: 640px)": "16px",
    },
  },
  brand: {
    alignItems: "center",
    color: v5.ink,
    display: "inline-flex",
    fontSize: "17px",
    fontWeight: 600,
    gap: "9px",
    letterSpacing: "-0.03em",
    textDecorationLine: "none",
  },
  nav: {
    alignItems: "center",
    display: {
      default: "flex",
      "@media (max-width: 960px)": "none",
    },
    gap: "4px",
  },
  navLink: {
    alignItems: "center",
    borderRadius: "6px",
    color: {
      ":hover": v5.ink,
      default: v5.ink2,
    },
    display: "inline-flex",
    fontSize: "13px",
    fontWeight: 500,
    gap: "4px",
    height: "32px",
    paddingInline: "10px",
    textDecorationLine: "none",
  },
  headerActions: {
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
    display: {
      default: "inline-flex",
      "@media (max-width: 640px)": "none",
    },
    padding: "2px",
  },
  themeGroupMobile: {
    display: "inline-flex",
    width: "fit-content",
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
    fontSize: "12px",
    fontWeight: 500,
    height: "24px",
    paddingInline: "9px",
  },
  themeBtnActive: {
    backgroundColor: v5.surf,
    boxShadow: v5.sheen,
    color: v5.ink,
  },
  signInDesktop: {
    alignItems: "center",
    borderRadius: "6px",
    color: {
      ":hover": v5.ink,
      default: v5.ink2,
    },
    display: {
      default: "inline-flex",
      "@media (max-width: 960px)": "none",
    },
    fontSize: "13px",
    fontWeight: 500,
    height: "32px",
    paddingInline: "10px",
    textDecorationLine: "none",
  },
  navCta: {
    alignItems: "center",
    backgroundColor: v5.cta,
    borderRadius: "7px",
    color: v5.ctaInk,
    display: "inline-flex",
    fontSize: "13px",
    fontWeight: 600,
    height: "32px",
    paddingInline: "13px",
    textDecorationLine: "none",
  },
  menuBtn: {
    alignItems: "center",
    backgroundColor: "transparent",
    borderColor: v5.line2,
    borderRadius: "7px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    cursor: "pointer",
    display: {
      default: "none",
      "@media (max-width: 960px)": "inline-flex",
    },
    height: "32px",
    justifyContent: "center",
    padding: 0,
    width: "32px",
  },
  mobileDrawer: {
    backgroundColor: v5.col,
    borderBottomColor: v5.line2,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    display: {
      default: "none",
      "@media (max-width: 960px)": "flex",
    },
    flexDirection: "column",
    gap: "12px",
    paddingBlock: "16px",
    paddingInline: "20px",
  },
  mobileLink: {
    color: v5.ink,
    fontSize: "14px",
    fontWeight: 500,
    paddingBlock: "4px",
    textDecorationLine: "none",
  },
  mobileDivider: {
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    paddingTop: "12px",
  },
  hero: {
    overflow: "hidden",
    paddingBottom: "28px",
    paddingTop: {
      default: "36px",
      "@media (max-width: 900px)": "28px",
    },
    position: "relative",
  },
  heroGrid: {
    alignItems: "center",
    display: "grid",
    gap: {
      default: "40px",
      "@media (max-width: 900px)": "28px",
    },
    gridTemplateColumns: {
      default: "minmax(0, 1fr) minmax(0, 1fr)",
      "@media (max-width: 900px)": "1fr",
    },
    marginInline: "auto",
    maxWidth: "1200px",
    minHeight: {
      default: "560px",
      "@media (max-width: 900px)": "auto",
    },
    paddingInline: {
      default: "24px",
      "@media (max-width: 640px)": "16px",
    },
    position: "relative",
    zIndex: 1,
  },
  intro: {
    alignItems: {
      default: "flex-start",
      "@media (max-width: 900px)": "center",
    },
    display: "flex",
    flexDirection: "column",
    textAlign: {
      default: "left",
      "@media (max-width: 900px)": "center",
    },
  },
  eyebrow: {
    alignItems: "center",
    color: v5.ink2,
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: "12px",
    gap: "9px",
    marginBottom: "22px",
  },
  liveDot: {
    backgroundColor: v5.live,
    borderRadius: "50%",
    height: "6px",
    width: "6px",
  },
  h1: {
    color: v5.ink,
    fontSize: {
      default: "76px",
      "@media (max-width: 1120px)": "60px",
      "@media (max-width: 640px)": "44px",
    },
    fontWeight: 600,
    letterSpacing: "-0.055em",
    lineHeight: 0.98,
    margin: 0,
    marginBottom: "24px",
  },
  lead: {
    color: v5.ink2,
    fontSize: {
      default: "18px",
      "@media (max-width: 640px)": "16px",
    },
    letterSpacing: "-0.015em",
    lineHeight: 1.58,
    margin: 0,
    maxWidth: "470px",
  },
  heroCtas: {
    display: "flex",
    flexWrap: "wrap",
    gap: "10px",
    justifyContent: {
      default: "flex-start",
      "@media (max-width: 900px)": "center",
    },
    marginBottom: "18px",
    marginTop: "30px",
  },
  heroBtnPrimary: {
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
    height: "44px",
    outlineColor: {
      ":focus-visible": v5Accent.acc,
      default: "transparent",
    },
    outlineOffset: "2px",
    outlineStyle: {
      ":focus-visible": "solid",
      default: "none",
    },
    outlineWidth: "2px",
    paddingInline: "18px",
    textDecorationLine: "none",
  },
  heroBtnSecondary: {
    alignItems: "center",
    backgroundColor: {
      ":hover": v5.hov,
      default: v5.bg,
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
    height: "44px",
    outlineColor: {
      ":focus-visible": v5Accent.acc,
      default: "transparent",
    },
    outlineOffset: "2px",
    outlineStyle: {
      ":focus-visible": "solid",
      default: "none",
    },
    outlineWidth: "2px",
    paddingInline: "18px",
    textDecorationLine: "none",
  },
  heroMeta: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "11.5px",
  },
});

type LandingPageProps = {
  appUrl?: string;
};

export function LandingPage({ appUrl = APP_URL }: LandingPageProps) {
  const [theme, setTheme] = useState<"obsidian" | "paper">("obsidian");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [previewTab, setPreviewTab] = useState<PreviewTab>("board");

  const isPaper = theme === "paper";
  const signInHref = appHref("/auth/login", appUrl);
  const signUpHref = appHref("/auth/signup", appUrl);

  useEffect(() => {
    const saved = window.localStorage.getItem("rumik-public-theme");
    if (saved === "paper" || saved === "obsidian") {
      setTheme(saved);
    }
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", !isPaper);
    document.documentElement.classList.toggle("paper", isPaper);
    window.localStorage.setItem("rumik-public-theme", theme);
  }, [isPaper, theme]);

  const handleJumpToPreview = (tab: PreviewTab) => {
    setPreviewTab(tab);
    const target = document.getElementById("product");
    target?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <div {...stylex.props(isPaper && paperTheme, isPaper && slatePaper, styles.page)}>
      {/* Sticky Minimal Header */}
      <header {...stylex.props(styles.header)}>
        <div {...stylex.props(styles.headerInner)}>
          <a href="#top" aria-label="Rumik home" {...stylex.props(styles.brand)}>
            <RumikMark size={24} />
            <span>Rumik</span>
          </a>

          <nav aria-label="Primary" {...stylex.props(styles.nav)}>
            <a href="#product" {...stylex.props(styles.navLink)}>
              Product
            </a>
            <a href="#agents" {...stylex.props(styles.navLink)}>
              Agents
            </a>
            <a href="/docs/" {...stylex.props(styles.navLink)}>
              Docs
            </a>
            <a href="/blog/" {...stylex.props(styles.navLink)}>
              Blog
            </a>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              {...stylex.props(styles.navLink)}
            >
              GitHub <ArrowUpRight size={13} aria-hidden />
            </a>
          </nav>

          <div {...stylex.props(styles.headerActions)}>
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

            <a href={signInHref} {...stylex.props(styles.signInDesktop)}>
              Sign In
            </a>
            <a href={signUpHref} {...stylex.props(styles.navCta)}>
              Get Started
            </a>

            <button
              type="button"
              aria-label={mobileMenuOpen ? "Close menu" : "Open menu"}
              aria-expanded={mobileMenuOpen}
              aria-controls="landing-mobile-menu"
              onClick={() => setMobileMenuOpen((open) => !open)}
              {...stylex.props(styles.menuBtn)}
            >
              {mobileMenuOpen ? <X size={16} aria-hidden /> : <Menu size={16} aria-hidden />}
            </button>
          </div>
        </div>

        {mobileMenuOpen ? (
          <div id="landing-mobile-menu" {...stylex.props(styles.mobileDrawer)}>
            <a
              href="#product"
              onClick={() => setMobileMenuOpen(false)}
              {...stylex.props(styles.mobileLink)}
            >
              Product
            </a>
            <a
              href="#agents"
              onClick={() => setMobileMenuOpen(false)}
              {...stylex.props(styles.mobileLink)}
            >
              Agents
            </a>
            <a
              href="/docs/"
              onClick={() => setMobileMenuOpen(false)}
              {...stylex.props(styles.mobileLink)}
            >
              Docs
            </a>
            <a
              href="/blog/"
              onClick={() => setMobileMenuOpen(false)}
              {...stylex.props(styles.mobileLink)}
            >
              Blog
            </a>
            <a
              href={GITHUB_URL}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setMobileMenuOpen(false)}
              {...stylex.props(styles.mobileLink)}
            >
              GitHub ↗
            </a>

            <div {...stylex.props(styles.mobileDivider)}>
              <a
                href={signInHref}
                onClick={() => setMobileMenuOpen(false)}
                {...stylex.props(styles.mobileLink)}
              >
                Sign In
              </a>
              <div
                role="group"
                aria-label="Theme"
                {...stylex.props(styles.themeGroup, styles.themeGroupMobile)}
              >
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
            </div>
          </div>
        ) : null}
      </header>

      <main id="top">
        {/* Hero Section: Two-column editorial intro + Cusco Twelve-Angled Stone animation */}
        <section aria-label="Rumik introduction" {...stylex.props(styles.hero)}>
          <HeroTerrain />
          <div {...stylex.props(styles.heroGrid)}>
            <div {...stylex.props(styles.intro)}>
              <span {...stylex.props(styles.eyebrow)}>
                <span aria-hidden="true" {...stylex.props(styles.liveDot)} />
                Local-first workspace · Open source
              </span>
              <h1 {...stylex.props(styles.h1)}>
                Every piece
                <br />
                in its place.
              </h1>
              <p {...stylex.props(styles.lead)}>
                Keep issues, specs, and project knowledge together in files you own. Give AI agents
                the same context and review their changes before they go live.
              </p>
              <div {...stylex.props(styles.heroCtas)}>
                <a href={signUpHref} {...stylex.props(styles.heroBtnPrimary)}>
                  Get Started <ArrowRight size={15} aria-hidden />
                </a>
                <a href="/docs/" {...stylex.props(styles.heroBtnSecondary)}>
                  Read the docs <ArrowDown size={15} aria-hidden />
                </a>
              </div>
              <small {...stylex.props(styles.heroMeta)}>
                MIT license · Web &amp; desktop · No seat fees
              </small>
            </div>

            <StoneHeroStage paper={isPaper} />
          </div>
        </section>

        {/* Interactive Real-Component Workspace Preview */}
        <WorkspacePreview activeTab={previewTab} onTabChange={setPreviewTab} />

        {/* Manifesto, Problem Contrast, Feature Bento, Deployment, Longevity, CTA & Footer */}
        <LandingSections appUrl={appUrl} onJumpToPreview={handleJumpToPreview} />
      </main>
    </div>
  );
}
