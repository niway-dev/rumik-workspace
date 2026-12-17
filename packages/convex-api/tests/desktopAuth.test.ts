import { register } from "@convex-dev/better-auth/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuth } from "../convex/auth";
import { desktopBridgeOrigin } from "../convex/lib/desktopOrigins";
import { newTest } from "./helpers";

function preflight(origin: string) {
  const t = newTest();
  register(t);
  return t.fetch("/api/auth/get-session", {
    method: "OPTIONS",
    headers: {
      Origin: origin,
      "Access-Control-Request-Method": "GET",
      "Access-Control-Request-Headers": "better-auth-cookie",
    },
  });
}

// Literals, not `DESKTOP_ORIGINS`: the webview origins are a contract with Tauri.
const TAURI_ORIGINS = ["tauri://localhost", "http://tauri.localhost", "http://localhost:1420"];

describe("auth accepts the desktop origins", () => {
  it("allows every Tauri origin, with the cookie header", async () => {
    for (const origin of TAURI_ORIGINS) {
      const res = await preflight(origin);
      expect(res.headers.get("access-control-allow-origin")).toBe(origin);
      expect((res.headers.get("access-control-allow-headers") ?? "").toLowerCase()).toContain(
        "better-auth-cookie",
      );
    }
  });

  it("still allows the web app origin from SITE_URL", async () => {
    const res = await preflight("http://localhost:3004");
    expect(res.headers.get("access-control-allow-origin")).toBe("http://localhost:3004");
  });

  it("allows no other origin", async () => {
    const res = await preflight("https://evil.example");
    expect(res.headers.get("access-control-allow-origin")).toBeNull();
  });
});

describe("Google sign-in redirect target for the desktop", () => {
  afterEach(() => vi.unstubAllEnvs());

  // Better Auth skips its origin check under NODE_ENV=test, so the HTTP path cannot show a refusal
  // here. The list is what production enforces. The cross-domain plugin issues the one-time token
  // only to an exact http(s) entry, so the desktop's `callbackURL` is this deployment's own bridge
  // route and its origin must be listed. `rumik://auth/callback` is not: the plugin would never
  // append the token to a custom scheme.
  it("trusts the deployment's own site origin next to the site and the Tauri origins", () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://happy-otter-123.convex.site");
    const { options } = createAuth({} as never, { optionsOnly: true });
    expect(options.trustedOrigins).toEqual([
      "http://localhost:3004",
      ...TAURI_ORIGINS,
      "https://happy-otter-123.convex.site",
    ]);
  });

  it("trusts no custom scheme", () => {
    vi.stubEnv("CONVEX_SITE_URL", "https://happy-otter-123.convex.site");
    const { options } = createAuth({} as never, { optionsOnly: true });
    expect((options.trustedOrigins as string[]).some((o) => o.startsWith("rumik:"))).toBe(false);
  });

  it("adds nothing when CONVEX_SITE_URL is unset", () => {
    vi.stubEnv("CONVEX_SITE_URL", "");
    const { options } = createAuth({} as never, { optionsOnly: true });
    expect(options.trustedOrigins).toEqual(["http://localhost:3004", ...TAURI_ORIGINS]);
  });
});

describe("desktopBridgeOrigin", () => {
  it("normalizes to an origin", () => {
    expect(desktopBridgeOrigin({ CONVEX_SITE_URL: "https://x.convex.site/" })).toBe(
      "https://x.convex.site",
    );
    expect(desktopBridgeOrigin({ CONVEX_SITE_URL: "http://127.0.0.1:3211" })).toBe(
      "http://127.0.0.1:3211",
    );
  });

  it.each([undefined, "", "  ", "not a url", "rumik://auth/callback", "javascript:alert(1)"])(
    "returns null for %j",
    (value) => {
      expect(desktopBridgeOrigin({ CONVEX_SITE_URL: value })).toBeNull();
    },
  );
});
