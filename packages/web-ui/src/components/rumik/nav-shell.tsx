import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { ArrowLeft } from "lucide-react";
import type { ReactNode } from "react";
import { useUiCopy } from "../../lib/copy/context";
import { AppShell } from "./app-shell";
import { AreaPanel, type AreaPanelProps } from "./area-panel";
import { Rail, type AreaResolver, type RailProps } from "./rail";

const phone = "@media (max-width: 820px)";

const styles = stylex.create({
  railBox: { display: "contents" },
  railStacked: { display: { default: "contents", [phone]: "none" } },
  headerRow: { alignItems: "flex-end", display: "flex", gap: "4px" },
  headerMain: { flex: "1 1 auto", minWidth: 0 },
  exit: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: { default: "none", [phone]: "inline-flex" },
    flexShrink: 0,
    fontFamily: "inherit",
    fontSize: typeScale.label,
    gap: "5px",
    height: "28px",
    marginBlockStart: "8px",
    marginInlineEnd: "8px",
    paddingInline: "8px",
    textDecoration: "none",
  },
});

export type NavShellProps = {
  rail: RailProps;
  panel: AreaPanelProps;
  children: ReactNode;
  footer?: ReactNode;
  /** Fill the parent's height instead of the viewport's: for an app that has chrome above the shell. */
  fill?: boolean;
  /** Hide the panel and keep the rail (`⌘\` on the docs screens). */
  panelHidden?: boolean;
  /**
   * On a phone (820px and below), put the panel over the page at full width and drop the rail; the
   * panel's header then carries the way back to Home. For an area whose panel is its menu, such as
   * Settings. Every other area keeps rail, panel and page side by side.
   */
  stackOnPhone?: boolean;
  /** The words of that way back. */
  exitLabel?: string;
};

/** The way out of a stacked area on a phone, where the rail is not shown. */
function PhoneExit({ resolve, label }: { resolve: AreaResolver; label: string }) {
  const { href, onClick } = resolve("home");
  const inner = (
    <>
      <ArrowLeft size={14} aria-hidden />
      {label}
    </>
  );
  return href === undefined ? (
    <button type="button" onClick={onClick} {...stylex.props(styles.exit)}>
      {inner}
    </button>
  ) : (
    <a href={href} onClick={onClick} {...stylex.props(styles.exit)}>
      {inner}
    </a>
  );
}

/**
 * The shared shell of both apps: the rail, the panel and the main canvas. An app composes it once
 * and feeds it the area on screen, so Home, Issues, Docs, Notes, Calendar and Settings share one
 * frame instead of each screen choosing its own sidebar.
 */
export function NavShell({
  rail,
  panel,
  children,
  footer,
  fill,
  panelHidden = false,
  stackOnPhone = false,
  exitLabel,
}: NavShellProps) {
  const copy = useUiCopy().nav.rail;
  return (
    <AppShell
      fill={fill}
      footer={footer}
      stackOnPhone={stackOnPhone}
      sidebar={
        <>
          <div {...stylex.props(stackOnPhone ? styles.railStacked : styles.railBox)}>
            <Rail {...rail} />
          </div>
          {/* Hidden, not unmounted: the screen in the panel keeps its state and key handlers. */}
          <div style={{ display: panelHidden ? "none" : "contents" }}>
            <AreaPanel
              {...panel}
              {...(stackOnPhone
                ? {
                    stackOnPhone,
                    header: (
                      <div {...stylex.props(styles.headerRow)}>
                        <div {...stylex.props(styles.headerMain)}>{panel.header}</div>
                        <PhoneExit resolve={rail.resolve} label={exitLabel ?? copy.backToHome} />
                      </div>
                    ),
                  }
                : {})}
            />
          </div>
        </>
      }
    >
      {children}
    </AppShell>
  );
}
