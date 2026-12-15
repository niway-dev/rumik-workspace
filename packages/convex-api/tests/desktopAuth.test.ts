import { register } from "@convex-dev/better-auth/test";
import { describe, expect, it } from "vitest";
import { createAuth } from "../convex/auth";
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

describe("Google sign-in redirect targets for the desktop", () => {
  // Better Auth skips its origin check under NODE_ENV=test, so the HTTP path cannot show a refusal
  // here. The list is what production enforces: scheme, authority and path of `callbackURL` and
  // `errorCallbackURL` must match one entry (path-pinned for a custom scheme).
  it("trusts exactly rumik://auth/callback next to the site and the Tauri origins", () => {
    const { options } = createAuth({} as never, { optionsOnly: true });
    expect(options.trustedOrigins).toEqual([
      "http://localhost:3004",
      ...TAURI_ORIGINS,
      "rumik://auth/callback",
    ]);
  });
});
