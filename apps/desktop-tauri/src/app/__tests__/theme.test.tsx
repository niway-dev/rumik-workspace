import { render } from "@testing-library/react";
import * as stylex from "@stylexjs/stylex";
import { afterEach, describe, expect, it, vi } from "vitest";
import { paperTheme } from "@rumik/tokens/v5.stylex";
import { ThemeEffect } from "../theme";

/** A matchMedia whose `prefers-color-scheme: dark` answer the test can flip and announce. */
function mockColorScheme(initialDark: boolean) {
  let dark = initialDark;
  const listeners = new Set<() => void>();
  vi.stubGlobal("matchMedia", (query: string) => ({
    get matches() {
      return dark;
    },
    media: query,
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  return {
    set(next: boolean) {
      dark = next;
      listeners.forEach((listener) => listener());
    },
  };
}

const paperClasses = (stylex.props(paperTheme).className ?? "").split(" ").filter(Boolean);
const hasPaper = () => paperClasses.every((name) => document.body.classList.contains(name));

afterEach(() => {
  vi.unstubAllGlobals();
  document.documentElement.classList.remove("dark");
  document.body.className = "";
});

describe("ThemeEffect", () => {
  it("puts the paper theme classes on the body and no .dark on html while the system is light", () => {
    mockColorScheme(false);
    render(<ThemeEffect />);

    expect(paperClasses.length).toBeGreaterThan(0);
    expect(hasPaper()).toBe(true);
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("uses obsidian (no paper classes) with .dark while the system is dark", () => {
    mockColorScheme(true);
    render(<ThemeEffect />);

    expect(document.documentElement).toHaveClass("dark");
    expect(paperClasses.some((name) => document.body.classList.contains(name))).toBe(false);
  });

  it("follows a change of the color scheme in both directions", () => {
    const scheme = mockColorScheme(false);
    render(<ThemeEffect />);
    expect(hasPaper()).toBe(true);

    scheme.set(true);
    expect(document.documentElement).toHaveClass("dark");
    expect(paperClasses.some((name) => document.body.classList.contains(name))).toBe(false);

    scheme.set(false);
    expect(hasPaper()).toBe(true);
    expect(document.documentElement).not.toHaveClass("dark");
  });

  it("keeps the other classes of the body and removes only its own on unmount", () => {
    mockColorScheme(false);
    document.body.classList.add("keep-me");
    const { unmount } = render(<ThemeEffect />);

    unmount();

    expect(document.body).toHaveClass("keep-me");
    expect(paperClasses.some((name) => document.body.classList.contains(name))).toBe(false);
  });
});
