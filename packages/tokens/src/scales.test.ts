import { describe, expect, it } from "vitest";
import { layers } from "../stylex/layers.stylex";
import { typeScale } from "../stylex/type.stylex";

// The design system's numbers (sections 04 and 05): change them there and here together.
describe("interface type scale", () => {
  it("pairs every size with a line height", () => {
    const sizes = Object.fromEntries(
      Object.entries(typeScale).filter(([key]) => !key.endsWith("Line")),
    );
    expect(sizes).toEqual({
      caption: "10.5px",
      mono: "11.5px",
      small: "12px",
      label: "12.5px",
      ui: "13px",
      body: "14px",
      h3: "15px",
      h2: "21px",
      h1: "26px",
      display: "34px",
    });
    for (const key of Object.keys(sizes)) expect(typeScale).toHaveProperty(`${key}Line`);
  });
});

describe("z-layers", () => {
  it("orders the roles from the canvas up", () => {
    expect(layers).toEqual({
      raised: 2,
      sticky: 10,
      chrome: 20,
      tabBar: 30,
      popover: 50,
      dialog: 60,
      toast: 70,
      tooltip: 80,
    });
  });
});
