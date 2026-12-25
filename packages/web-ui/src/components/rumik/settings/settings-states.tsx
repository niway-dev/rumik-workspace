/** What a settings page says in place of its rows: no access, loading, nothing to list. */
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { ReactNode } from "react";

const styles = stylex.create({
  note: { color: v5.ink2, fontSize: typeScale.ui, margin: 0 },
  line: {
    color: v5.ink2,
    fontSize: typeScale.label,
    lineHeight: 1.45,
    margin: 0,
    paddingBlock: "14px",
    paddingInline: "16px",
  },
});

/** Outside any card: the reader has no access to the page's content. */
export function SettingsNote({ children }: { children: ReactNode }) {
  return <p {...stylex.props(styles.note)}>{children}</p>;
}

/** Inside a group's card, where its rows would be. */
export function SettingsLine({ loading, children }: { loading?: boolean; children: ReactNode }) {
  return (
    <p role={loading ? "status" : undefined} {...stylex.props(styles.line)}>
      {children}
    </p>
  );
}
