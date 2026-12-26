import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BootSplash } from "../boot-splash";

afterEach(() => {
  Reflect.deleteProperty(HTMLElement.prototype, "getAnimations");
});

describe("BootSplash", () => {
  it("announces the wait and shows the mark with its nine stones staggered", () => {
    render(<BootSplash />);
    const splash = screen.getByRole("status", { name: "Opening Rumik" });
    expect(splash).toHaveAttribute("aria-busy", "true");
    expect(splash).toHaveTextContent("Rumik");
    const delays = [...splash.querySelectorAll("path")].map((stone) => stone.style.animationDelay);
    expect(delays).toHaveLength(9);
    expect(new Set(delays).size).toBe(9);
  });

  it("keeps the first start time when the next wait mounts its own splash", () => {
    const first = { startTime: 100 };
    const second = { startTime: 900 };
    const getAnimations = vi.fn().mockReturnValueOnce([first]).mockReturnValueOnce([second]);
    Object.defineProperty(HTMLElement.prototype, "getAnimations", {
      configurable: true,
      value: getAnimations,
    });
    render(<BootSplash />).unmount();
    render(<BootSplash />);
    expect(second.startTime).toBe(100);
  });
});
