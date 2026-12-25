import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  root: {
    backgroundColor: v5.chip,
    borderColor: v5.line,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    display: "flex",
    flexDirection: "column",
    fontFamily: v5.fontMono,
    fontSize: typeScale.small,
    lineHeight: "18px",
    margin: 0,
    maxHeight: "40vh",
    overflow: "auto",
    padding: 0,
  },
  line: {
    color: v5.ink,
    display: "grid",
    gridTemplateColumns: "20px minmax(0, 1fr)",
    listStyle: "none",
    minHeight: "18px",
    paddingInline: "6px",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
  mark: { color: v5.ink3, userSelect: "none" },
  // Visually hidden but still read by a screen reader (the `hidden` attribute removes it from both).
  srOnly: {
    borderWidth: 0,
    clip: "rect(0 0 0 0)",
    height: "1px",
    margin: "-1px",
    overflow: "hidden",
    padding: 0,
    position: "absolute",
    whiteSpace: "nowrap",
    width: "1px",
  },
  same: { color: v5.ink2 },
  add: { backgroundColor: `color-mix(in srgb, ${v5.live} 18%, transparent)` },
  remove: {
    backgroundColor: `color-mix(in srgb, ${v5.danger} 18%, transparent)`,
    textDecoration: "line-through",
  },
});

export type NoteDiffLine = { kind: "same" | "add" | "remove"; text: string };

export type NoteDiffProps = {
  lines: readonly NoteDiffLine[];
  /** The accessible name of the list, for example `Changes to your note`. */
  label: string;
  /** What a screen reader hears for the three kinds of line. */
  kindLabels: { add: string; remove: string; same: string };
};

const MARKS = { same: " ", add: "+", remove: "−" } as const;

/**
 * The inline compare of a proposal: kept lines, removed lines (struck through) and added lines,
 * one list, nothing applied. Presentational: no app imports, the caller supplies the words.
 */
export function NoteDiff({ lines, label, kindLabels }: NoteDiffProps) {
  return (
    <ul aria-label={label} data-slot="note-diff" {...stylex.props(styles.root)}>
      {lines.map((line, index) => (
        <li
          key={index}
          data-kind={line.kind}
          {...stylex.props(
            styles.line,
            line.kind === "same" && styles.same,
            line.kind === "add" && styles.add,
            line.kind === "remove" && styles.remove,
          )}
        >
          <span aria-hidden="true" {...stylex.props(styles.mark)}>
            {MARKS[line.kind]}
          </span>
          <span>
            <span {...stylex.props(styles.srOnly)}>{kindLabels[line.kind]}: </span>
            {line.text === "" ? " " : line.text}
          </span>
        </li>
      ))}
    </ul>
  );
}
