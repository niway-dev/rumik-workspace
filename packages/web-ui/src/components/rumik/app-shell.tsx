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
    overflow: "hidden",
  },
  fill: { height: "100%", minHeight: 0 },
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
  /** Fill the parent's height instead of the viewport's: for an app that has chrome above the shell. */
  fill?: boolean;
};

/** Two columns: the sidebar slot (a sidebar, or the rail and panel of `NavShell`) and the main canvas. */
export function AppShell({ sidebar, children, fill = false }: AppShellProps) {
  return (
    <div {...stylex.props(styles.shell, fill && styles.fill)}>
      {sidebar}
      <main {...stylex.props(styles.main)}>{children}</main>
    </div>
  );
}
