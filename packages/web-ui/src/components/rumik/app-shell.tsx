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
  main: {
    backgroundColor: v5.bg,
    display: "flex",
    flex: "1 1 0",
    flexDirection: "column",
    minWidth: 0,
  },
});

export type AppShellProps = { sidebar: ReactNode; children: ReactNode };

/** Two columns: the sidebar (240px, max 256px) and the main canvas. */
export function AppShell({ sidebar, children }: AppShellProps) {
  return (
    <div {...stylex.props(styles.shell)}>
      {sidebar}
      <main {...stylex.props(styles.main)}>{children}</main>
    </div>
  );
}
