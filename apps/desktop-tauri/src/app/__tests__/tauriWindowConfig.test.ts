import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const read = (path: string) =>
  JSON.parse(readFileSync(resolve(__dirname, "../../../src-tauri", path), "utf8")) as Record<
    string,
    unknown
  >;

type WindowConfig = {
  label: string;
  titleBarStyle?: string;
  hiddenTitle?: boolean;
  trafficLightPosition?: { x: number; y: number };
  decorations?: boolean;
};

describe("the main window's chrome config (AC12)", () => {
  const main = () =>
    (read("tauri.conf.json").app as { windows: WindowConfig[] }).windows.find(
      (window) => window.label === "main",
    )!;

  it("uses the Overlay title bar with the traffic lights placed in the strip", () => {
    expect(main().titleBarStyle).toBe("Overlay");
    expect(main().hiddenTitle).toBe(true);
    expect(main().trafficLightPosition).toEqual({ x: 14, y: 18 });
  });

  it("keeps the native frame on Windows and Linux: decorations are never turned off", () => {
    expect(main().decorations).toBeUndefined();
  });

  it("grants dragging and double-click zoom to the main window", () => {
    const capability = read("capabilities/default.json") as {
      windows: string[];
      permissions: string[];
    };
    expect(capability.windows).toContain("main");
    // Exact, so a broader grant cannot slip in unnoticed.
    expect(capability.permissions).toEqual([
      "core:default",
      "core:window:allow-start-dragging",
      "core:window:allow-internal-toggle-maximize",
    ]);
  });
});
