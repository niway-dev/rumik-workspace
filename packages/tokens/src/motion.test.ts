import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { motion } from "../stylex/motion.stylex";
import { radii } from "../stylex/radii.stylex";

const ms = (value: string) => Number.parseFloat(value);

describe("motion tokens", () => {
  it("pins the v7 table: enter and exit curves", () => {
    expect(motion.easeEnter).toBe("cubic-bezier(0.16, 1, 0.3, 1)");
    expect(motion.easeExit).toBe("cubic-bezier(0.4, 0, 1, 1)");
  });

  it("pins the enter duration of each surface", () => {
    expect(motion.menuEnter).toBe("140ms");
    expect(motion.dialogEnter).toBe("180ms");
    expect(motion.sheetEnter).toBe("200ms");
    expect(motion.itemEnter).toBe("180ms");
  });

  it("runs every exit at 75 % of its enter", () => {
    expect(ms(motion.menuExit)).toBeCloseTo(ms(motion.menuEnter) * 0.75);
    expect(ms(motion.dialogExit)).toBeCloseTo(ms(motion.dialogEnter) * 0.75);
    expect(ms(motion.sheetExit)).toBeCloseTo(ms(motion.sheetEnter) * 0.75);
  });

  it("caps reduced motion at 100 ms", () => {
    expect(ms(motion.reducedEnter)).toBeLessThanOrEqual(100);
    expect(ms(motion.reducedExit)).toBeLessThanOrEqual(ms(motion.reducedEnter));
    expect(motion.reducedMotion).toBe("@media (prefers-reduced-motion: reduce)");
  });
});

describe("radii tokens", () => {
  it("pins the v7 radius per surface", () => {
    expect(radii).toMatchObject({
      control: "8px",
      chip: "6px",
      card: "10px",
      menu: "10px",
      dialog: "14px",
      pill: "999px",
    });
  });

  it("keeps the shadcn --radius equal to the control radius", () => {
    const css = readFileSync(new URL("../css/theme.css", import.meta.url), "utf8");
    const values = [...css.matchAll(/--radius:\s*([^;]+);/g)].map((m) => m[1]?.trim());
    expect(values).toEqual([radii.control, radii.control]);
  });
});
