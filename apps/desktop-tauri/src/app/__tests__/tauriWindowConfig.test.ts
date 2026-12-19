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

describe("the main window's chrome config", () => {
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

describe("the CSP and an attachment on Cloudflare R2", () => {
  const directive = (name: string) => {
    const csp = (read("tauri.conf.json").app as { security: { csp: string } }).security.csp;
    return csp
      .split(";")
      .map((part) => part.trim().split(/\s+/))
      .find(([first]) => first === name)
      ?.slice(1);
  };

  // An R2 object is read from `https://<account>.r2.cloudflarestorage.com`, and uploaded to with a
  // PUT from the webview. BYOC and R2 hosts are arbitrary, so `https:` is the allowlist for both.
  it("lets an image load from, and a PUT reach, the R2 host", () => {
    expect(directive("img-src")).toContain("https:");
    expect(directive("connect-src")).toContain("https:");
  });

  // Without `media-src`, `default-src 'self'` blocks every `<video>` on the desktop only: the web
  // app has no such CSP. A video is a signed GET on the member's Convex site (a local one in
  // development), or a presigned GET on the R2 host; the composer previews from a `blob:` URL.
  it("lets a video play from a blob, the member's Convex site and the R2 host", () => {
    const media = directive("media-src");
    // The last two serve the local dictation audio (`rumik-audio:`; Windows and Android use the
    // `.localhost` form); nothing else is added.
    expect(media).toEqual([
      "'self'",
      "blob:",
      "https:",
      "http://127.0.0.1:3211",
      "rumik-audio:",
      "http://rumik-audio.localhost",
    ]);
    // The same hosts `img-src` reads, so a file that loads as an image loads as a video.
    for (const source of (media ?? []).filter((entry) => !entry.includes("rumik-audio"))) {
      expect(directive("img-src")).toContain(source);
    }
  });

  it("does not open any other directive to media", () => {
    expect(directive("default-src")).toEqual(["'self'"]);
    expect(directive("script-src")).toEqual(["'self'"]);
  });
});
