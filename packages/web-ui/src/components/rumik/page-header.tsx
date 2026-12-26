import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { ReactNode } from "react";

const styles = stylex.create({
  header: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    boxSizing: "border-box",
    display: "flex",
    gap: "12px",
    justifyContent: "space-between",
    minHeight: "48px",
    paddingInline: "16px",
  },
  title: { color: v5.ink, fontSize: typeScale.body, fontWeight: 500, margin: 0 },
  actions: { alignItems: "center", display: "flex", gap: "8px" },
});

export type PageHeaderProps = { title: string; actions?: ReactNode };

/** Header row of a page: title on the left, actions on the right. */
export function PageHeader({ title, actions }: PageHeaderProps) {
  return (
    <header {...stylex.props(styles.header)}>
      <h1 {...stylex.props(styles.title)}>{title}</h1>
      {actions ? <div {...stylex.props(styles.actions)}>{actions}</div> : null}
    </header>
  );
}
