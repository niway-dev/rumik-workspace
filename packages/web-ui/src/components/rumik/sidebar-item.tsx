import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";
import type { MouseEvent, ReactNode } from "react";

const styles = stylex.create({
  item: {
    alignItems: "center",
    backgroundColor: { ":hover": v5.hov, default: "transparent" },
    borderRadius: radii.chip,
    borderStyle: "none",
    boxSizing: "border-box",
    color: v5.ink2,
    cursor: "pointer",
    display: "flex",
    fontFamily: "inherit",
    fontSize: typeScale.ui,
    fontWeight: 400,
    gap: "8px",
    minHeight: "28px",
    paddingBlock: 0,
    paddingRight: "8px",
    position: "relative",
    textAlign: "left",
    textDecoration: "none",
    width: "100%",
  },
  selected: { backgroundColor: v5Accent.accSoft, color: v5.ink },
  selectedQuiet: { backgroundColor: v5.hov, color: v5.ink, fontWeight: 500 },
  // A quiet row one level in lines up under its group's name, with no guide line.
  quietLevel1: { paddingLeft: "31px" },
  level0: { paddingLeft: "8px" },
  level1: { paddingLeft: "26px" },
  level2: { paddingLeft: "42px" },
  icon: { alignItems: "center", display: "inline-flex", flexShrink: 0 },
  iconSelected: { color: v5Accent.acc },
  label: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  count: { color: v5.ink3, fontFamily: v5.fontMono, fontSize: typeScale.caption },
  // `ink3` on the selected tint is under 4.5:1 on Paper.
  countSelected: { color: v5.ink2 },
  guide: {
    backgroundColor: v5.line,
    bottom: 0,
    position: "absolute",
    top: 0,
    width: "1px",
  },
  guide1: { left: "16px" },
  guide2: { left: "32px" },
});

const levelStyles = [styles.level0, styles.level1, styles.level2] as const;

export type SidebarItemProps = {
  label: string;
  href?: string;
  /** Gets the click, so a caller can tell a plain click from a mod-click. */
  onClick?: (event?: MouseEvent<HTMLElement>) => void;
  /** Middle-click and other non-primary buttons; absent on the web. */
  onAuxClick?: (event: MouseEvent<HTMLElement>) => void;
  icon?: ReactNode;
  count?: number;
  level?: 0 | 1 | 2;
  selected?: boolean;
  /** A settings list: the selected row is neutral (the icon keeps the accent) and has no guides. */
  quiet?: boolean;
  trailing?: ReactNode;
  render?: useRender.RenderProp;
};

/**
 * One sidebar row. `render` wins; else `href` renders an anchor; else a button.
 * The selected row carries `aria-current="page"`.
 */
export function SidebarItem({
  label,
  href,
  onClick,
  onAuxClick,
  icon,
  count,
  level = 0,
  selected = false,
  quiet = false,
  trailing,
  render,
}: SidebarItemProps) {
  const styleProps = stylex.props(
    styles.item,
    levelStyles[level],
    quiet && level === 1 && styles.quietLevel1,
    selected && (quiet ? styles.selectedQuiet : styles.selected),
  );
  const guides = quiet
    ? []
    : [level >= 1 ? styles.guide1 : null, level >= 2 ? styles.guide2 : null];

  const children = (
    <>
      {guides.map((guide, index) =>
        guide ? <span key={index} aria-hidden {...stylex.props(styles.guide, guide)} /> : null,
      )}
      {icon ? (
        <span aria-hidden {...stylex.props(styles.icon, selected && styles.iconSelected)}>
          {icon}
        </span>
      ) : null}
      <span {...stylex.props(styles.label)}>{label}</span>
      {count ? (
        <span {...stylex.props(styles.count, selected && styles.countSelected)}>{count}</span>
      ) : null}
      {trailing}
    </>
  );

  const base = {
    "aria-current": selected ? ("page" as const) : undefined,
    children,
    className: styleProps.className,
    style: styleProps.style,
  };

  const isButton = !href && !render;
  const defaultProps = {
    ...base,
    ...(href ? { href } : {}),
    ...(isButton ? { type: "button" as const } : {}),
    onClick,
    onAuxClick,
  };

  return useRender({
    defaultTagName: href ? "a" : "button",
    props: mergeProps(defaultProps, {}),
    render,
  });
}
