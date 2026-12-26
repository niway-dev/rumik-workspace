import * as stylex from "@stylexjs/stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusGlyph } from "./status-glyph";

// The same declaration compiles to the same atomic class as the glyph's.
const expected = stylex.create({ wedge: { fill: v5.spec } });

describe("StatusGlyph", () => {
  it("draws Spec Review as an unstarted ring with its own green wedge", () => {
    const { container } = render(
      <StatusGlyph category="unstarted" label="Spec Review" specReview />,
    );
    const wedge = container.querySelector("path");
    expect(wedge).not.toBeNull();
    expect(wedge).toHaveClass(stylex.props(expected.wedge).className!);
  });

  it("draws a plain unstarted status with no wedge", () => {
    const { container } = render(<StatusGlyph category="unstarted" label="Todo" />);
    expect(container.querySelector("path")).toBeNull();
  });
});
