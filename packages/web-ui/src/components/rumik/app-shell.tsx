import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { ReactNode } from "react";

const styles = stylex.create({
  shell: {
    backgroundColor: v5.bg,
    color: v5.ink,
    display: "flex",
    fontFamily: v5.fontUi,
    minHeight: "100vh",
  },
  fill: { height: "100%", minHeight: 0 },
  main: {
    backgroundColor: v5.bg,
    display: "flex",
    flex: "1 1 0",
    flexDirection: "column",
    minWidth: 0,
  },
});

export type AppShellProps = {
  sidebar: ReactNode;
  children: ReactNode;
  /** Fill the parent's height instead of the viewport's: for an app that has chrome above the shell. */
  fill?: boolean;
};

/** Two columns: the sidebar (240px, max 256px) and the main canvas. */
export function AppShell({ sidebar, children, fill = false }: AppShellProps) {
  return (
    <div {...stylex.props(styles.shell, fill && styles.fill)}>
      {sidebar}
      <main {...stylex.props(styles.main)}>{children}</main>
    </div>
  );
}
