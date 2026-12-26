import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useUiCopy } from "../../lib/copy/context";

const styles = stylex.create({
  avatar: {
    alignItems: "center",
    backgroundColor: v5.hov,
    borderColor: v5.line,
    borderRadius: "50%",
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "inline-flex",
    flexShrink: 0,
    fontFamily: v5.fontMono,
    fontSize: "9.5px",
    height: "20px",
    justifyContent: "center",
    width: "20px",
  },
  large: { fontSize: typeScale.caption, height: "24px", width: "24px" },
  unassigned: { borderStyle: "dashed", borderColor: v5.line2 },
  plus: { stroke: v5.ink3 },
});

/** The first letter of each of the first two words, uppercased; `?` for a blank name. */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean).slice(0, 2);
  if (words.length === 0) return "?";
  return words.map((word) => word.charAt(0).toUpperCase()).join("");
}

export type AvatarProps = {
  name: string | null;
  /** What a blank name shows. */
  blank?: string;
  /** `lg` is the 24px circle of a comment. */
  size?: "lg";
};

/** A 20px circle with initials; a dashed circle with a `+` when `name` is `null` (unassigned). */
export function Avatar({ name, blank, size }: AvatarProps) {
  const words = useUiCopy().feedback.common;
  if (name === null) {
    return (
      <span
        role="img"
        aria-label={words.unassigned}
        {...stylex.props(styles.avatar, styles.unassigned)}
      >
        <svg width={9} height={9} viewBox="0 0 16 16" aria-hidden fill="none">
          <path
            d="M8 3.5v9 M3.5 8h9"
            strokeWidth="1.6"
            strokeLinecap="round"
            {...stylex.props(styles.plus)}
          />
        </svg>
      </span>
    );
  }
  return (
    <span
      title={name.trim() === "" ? undefined : name}
      {...stylex.props(styles.avatar, size === "lg" && styles.large)}
    >
      {name.trim() === "" && blank !== undefined ? blank : initialsOf(name)}
    </span>
  );
}
