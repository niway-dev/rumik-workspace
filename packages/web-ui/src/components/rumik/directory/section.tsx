import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { ReactNode } from "react";

const styles = stylex.create({
  section: { display: "flex", flexDirection: "column", gap: "8px", marginBottom: "24px" },
  head: { alignItems: "baseline", display: "flex", gap: "8px", justifyContent: "space-between" },
  title: { color: v5.ink, fontSize: typeScale.ui, fontWeight: 500, margin: 0 },
  hint: { color: v5.ink3, fontSize: typeScale.small },
});

export type SectionProps = {
  title: string;
  /** The anchor a link (`#where-things-live`) scrolls to. */
  id?: string;
  /** A short note beside the title, such as a count. */
  hint?: string;
  actions?: ReactNode;
  children: ReactNode;
};

/** A titled block of a directory page. */
export function Section({ title, id, hint, actions, children }: SectionProps) {
  return (
    <section id={id} aria-label={title} {...stylex.props(styles.section)}>
      <div {...stylex.props(styles.head)}>
        <h2 {...stylex.props(styles.title)}>
          {title}
          {hint === undefined ? null : <span {...stylex.props(styles.hint)}> · {hint}</span>}
        </h2>
        {actions}
      </div>
      {children}
    </section>
  );
}
