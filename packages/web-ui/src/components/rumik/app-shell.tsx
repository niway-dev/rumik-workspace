import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { ReactNode } from "react";

const styles = stylex.create({
  shell: {
    backgroundColor: v5.bg,
    color: v5.ink,
    display: "flex",
    fontFamily: v5.fontUi,
    // Exactly the viewport, never taller: the page itself never scrolls. The sidebar and the main
    // canvas scroll inside, so a tall screen does not add a scrollbar around the whole app.
    height: "100dvh",
    maxWidth: "100%",
    overflow: "hidden",
    width: "100%",
  },
  fill: { height: "100%", minHeight: 0 },
  stacked: { flexDirection: { default: null, "@media (max-width: 820px)": "column" } },
  canvas: {
    display: "flex",
    flex: "1 1 0",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
    overflow: "hidden",
  },
  main: {
    backgroundColor: v5.bg,
    display: "flex",
    flex: "1 1 0",
    flexDirection: "column",
    minHeight: 0,
    minWidth: 0,
    // A screen that is a plain page (settings, today) scrolls here; a screen with its own scroll
    // areas (issues, docs) fills the height and never overflows it.
    overflowY: "auto",
  },
});

export type AppShellProps = {
  sidebar: ReactNode;
  children: ReactNode;
  /** In-layout strip rendered after `<main>` so it takes its own height and never covers content. */
  footer?: ReactNode;
  /** Fill the parent's height instead of the viewport's: for an app that has chrome above the shell. */
  fill?: boolean;
  /** On a phone (820px and below) the sidebar slot goes over the canvas instead of beside it. */
  stackOnPhone?: boolean;
};

/** Two columns: the sidebar slot (a sidebar, or the rail and panel of `NavShell`) and the main canvas. */
export function AppShell({
  sidebar,
  children,
  footer,
  fill = false,
  stackOnPhone = false,
}: AppShellProps) {
  return (
    <div {...stylex.props(styles.shell, fill && styles.fill, stackOnPhone && styles.stacked)}>
      {sidebar}
      <div {...stylex.props(styles.canvas)}>
        <main {...stylex.props(styles.main)}>{children}</main>
        {footer}
      </div>
    </div>
  );
}
