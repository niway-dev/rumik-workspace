import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useUiCopy } from "../../lib/copy/context";
import { ISSUES_COPY } from "../../lib/copy/issues";

const styles = stylex.create({
  lit: { fill: v5.ink2 },
  unlit: { fill: v5.line2 },
  dash: { fill: v5.ink3 },
  urgent: { fill: v5.urgent },
  urgentInk: { fill: v5.urgentInk },
  svg: { display: "block" },
});

export type Priority = 0 | 1 | 2 | 3 | 4;

const NAMES = ISSUES_COPY.priorities;

const BARS = ["M2 10h3v4H2z", "M6.5 6h3v8h-3z", "M11 2h3v12h-3z"];
const DASHES = ["M2 7.2h3v1.6H2z", "M6.5 7.2h3v1.6h-3z", "M11 7.2h3v1.6h-3z"];
const URGENT_SQUARE = "M3.5 1.5h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z";
const URGENT_MARK = ["M7.1 4h1.8l-.35 5h-1.1z", "M7.1 10.4h1.8v1.8H7.1z"];

export function priorityName(priority: Priority, names: typeof NAMES = NAMES): string {
  return names[priority];
}

/** The priority glyph alone, with no frame (see "Icons draw no frame" in docs/features/web-ui-and-tokens.md). */
export function PriorityIcon({ priority }: { priority: Priority }) {
  const litBars = priority === 2 ? 3 : priority === 3 ? 2 : priority === 4 ? 1 : 0;
  const copy = useUiCopy().issues;
  return (
    <svg
      role="img"
      aria-label={copy.priorityAria({ name: copy.priorities[priority] })}
      width={13}
      height={13}
      viewBox="0 0 16 16"
      {...stylex.props(styles.svg)}
    >
      {priority === 0
        ? DASHES.map((d) => <path key={d} d={d} {...stylex.props(styles.dash)} />)
        : null}
      {priority === 1 ? (
        <>
          <path d={URGENT_SQUARE} {...stylex.props(styles.urgent)} />
          {URGENT_MARK.map((d) => (
            <path key={d} d={d} {...stylex.props(styles.urgentInk)} />
          ))}
        </>
      ) : null}
      {priority >= 2
        ? BARS.map((d, index) => (
            <path
              key={d}
              d={d}
              data-lit={index < litBars}
              {...stylex.props(index < litBars ? styles.lit : styles.unlit)}
            />
          ))
        : null}
    </svg>
  );
}
