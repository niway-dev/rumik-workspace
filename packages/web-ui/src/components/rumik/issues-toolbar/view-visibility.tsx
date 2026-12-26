import * as stylex from "@stylexjs/stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5, v5Accent } from "@rumik/tokens/v5.stylex";

const styles = stylex.create({
  group: {
    alignItems: "center",
    display: "inline-flex",
    gap: "4px",
    padding: "2px",
    borderColor: v5.line,
    borderRadius: radii.control,
    borderStyle: "solid",
    borderWidth: "1px",
  },
  option: {
    alignItems: "center",
    backgroundColor: { default: "transparent", ":hover": v5.hov },
    borderRadius: radii.chip,
    borderStyle: "none",
    color: v5.ink2,
    cursor: "pointer",
    display: "inline-flex",
    fontFamily: "inherit",
    fontSize: typeScale.small,
    gap: "5px",
    height: "24px",
    paddingInline: "8px",
  },
  on: { backgroundColor: v5Accent.accSoft, color: v5Accent.acc, fontWeight: 500 },
});
import { useUiCopy } from "../../../lib/copy/context";

export type ViewVisibility = "personal" | "team";

export type ViewVisibilityChoiceProps = {
  value: ViewVisibility;
  onChange(value: ViewVisibility): void;
};

/** Save-as-view visibility: Personal (`user:<me>`) or Shared with team (`team:<teamId>`). */
export function ViewVisibilityChoice({ value, onChange }: ViewVisibilityChoiceProps) {
  const copy = useUiCopy().issues.toolbar;
  return (
    <div role="radiogroup" aria-label={copy.visibility} {...stylex.props(styles.group)}>
      <button
        type="button"
        role="radio"
        aria-checked={value === "personal"}
        title={copy.onlyYou}
        onClick={() => onChange("personal")}
        {...stylex.props(styles.option, value === "personal" && styles.on)}
      >
        {copy.personal}
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={value === "team"}
        title={copy.everyoneInTeam}
        onClick={() => onChange("team")}
        {...stylex.props(styles.option, value === "team" && styles.on)}
      >
        {copy.sharedWithTeam}
      </button>
    </div>
  );
}
