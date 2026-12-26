import * as stylex from "@stylexjs/stylex";
import { motion } from "@rumik/tokens/motion.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { useUiCopy } from "../../../lib/copy/context";

const styles = stylex.create({
  label: {
    alignItems: "center",
    color: v5.dink,
    cursor: "pointer",
    display: "inline-flex",
    flexShrink: 0,
    fontSize: typeScale.small,
    gap: "7px",
    whiteSpace: "nowrap",
  },
  track: {
    backgroundColor: "transparent",
    borderColor: v5.dline,
    borderRadius: radii.pill,
    borderStyle: "dashed",
    borderWidth: "1px",
    boxSizing: "border-box",
    display: "inline-flex",
    height: "14px",
    padding: 0,
    position: "relative",
    width: "26px",
  },
  trackOn: { backgroundColor: v5.dbadge },
  knob: {
    backgroundColor: v5.dink,
    borderRadius: "50%",
    height: "8px",
    insetBlockStart: "2px",
    insetInlineStart: "2px",
    position: "absolute",
    transitionDuration: { default: "120ms", [motion.reducedMotion]: "0s" },
    transitionProperty: "inset-inline-start",
    width: "8px",
  },
  knobOn: { insetInlineStart: "14px" },
});

export type DraftsToggleProps = {
  checked: boolean;
  onChange(checked: boolean): void;
  /** Demo previews pass `-1` so the switch never joins the tab order inside `aria-hidden`. */
  tabIndex?: number;
};

/** The amber `My drafts` switch: role switch, drafts are dashed amber like the draft cards. */
export function DraftsToggle({ checked, onChange, tabIndex }: DraftsToggleProps) {
  const copy = useUiCopy().issues.toolbar;
  return (
    <label {...stylex.props(styles.label)}>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={copy.myDrafts}
        tabIndex={tabIndex}
        onClick={() => onChange(!checked)}
        {...stylex.props(styles.track, checked && styles.trackOn)}
      >
        <span {...stylex.props(styles.knob, checked && styles.knobOn)} />
      </button>
      {copy.myDrafts}
    </label>
  );
}
