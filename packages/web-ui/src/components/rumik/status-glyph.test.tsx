import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusGlyph } from "./status-glyph";

describe("StatusGlyph", () => {
  it("draws Spec Review as an unstarted ring with its own green wedge", () => {
    const { container } = render(
      <StatusGlyph category="unstarted" label="Spec Review" specReview />,
    );
    const wedge = container.querySelector("path");
    expect(wedge).not.toBeNull();
    expect(wedge).toHaveAttribute("fill", "#4CC38A");
  });

  it("draws a plain unstarted status with no wedge", () => {
    const { container } = render(<StatusGlyph category="unstarted" label="Todo" />);
    expect(container.querySelector("path")).toBeNull();
  });
});
