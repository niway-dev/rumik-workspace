import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import type { ReactNode } from "react";

const styles = stylex.create({
  keycap: {
    alignItems: "center",
    backgroundColor: v5.chip,
    borderColor: v5.line2,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    boxSizing: "border-box",
    color: v5.ink2,
    display: "inline-flex",
    fontFamily: v5.fontMono,
    fontSize: typeScale.caption,
    height: "20px",
    justifyContent: "center",
    minWidth: "20px",
    paddingInline: "5px",
  },
});

/** One key of a shortcut, drawn as a key. */
export function Keycap({ children }: { children: ReactNode }) {
  return <kbd {...stylex.props(styles.keycap)}>{children}</kbd>;
}
