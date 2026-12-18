import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * `css/theme.css` maps the Rumik StyleX tokens onto the shadcn CSS variables
 * that the shadcn-cssinjs components read. Every variable the registry
 * components reference must be defined for both `:root` (light) and `.dark`.
 */
const css = readFileSync(new URL("../css/theme.css", import.meta.url), "utf8");

const REQUIRED = [
  "--background",
  "--foreground",
  "--card",
  "--card-foreground",
  "--popover",
  "--popover-foreground",
  "--primary",
  "--primary-foreground",
  "--secondary",
  "--secondary-foreground",
  "--muted",
  "--muted-foreground",
  "--accent",
  "--accent-foreground",
  "--destructive",
  "--border",
  "--input",
  "--ring",
  "--radius",
  "--sidebar",
  "--sidebar-foreground",
  "--sidebar-primary",
  "--sidebar-primary-foreground",
  "--sidebar-accent",
  "--sidebar-accent-foreground",
  "--sidebar-border",
  "--sidebar-ring",
];

function block(selector: string): string {
  const start = css.indexOf(`${selector} {`);
  if (start === -1) return "";
  return css.slice(start, css.indexOf("}", start));
}

function valueOf(scope: string, name: string): string | undefined {
  const match = new RegExp(`${name}:\\s*([^;]+);`).exec(scope);
  return match?.[1]?.trim().toLowerCase();
}

describe("theme.css", () => {
  const light = block(":root");
  const dark = block(".dark");

  it.each(REQUIRED)("defines %s in :root and .dark", (name) => {
    expect(valueOf(light, name), `${name} in :root`).toBeDefined();
    expect(valueOf(dark, name), `${name} in .dark`).toBeDefined();
  });

  it("takes light and dark values from v5 paper and obsidian", () => {
    expect(valueOf(light, "--background")).toBe("#f7f6f3");
    expect(valueOf(light, "--foreground")).toBe("#181816");
    expect(valueOf(light, "--destructive")).toBe("#b93a3a");
    expect(valueOf(light, "--radius")).toBe("8px");
    expect(valueOf(dark, "--radius")).toBe("8px");
    expect(valueOf(dark, "--background")).toBe("#0a0a09");
    expect(valueOf(dark, "--foreground")).toBe("#e6e6e3");
  });

  it("uses the v5 danger color for dark --destructive", () => {
    // v5 has one danger value per theme, and it is readable as text on both
    // backgrounds, so web-ui's text uses of --destructive need no separate fill.
    expect(valueOf(dark, "--destructive")).toBe("#e07a7a");
  });
});
