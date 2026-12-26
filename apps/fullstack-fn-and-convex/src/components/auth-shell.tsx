import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import { RumikMark } from "@rumik/web-ui";
import { v5 } from "@rumik/tokens/v5.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";

const styles = stylex.create({
  page: {
    alignItems: "center",
    backgroundColor: "var(--background)",
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    minHeight: "100svh",
    paddingBlock: "40px",
    paddingInline: "16px",
  },
  column: {
    alignItems: "stretch",
    display: "flex",
    flexDirection: "column",
    gap: "20px",
    maxWidth: "400px",
    width: "100%",
  },
  wide: { maxWidth: "520px" },
  brand: {
    alignItems: "center",
    display: "flex",
    flexDirection: "column",
    gap: "14px",
    textAlign: "center",
  },
  tile: {
    alignItems: "center",
    backgroundColor: "var(--card)",
    borderColor: "var(--border)",
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: v5.sheen,
    color: "var(--foreground)",
    display: "inline-flex",
    height: "40px",
    justifyContent: "center",
    width: "40px",
  },
  title: {
    color: "var(--foreground)",
    fontSize: typeScale.h2,
    fontWeight: 600,
    letterSpacing: "-0.015em",
    lineHeight: 1.3,
    margin: 0,
  },
  subtitle: {
    color: "var(--muted-foreground)",
    fontSize: typeScale.ui,
    lineHeight: 1.4,
    margin: "4px 0 0",
  },
  surface: {
    backgroundColor: "var(--card)",
    borderColor: "var(--border)",
    borderRadius: radii.card,
    borderStyle: "solid",
    borderWidth: "1px",
    boxShadow: `${v5.sheen}, ${v5.shadow}`,
    boxSizing: "border-box",
    color: "var(--card-foreground)",
    padding: "24px",
  },
  footer: {
    color: "var(--muted-foreground)",
    fontSize: typeScale.ui,
    margin: 0,
    textAlign: "center",
  },
});

export const authLinkStyles = stylex.create({
  link: {
    color: "var(--foreground)",
    fontWeight: 500,
    textDecorationColor: "var(--border)",
    textDecorationLine: {
      ":hover": "none",
      default: "underline",
    },
    textUnderlineOffset: "3px",
  },
});

/**
 * The shared frame of the entry screens: a full-height canvas, the Rumik mark with a compact
 * heading, one obsidian surface for the form, and an optional line under it.
 */
export function AuthShell({
  title,
  description,
  footer,
  wide = false,
  children,
}: {
  title: string;
  description: string;
  footer?: ReactNode;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <main {...stylex.props(styles.page)}>
      <div {...stylex.props(styles.column, wide && styles.wide)}>
        <header {...stylex.props(styles.brand)}>
          <span {...stylex.props(styles.tile)}>
            <RumikMark size={22} />
          </span>
          <div>
            <h1 {...stylex.props(styles.title)}>{title}</h1>
            <p {...stylex.props(styles.subtitle)}>{description}</p>
          </div>
        </header>
        <section {...stylex.props(styles.surface)}>{children}</section>
        {footer !== undefined && <p {...stylex.props(styles.footer)}>{footer}</p>}
      </div>
    </main>
  );
}

/** Control sizing shared by the entry forms: 36px, 8px radius, hairline `--input` border. */
export const controlStyles = stylex.create({
  input: {
    borderRadius: radii.control,
    fontSize: typeScale.ui,
    height: "36px",
  },
  mono: {
    fontFamily: v5.fontMono,
    fontSize: typeScale.label,
  },
  monoUpper: {
    fontFamily: v5.fontMono,
    fontSize: typeScale.label,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
  },
  submit: {
    borderRadius: radii.control,
    fontWeight: 600,
    height: "36px",
    width: "100%",
  },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: "16px",
  },
  hint: {
    color: "var(--muted-foreground)",
    fontSize: typeScale.small,
    lineHeight: 1.4,
    margin: 0,
  },
  notice: {
    backgroundColor: "var(--secondary)",
    borderColor: "var(--border)",
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
    color: "var(--foreground)",
    fontSize: typeScale.ui,
    lineHeight: 1.5,
    margin: 0,
    padding: "12px 14px",
  },
  noticeTitle: {
    display: "block",
    fontWeight: 600,
    marginBottom: "2px",
  },
  noticeMuted: {
    color: "var(--muted-foreground)",
  },
});
