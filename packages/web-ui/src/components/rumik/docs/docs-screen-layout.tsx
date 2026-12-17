import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";
import { DocsHeaderBar, type DocsHeaderBarProps } from "./docs-header-bar";

const styles = stylex.create({
  page: {
    display: "flex",
    flex: "1 1 0",
    height: "100%",
    minHeight: 0,
    minWidth: 0,
    position: "relative",
  },
  sidebar: { display: "flex", flex: "0 0 256px", minHeight: 0, width: "256px" },
  column: { display: "flex", flex: "1 1 0", flexDirection: "column", minHeight: 0, minWidth: 0 },
});

export type DocsScreenLayoutProps = {
  /**
   * The Docs Explorer, for a shell that does not already carry it. The web shell swaps the
   * explorer into its own sidebar slot and leaves this empty; the desktop tab passes it.
   */
  explorer?: ReactNode;
  header: DocsHeaderBarProps;
  /** Notices between the header and the body (orphaned drafts, a failed action). */
  banner?: ReactNode;
  /** Dialogs and other portals the screen owns. */
  overlays?: ReactNode;
  /** The body: the editor with its inspector, the Knowledge bank table or the conflict view. */
  children: ReactNode;
};

/**
 * The Docs screen both clients mount: the explorer (where the shell does not carry it), then the
 * two-row header and the body. Each app keeps only its data wiring and passes the pieces in.
 */
export function DocsScreenLayout({
  explorer,
  header,
  banner,
  overlays,
  children,
}: DocsScreenLayoutProps) {
  return (
    <div {...stylex.props(styles.page)}>
      {explorer === undefined ? null : <div {...stylex.props(styles.sidebar)}>{explorer}</div>}
      <div {...stylex.props(styles.column)}>
        <DocsHeaderBar {...header} />
        {banner}
        {children}
      </div>
      {overlays}
    </div>
  );
}
