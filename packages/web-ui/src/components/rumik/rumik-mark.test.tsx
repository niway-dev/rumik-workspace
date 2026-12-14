import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { RumikMark } from "./rumik-mark";

describe("RumikMark", () => {
  it("is decorative by default", () => {
    const { container } = render(<RumikMark />);
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).not.toHaveAttribute("role");
  });

  it("is an image with a name when labelled, at the requested size", () => {
    render(<RumikMark size={32} aria-label="Rumik" />);
    const mark = screen.getByRole("img", { name: "Rumik" });
    expect(mark).toHaveAttribute("width", "32");
    expect(mark).toHaveAttribute("height", "32");
  });
});
