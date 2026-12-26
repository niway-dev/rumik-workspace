import type { ProjectAppearance } from "@rumik/domain/constants";
import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Chip } from "./chip";
import { ProjectGlyph } from "./project-glyph";

const styles = stylex.create({
  mono: { fontFamily: v5.fontMono, fontSize: typeScale.caption },
  icon: { display: "block", flexShrink: 0 },
  projectName: {
    display: "block",
    maxWidth: "128px",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

/** The project chip: its icon in its color, then its name. */
export function ProjectChip({
  name,
  icon,
  color,
  truncate = false,
}: {
  name: string;
  /** Caps the name in tight single-line rows so a long project never starves the title or assignee. */
  truncate?: boolean;
} & ProjectAppearance) {
  return (
    <Chip icon={<ProjectGlyph icon={icon} color={color} />}>
      {truncate ? (
        <span title={name} {...stylex.props(styles.projectName)}>
          {name}
        </span>
      ) : (
        name
      )}
    </Chip>
  );
}

/** The sub-issue chip: a ring filled clockwise by `done / total`, then the count in mono. */
export function SubIssuesChip({ done, total }: { done: number; total: number }) {
  const fraction = total > 0 ? Math.min(1, done / total) : 0;
  const angle = fraction * 2 * Math.PI;
  const x = 8 + 5.5 * Math.sin(angle);
  const y = 8 - 5.5 * Math.cos(angle);
  const wedge =
    fraction >= 1
      ? "M8 2.5a5.5 5.5 0 1 1 0 11 5.5 5.5 0 1 1 0-11z"
      : `M8 8V2.5A5.5 5.5 0 ${fraction > 0.5 ? 1 : 0} 1 ${x.toFixed(2)} ${y.toFixed(2)}Z`;
  return (
    <Chip
      icon={
        <svg width={11} height={11} viewBox="0 0 16 16" aria-hidden {...stylex.props(styles.icon)}>
          <circle cx="8" cy="8" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.5" />
          {fraction > 0 ? <path d={wedge} fill="currentColor" /> : null}
        </svg>
      }
    >
      <span {...stylex.props(styles.mono)}>
        {done}/{total}
      </span>
    </Chip>
  );
}
