// The marks every recording surface shares (the card of a note, the title bar, the menu bar
// panel), so a state looks the same wherever it is read.
import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useCallback, useSyncExternalStore } from "react";
import type { RecordingLevelStore } from "./recording-block-context";

const REDUCED = "@media (prefers-reduced-motion: reduce)";

const LINE_ICONS = {
  mic: "M8 2a2 2 0 0 0-2 2v4a2 2 0 0 0 4 0V4a2 2 0 0 0-2-2z M4 8a4 4 0 0 0 8 0 M8 12v2",
  micOff:
    "M8 2a2 2 0 0 0-2 2v4a2 2 0 0 0 4 0V4a2 2 0 0 0-2-2z M4 8a4 4 0 0 0 8 0 M8 12v2 M2.5 2.5l11 11",
  call: "M2.5 6.2h2.3L8 3.6v8.8L4.8 9.8H2.5z M10.4 6.2a2.8 2.8 0 0 1 0 3.6 M12.2 4.4a5.4 5.4 0 0 1 0 7.2",
  callOff: "M2.5 6.2h2.3L8 3.6v8.8L4.8 9.8H2.5z M10.8 6.3l3.4 3.4 M14.2 6.3l-3.4 3.4",
  check: "m3.5 8.5 3 3 6-7",
  copy: "M6 5.5h7v8H6z M10 5.5v-3H3v8h3",
  more: "M3.5 8h.01 M8 8h.01 M12.5 8h.01",
  busy: "M8 2.5a5.5 5.5 0 1 1-5.5 5.5",
} as const;

const SOLID_ICONS = {
  pause: "M4 3h2.8v10H4z M9.2 3H12v10H9.2z",
  play: "M4.5 2.8 13 8l-8.5 5.2z",
  stop: "M3.5 3.5h9v9h-9z",
  warn: "M8 1.8 15 14H1z M7.3 6v4h1.4V6z M7.3 11.2v1.4h1.4v-1.4z",
} as const;

export type RecordingIconName = keyof typeof LINE_ICONS | keyof typeof SOLID_ICONS;

const pulse = stylex.keyframes({ "0%, 100%": { opacity: 1 }, "50%": { opacity: 0.5 } });
const level = stylex.keyframes({
  "0%, 100%": { transform: "scaleY(.25)" },
  "50%": { transform: "scaleY(1)" },
});

const styles = stylex.create({
  icon: { display: "block", flex: "none" },
  dot: {
    backgroundColor: v5.danger,
    borderRadius: "50%",
    display: "block",
    flex: "none",
    height: "8px",
    width: "8px",
  },
  dotPulse: {
    animationDuration: "1.4s",
    animationIterationCount: "infinite",
    animationName: { default: pulse, [REDUCED]: "none" },
    animationTimingFunction: "ease-in-out",
  },
  levels: { alignItems: "center", display: "inline-flex", gap: "2px", height: "12px" },
  bar: {
    backgroundColor: v5.ink2,
    borderRadius: "1px",
    display: "block",
    height: "12px",
    width: "2px",
  },
  barRun: {
    animationDuration: "0.9s",
    animationIterationCount: "infinite",
    animationName: { default: level, [REDUCED]: "none" },
    animationTimingFunction: "ease-in-out",
  },
  barFlat: { transform: "scaleY(.15)" },
  rest: (scale: string) => ({ transform: scale }),
  delay: (animationDelay: string) => ({ animationDelay }),
});

export function RecordingIcon({
  name,
  size = 12,
  weight = 1.5,
}: {
  name: RecordingIconName;
  size?: number;
  /** Stroke width of a line icon. */
  weight?: number;
}) {
  const box = { "aria-hidden": true, height: size, viewBox: "0 0 16 16", width: size } as const;
  if (name in SOLID_ICONS) {
    return (
      <svg {...box} fill="currentColor" fillRule="evenodd" {...stylex.props(styles.icon)}>
        <path d={SOLID_ICONS[name as keyof typeof SOLID_ICONS]} />
      </svg>
    );
  }
  return (
    <svg
      {...box}
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth={weight}
      {...stylex.props(styles.icon)}
    >
      <path d={LINE_ICONS[name as keyof typeof LINE_ICONS]} />
    </svg>
  );
}

/** The recording dot; it holds still while nobody is heard. */
export function RecordingDot({ still = false }: { still?: boolean }) {
  return <span aria-hidden="true" {...stylex.props(styles.dot, !still && styles.dotPulse)} />;
}

/** Below this a source counts as quiet and its bars lie flat. */
const QUIET = 0.02;
const REST = [0.45, 0.95, 0.6, 0.3] as const;
const DELAYS = ["0s", "0.2s", "0.38s", "0.1s"] as const;
const noSubscription = () => () => {};

/** Four bars that move while `source` is heard. Without a store they move while it is open. */
export function RecordingLevelBars({
  levels,
  source,
  silent = false,
}: {
  levels?: RecordingLevelStore;
  source: "me" | "them";
  silent?: boolean;
}) {
  // A boolean, so the bars render again when a source falls quiet and not on every reading.
  const heard = useSyncExternalStore(
    levels?.subscribe ?? noSubscription,
    useCallback(
      () => levels === undefined || (levels.getSnapshot()[source] ?? 0) >= QUIET,
      [levels, source],
    ),
    () => true,
  );
  const flat = silent || !heard;
  return (
    <span aria-hidden="true" data-level={flat ? "flat" : "run"} {...stylex.props(styles.levels)}>
      {REST.map((scale, index) => (
        <span
          key={scale}
          {...stylex.props(
            styles.bar,
            styles.rest(`scaleY(${scale})`),
            flat ? styles.barFlat : styles.barRun,
            !flat && styles.delay(DELAYS[index]!),
          )}
        />
      ))}
    </span>
  );
}
