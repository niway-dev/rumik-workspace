import { afterEach, describe, expect, it, vi } from "vitest";
import { buildDeploymentIdentity } from "../convex/lib/wellKnownRoutes";
import { newTest } from "./helpers";

const MANAGED_ENV = [
  "RUMIK_INSTANCE_NAME",
  "RUMIK_INSTANCE_MODE",
  "RUMIK_INSTANCE_LOGO_URL",
  "RUMIK_WEB_URL",
  "SITE_URL",
  "CONVEX_SITE_URL",
  "CONVEX_CLOUD_URL",
  "RUMIK_CONVEX_URL",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "SIGNUP_INVITE_ONLY",
] as const;

type ManagedEnv = (typeof MANAGED_ENV)[number];

function stubEnv(overrides: Partial<Record<ManagedEnv, string>> = {}) {
  for (const name of MANAGED_ENV) vi.stubEnv(name, overrides[name] ?? "");
}

afterEach(() => vi.unstubAllEnvs());

describe("buildDeploymentIdentity", () => {
  it("defaults to a bare self-hosted deployment with password sign-in and open signup", () => {
    expect(buildDeploymentIdentity({})).toEqual({
      name: "Rumik",
      logoUrl: null,
      mode: "self-hosted",
      authMethods: ["password"],
      signup: "open",
    });
  });

  it("reports cloud mode with the cloud default name", () => {
    expect(buildDeploymentIdentity({ RUMIK_INSTANCE_MODE: "cloud" })).toMatchObject({
      name: "Rumik Cloud",
      mode: "cloud",
    });
    expect(buildDeploymentIdentity({ RUMIK_INSTANCE_MODE: "anything-else" }).mode).toBe(
      "self-hosted",
    );
  });

  it("cleans the instance name; blank or control-only names fall back to the default", () => {
    expect(buildDeploymentIdentity({ RUMIK_INSTANCE_NAME: "  Acme  " }).name).toBe("Acme");
    expect(
      buildDeploymentIdentity({ RUMIK_INSTANCE_NAME: "Ac\u0000me\n", RUMIK_INSTANCE_MODE: "cloud" })
        .name,
    ).toBe("Acme");
    expect(buildDeploymentIdentity({ RUMIK_INSTANCE_NAME: "x".repeat(100) }).name).toBe(
      "x".repeat(80),
    );
    expect(buildDeploymentIdentity({ RUMIK_INSTANCE_NAME: "   " }).name).toBe("Rumik");
    expect(
      buildDeploymentIdentity({ RUMIK_INSTANCE_MODE: "cloud", RUMIK_INSTANCE_NAME: "\u0000\u001f" })
        .name,
    ).toBe("Rumik Cloud");
  });

  it("reads Google OAuth and invite-only signup from their existing env readers", () => {
    expect(
      buildDeploymentIdentity({ GOOGLE_CLIENT_ID: "id", GOOGLE_CLIENT_SECRET: "secret" })
        .authMethods,
    ).toEqual(["password", "google"]);
    expect(buildDeploymentIdentity({ GOOGLE_CLIENT_ID: "id" }).authMethods).toEqual(["password"]);
    expect(buildDeploymentIdentity({ SIGNUP_INVITE_ONLY: "true" }).signup).toBe("invite-only");
    expect(buildDeploymentIdentity({ SIGNUP_INVITE_ONLY: "false" }).signup).toBe("open");
    expect(buildDeploymentIdentity({ SIGNUP_INVITE_ONLY: "yes" }).signup).toBe("open");
  });

  it("keeps a same-origin logo and rejects a cross-origin one", () => {
    const site = "https://happy-otter-123.convex.site";
    expect(
      buildDeploymentIdentity({
        CONVEX_SITE_URL: site,
        RUMIK_INSTANCE_LOGO_URL: "/brand/logo.png",
      }).logoUrl,
    ).toBe(`${site}/brand/logo.png`);
    expect(
      buildDeploymentIdentity({
        CONVEX_SITE_URL: site,
        RUMIK_INSTANCE_LOGO_URL: "https://tracker.example/pixel.png",
      }).logoUrl,
    ).toBeNull();
    expect(
      buildDeploymentIdentity({ RUMIK_INSTANCE_LOGO_URL: "/brand/logo.png" }).logoUrl,
    ).toBeNull();
  });

  it("includes webUrl only when valid and different from the deployment site origin", () => {
    const site = "https://happy-otter-123.convex.site";
    expect(
      buildDeploymentIdentity({
        CONVEX_SITE_URL: site,
        SITE_URL: "https://app.rumik.dev/",
      }).webUrl,
    ).toBe("https://app.rumik.dev");
    expect(
      buildDeploymentIdentity({
        CONVEX_SITE_URL: site,
        SITE_URL: "https://app.rumik.dev",
        RUMIK_WEB_URL: "https://custom.rumik.dev",
      }).webUrl,
    ).toBe("https://custom.rumik.dev");
    expect(
      buildDeploymentIdentity({ CONVEX_SITE_URL: site, SITE_URL: site }).webUrl,
    ).toBeUndefined();
    expect(buildDeploymentIdentity({ SITE_URL: "http://example.com" }).webUrl).toBeUndefined();
    expect(
      buildDeploymentIdentity({ SITE_URL: "https://user:pass@app.rumik.dev" }).webUrl,
    ).toBeUndefined();
    expect(buildDeploymentIdentity({ SITE_URL: "http://localhost:3004" }).webUrl).toBe(
      "http://localhost:3004",
    );
  });

  it("omits convexUrl on a standard *.convex.site host and includes it on a custom host", () => {
    expect(
      buildDeploymentIdentity({
        CONVEX_SITE_URL: "https://happy-otter-123.convex.site",
        CONVEX_CLOUD_URL: "https://happy-otter-123.convex.cloud",
      }).convexUrl,
    ).toBeUndefined();
    expect(
      buildDeploymentIdentity({
        CONVEX_SITE_URL: "https://rumik.acme.com",
        CONVEX_CLOUD_URL: "https://convex.acme.com",
      }).convexUrl,
    ).toBe("https://convex.acme.com");
    expect(
      buildDeploymentIdentity({
        CONVEX_SITE_URL: "https://rumik.acme.com",
        RUMIK_CONVEX_URL: "https://api.acme.com",
      }).convexUrl,
    ).toBe("https://api.acme.com");
    expect(
      buildDeploymentIdentity({
        CONVEX_SITE_URL: "https://rumik.acme.com",
        CONVEX_CLOUD_URL: "https://convex.acme.com",
        RUMIK_CONVEX_URL: "https://api.acme.com",
      }).convexUrl,
    ).toBe("https://api.acme.com");
    expect(
      buildDeploymentIdentity({
        CONVEX_SITE_URL: "https://rumik.acme.com",
        CONVEX_CLOUD_URL: "http://convex.acme.com",
      }).convexUrl,
    ).toBeUndefined();
  });

  it("returns no schemaVersion and no PII or secrets", () => {
    const identity = buildDeploymentIdentity({
      RUMIK_INSTANCE_NAME: "Rumik Cloud",
      RUMIK_INSTANCE_MODE: "cloud",
      SITE_URL: "https://app.rumik.dev",
      CONVEX_SITE_URL: "https://happy-otter-123.convex.site",
      BETTER_AUTH_SECRET: "super-secret",
      OPS_API_SECRET: "ops-secret",
    });
    expect(Object.keys(identity).sort()).toEqual([
      "authMethods",
      "logoUrl",
      "mode",
      "name",
      "signup",
      "webUrl",
    ]);
    expect(identity).not.toHaveProperty("schemaVersion");
    expect(JSON.stringify(identity)).not.toContain("super-secret");
    expect(JSON.stringify(identity)).not.toContain("ops-secret");
  });
});

