import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { ReactNode } from "react";
import { SidebarItem, type SidebarItemProps } from "./sidebar-item";

const styles = stylex.create({
  nav: {
    backgroundColor: v5.side,
    boxSizing: "border-box",
    display: "flex",
    flex: "1 1 240px",
    flexDirection: "column",
    gap: "4px",
    maxWidth: "256px",
    minWidth: 0,
    paddingBlock: "10px",
    paddingInline: "8px",
  },
  header: {
    alignItems: "center",
    color: v5.ink,
    display: "flex",
    fontSize: "13px",
    fontWeight: 600,
    minHeight: "32px",
    paddingInline: "8px",
  },
  body: {
    display: "flex",
    flex: "1 1 auto",
    flexDirection: "column",
    gap: "12px",
    overflowY: "auto",
  },
  section: { display: "flex", flexDirection: "column", gap: "1px" },
  label: {
    color: v5.ink3,
    fontFamily: v5.fontMono,
    fontSize: "10.5px",
    letterSpacing: "0.08em",
    paddingBlock: "4px",
    paddingInline: "8px",
    textTransform: "uppercase",
  },
  footer: {
    alignItems: "center",
    borderTopColor: v5.line,
    borderTopStyle: "solid",
    borderTopWidth: "1px",
    color: v5.ink2,
    display: "flex",
    fontSize: "12px",
    gap: "8px",
    justifyContent: "space-between",
    paddingBlock: "8px",
    paddingInline: "8px",
  },
});

export type SidebarSection = { label?: string; items: SidebarItemProps[] };

export type SidebarProps = {
  workspaceName: string;
  header?: ReactNode;
  sections: SidebarSection[];
  footer: ReactNode;
};

/** The v5 navigation sidebar. `header` replaces the workspace name when given. */
export function Sidebar({ workspaceName, header, sections, footer }: SidebarProps) {
  return (
    <nav aria-label="Workspace" {...stylex.props(styles.nav)}>
      <div {...stylex.props(styles.header)}>{header ?? workspaceName}</div>
      <div {...stylex.props(styles.body)}>
        {sections.map((section, index) => (
          <div key={`${section.label ?? "section"}:${index}`} {...stylex.props(styles.section)}>
            {section.label ? <div {...stylex.props(styles.label)}>{section.label}</div> : null}
            {section.items.map((item, itemIndex) => (
              <SidebarItem key={`${item.href ?? item.label}:${itemIndex}`} {...item} />
            ))}
          </div>
        ))}
      </div>
      <div {...stylex.props(styles.footer)}>{footer}</div>
    </nav>
  );
}
