import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  mark: {
    alignItems: "center",
    borderRadius: radii.chip,
    boxSizing: "border-box",
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "8.5px",
    fontWeight: 500,
    height: "18px",
    justifyContent: "center",
    textTransform: "uppercase",
    width: "18px",
  },
  open: { backgroundColor: v5Accent.accSoft, color: v5Accent.acc },
  closed: { backgroundColor: v5.hov, color: v5.ink2 },
});

export type TeamMarkProps = { teamKey: string; open: boolean };

/** 18x18 team mark showing the first two letters of the key. */
export function TeamMark({ teamKey, open }: TeamMarkProps) {
  return (
    <span aria-hidden {...stylex.props(styles.mark, open ? styles.open : styles.closed)}>
      {teamKey.slice(0, 2)}
    </span>
  );
}
