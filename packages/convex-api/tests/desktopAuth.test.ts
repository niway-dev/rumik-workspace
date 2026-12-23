import { register } from "@convex-dev/better-auth/test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAuth } from "../convex/auth";
import { desktopBridgeOrigin, desktopOrigins } from "../convex/lib/desktopOrigins";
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

// Literals, not `desktopOrigins`: the webview origins are a contract with Tauri.
const PACKAGED_ORIGINS = ["tauri://localhost", "http://tauri.localhost"];
const DEV_ORIGIN = "http://localhost:1420";
const TAURI_ORIGINS = [...PACKAGED_ORIGINS, DEV_ORIGIN];

describe("auth accepts the desktop origins", () => {
  it("allows every Tauri origin on a loopback SITE_URL, with the cookie header", async () => {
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

describe("desktopOrigins", () => {
  it.each([
    "http://localhost:3004",
    "http://127.0.0.1:3004",
    "http://[::1]:3004",
    "https://localhost:3004",
    "http://LOCALHOST:3004/",
  ])("includes the dev origin for loopback SITE_URL %j", (siteUrl) => {
    expect(desktopOrigins(siteUrl)).toEqual(TAURI_ORIGINS);
  });

  it.each([
    "https://app.rumik.dev",
    "http://localhost.evil.com",
    "http://evil.localhost",
    "http://127.0.0.1.evil.com",
    "file://localhost/app",
    "not a url",
    "",
    "   ",
    undefined,
  ])("returns only the packaged origins for %j without throwing", (siteUrl) => {
    expect(desktopOrigins(siteUrl)).toEqual(PACKAGED_ORIGINS);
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

  it("omits the dev origin from trustedOrigins on a production SITE_URL", () => {
    vi.stubEnv("SITE_URL", "https://app.rumik.dev");
    vi.stubEnv("CONVEX_SITE_URL", "https://happy-otter-123.convex.site");
    const { options } = createAuth({} as never, { optionsOnly: true });
    expect(options.trustedOrigins).toEqual([
      "https://app.rumik.dev",
      ...PACKAGED_ORIGINS,
      "https://happy-otter-123.convex.site",
    ]);
  });

  it("does not throw when SITE_URL is absent in optionsOnly mode", () => {
    vi.stubEnv("SITE_URL", "");
    vi.stubEnv("CONVEX_SITE_URL", "");
    expect(createAuth({} as never, { optionsOnly: true }).options.trustedOrigins).toEqual([]);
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
