import type { ReactNode } from "react";
import { AppShell } from "./app-shell";
import { AreaPanel, type AreaPanelProps } from "./area-panel";
import { Rail, type RailProps } from "./rail";

export type NavShellProps = {
  rail: RailProps;
  panel: AreaPanelProps;
  children: ReactNode;
  /** In-layout footer rendered after `<main>` (e.g. the unpublished changes strip). */
  footer?: ReactNode;
  /** Fill the parent's height instead of the viewport's: for an app that has chrome above the shell. */
  fill?: boolean;
  /** Hide the panel and keep the rail (`⌘\` on the docs screens). */
  panelHidden?: boolean;
};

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
}: NavShellProps) {
  return (
    <AppShell
      fill={fill}
      footer={footer}
      sidebar={
        <>
          <Rail {...rail} />
          {/* Hidden, not unmounted: the screen in the panel keeps its state and key handlers. */}
          <div style={{ display: panelHidden ? "none" : "contents" }}>
            <AreaPanel {...panel} />
          </div>
        </>
      }
    >
      {children}
    </AppShell>
  );
}
