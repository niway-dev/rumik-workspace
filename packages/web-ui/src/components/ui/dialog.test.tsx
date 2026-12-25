import * as stylex from "@stylexjs/stylex";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "./dialog";

// Atomic classes: the same declaration gets the same class here as in the component.
const styles = stylex.create({
  auto: { overflow: "auto" },
  autoY: { overflowY: "auto" },
  hidden: { overflow: "hidden" },
});
const classOf = (style: stylex.StyleXStyles) => stylex.props(style).className!;

const frame = (style?: stylex.StyleXStyles) => {
  render(
    <Dialog open>
      <DialogContent style={style}>
        <DialogTitle>Title</DialogTitle>
      </DialogContent>
    </Dialog>,
  );
  return screen.getByRole("dialog");
};

describe("DialogContent scrolling", () => {
  it("scrolls inside the window by default", () => {
    expect(frame()).toHaveClass(classOf(styles.auto));
  });

  it("leaves the frame still for a caller that pins parts of it", () => {
    const dialog = frame(styles.hidden);
    expect(dialog).toHaveClass(classOf(styles.hidden));
    expect(dialog).not.toHaveClass(classOf(styles.auto));
    expect(dialog).not.toHaveClass(classOf(styles.autoY));
  });
});