describe("GET /.well-known/rumik.json", () => {
  it("returns the identity JSON with CORS, caching and security headers", async () => {
    stubEnv({
      RUMIK_INSTANCE_NAME: "Rumik Cloud",
      RUMIK_INSTANCE_MODE: "cloud",
      RUMIK_INSTANCE_LOGO_URL: "/brand/logo.png",
      CONVEX_SITE_URL: "https://happy-otter-123.convex.site",
      RUMIK_WEB_URL: "https://app.rumik.dev",
      GOOGLE_CLIENT_ID: "gid",
      GOOGLE_CLIENT_SECRET: "gsec",
      SIGNUP_INVITE_ONLY: "true",
    });
    const t = newTest();
    const response = await t.fetch("/.well-known/rumik.json");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
    expect(response.headers.get("cache-control")).toBe("public, max-age=300");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await response.json()).toEqual({
      name: "Rumik Cloud",
      logoUrl: "https://happy-otter-123.convex.site/brand/logo.png",
      mode: "cloud",
      authMethods: ["password", "google"],
      signup: "invite-only",
      webUrl: "https://app.rumik.dev",
    });
  });

  it("answers the CORS preflight with 204 and no body", async () => {
    const t = newTest();
    const response = await t.fetch("/.well-known/rumik.json", { method: "OPTIONS" });

    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-methods")).toBe("GET, OPTIONS");
    expect(await response.text()).toBe("");
  });
});
