import type { ReactNode } from "react";
import { AppShell } from "./app-shell";
import { AreaPanel, type AreaPanelProps } from "./area-panel";
import { Rail, type RailProps } from "./rail";

export type NavShellProps = {
  rail: RailProps;
  panel: AreaPanelProps;
  children: ReactNode;
  /** Fill the parent's height instead of the viewport's: for an app that has chrome above the shell. */
  fill?: boolean;
};

/**
 * The shared shell of both apps: the rail, the panel and the main canvas. An app composes it once
 * and feeds it the area on screen, so Home, Issues, Docs, Notes, Calendar and Settings share one
 * frame instead of each screen choosing its own sidebar.
 */
export function NavShell({ rail, panel, children, fill }: NavShellProps) {
  return (
    <AppShell
      fill={fill}
      sidebar={
        <>
          <Rail {...rail} />
          <AreaPanel {...panel} />
        </>
      }
    >
      {children}
    </AppShell>
  );
}
