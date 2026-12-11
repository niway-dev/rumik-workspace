import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { ComponentProps, ReactNode } from "react";

const styles = stylex.create({
  body: {
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "28px",
    maxWidth: "880px",
    paddingBlock: "20px",
    paddingInline: "24px",
    width: "100%",
  },
  section: { display: "flex", flexDirection: "column", gap: "8px" },
  sectionTitle: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    margin: 0,
    textTransform: "uppercase",
  },
  list: { display: "flex", flexDirection: "column" },
  row: {
    alignItems: "center",
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    color: v5.ink,
    display: "flex",
    fontSize: "13px",
    gap: "12px",
    minHeight: "40px",
    paddingBlock: "6px",
  },
  grow: { flex: "1 1 auto", minWidth: 0 },
  muted: { color: v5.ink2, fontSize: "12.5px", margin: 0 },
  mono: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: "11px" },
  center: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    justifyContent: "center",
    minHeight: "60vh",
    textAlign: "center",
  },
  form: { alignItems: "flex-end", display: "flex", flexWrap: "wrap", gap: "12px" },
  select: {
    backgroundColor: "var(--background)",
    borderColor: v5.line,
    borderRadius: "6px",
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    fontFamily: "inherit",
    fontSize: "13px",
    height: "32px",
    paddingInline: "8px",
  },
  actions: { alignItems: "center", display: "flex", flexShrink: 0, gap: "6px" },
});

export function PageBody({ children }: { children: ReactNode }) {
  return <div {...stylex.props(styles.body)}>{children}</div>;
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section {...stylex.props(styles.section)}>
      <h2 {...stylex.props(styles.sectionTitle)}>{title}</h2>
      {children}
    </section>
  );
}

export function List({ children }: { children: ReactNode }) {
  return <div {...stylex.props(styles.list)}>{children}</div>;
}

export function Row({ children }: { children: ReactNode }) {
  return <div {...stylex.props(styles.row)}>{children}</div>;
}

/** The flexible cell of a `Row`: it takes the free width and truncates. */
export function Grow({ children }: { children: ReactNode }) {
  return <div {...stylex.props(styles.grow)}>{children}</div>;
}

export function Muted({ children }: { children: ReactNode }) {
  return <p {...stylex.props(styles.muted)}>{children}</p>;
}

export function Mono({ children }: { children: ReactNode }) {
  return <span {...stylex.props(styles.mono)}>{children}</span>;
}

export function Actions({ children }: { children: ReactNode }) {
  return <div {...stylex.props(styles.actions)}>{children}</div>;
}

export function FormRow({ children, onSubmit }: { children: ReactNode; onSubmit: () => void }) {
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit();
      }}
      {...stylex.props(styles.form)}
    >
      {children}
    </form>
  );
}

/** A centered message for an empty or error state. */
export function Notice({ children }: { children: ReactNode }) {
  return <div {...stylex.props(styles.center)}>{children}</div>;
}

/** A native select: it keeps keyboard and screen-reader behavior without extra wiring. */
export function NativeSelect(props: Omit<ComponentProps<"select">, "className" | "style">) {
  return <select {...props} {...stylex.props(styles.select)} />;
}
