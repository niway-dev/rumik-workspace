import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { StoneProgress, type StoneState } from "../rumik/stone-progress";

const STATES: StoneState[] = [
  "done",
  "done",
  "skipped",
  "current",
  "todo",
  "todo",
  "todo",
  "todo",
  "todo",
];

describe("StoneProgress", () => {
  it("draws one stone per state, in order, and names the image", () => {
    render(<StoneProgress states={STATES} label="2 of 9 stone pieces placed" />);

    const image = screen.getByRole("img", { name: "2 of 9 stone pieces placed" });
    const stones = image.querySelectorAll("path[data-state]");
    expect(Array.from(stones, (stone) => stone.getAttribute("data-state"))).toEqual(STATES);
  });

  it("is decorative without a label", () => {
    const { container } = render(<StoneProgress states={STATES} />);

    expect(screen.queryByRole("img")).toBeNull();
    expect(container.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });
});
