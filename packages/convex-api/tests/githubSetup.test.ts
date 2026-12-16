import { describe, expect, it } from "vitest";
import {
  OAUTH_STATE_TTL_MS,
  buildConfirmRedirect,
  buildManifest,
  isOAuthStateShape,
  isOperatorAllowed,
  mintOAuthState,
  parseOrgLogin,
  validateReturnPath,
} from "../convex/lib/githubSetup";

describe("validateReturnPath", () => {
  it("accepts a /w/ path, with a query", () => {
    expect(validateReturnPath("/w/rumik/settings")).toBe(true);
    expect(validateReturnPath("/w/rumik/settings/integrations?tab=github")).toBe(true);
  });

  it.each([
    ["not under /w/", "/settings"],
    ["empty", ""],
    ["protocol-relative", "//evil.example/w/x"],
    ["a doubled slash inside", "/w//evil"],
    ["a backslash after the slash", "/w/\\evil"],
    ["an absolute URL", "https://evil.example/w/x"],
    ["a space", "/w/a b"],
    ["a newline", "/w/a\nb"],
    ["a tab", "/w/a\tb"],
    ["a NUL", "/w/a\0b"],
    ["a DEL", "/w/a\u007fb"],
    ["too long", `/w/${"a".repeat(600)}`],
  ])("rejects %s", (_name, path) => {
    expect(validateReturnPath(path)).toBe(false);
  });

  it("rejects a non-string", () => {
    expect(validateReturnPath(undefined)).toBe(false);
    expect(validateReturnPath(42)).toBe(false);
  });
});

describe("parseOrgLogin", () => {
  it("accepts letters, digits and hyphens", () => {
    expect(parseOrgLogin("niway-dev")).toBe("niway-dev");
    expect(parseOrgLogin("Org123")).toBe("Org123");
  });
  it.each(["", "a/b", "a b", "a?x=1", "../x", "a#b", "a.b"])("rejects %j", (login) => {
    expect(parseOrgLogin(login)).toBeNull();
  });
  it("treats undefined as no organization", () => {
    expect(parseOrgLogin(undefined)).toBeUndefined();
  });
});

describe("isOperatorAllowed", () => {
  it("allows everyone when the allowlist is unset or blank", () => {
    expect(isOperatorAllowed(undefined, "a@x.io")).toBe(true);
    expect(isOperatorAllowed("   ", "a@x.io")).toBe(true);
    expect(isOperatorAllowed(" , ,", "a@x.io")).toBe(true);
  });
  it("matches case-insensitively on a comma-separated list", () => {
    expect(isOperatorAllowed("Ops@X.io, other@x.io", "ops@x.IO")).toBe(true);
    expect(isOperatorAllowed("ops@x.io", "someone@x.io")).toBe(false);
  });
  it("never matches a substring or a blank email", () => {
    expect(isOperatorAllowed("ops@x.io", "ps@x.io")).toBe(false);
    expect(isOperatorAllowed("ops@x.io", "")).toBe(false);
  });
});

describe("mintOAuthState", () => {
  it("is 43 URL-safe characters whose hash is a different 64-hex string", async () => {
    const { token, hash } = await mintOAuthState();
    expect(isOAuthStateShape(token)).toBe(true);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(token);
    expect((await mintOAuthState()).token).not.toBe(token);
  });
  it("rejects a malformed state", () => {
    expect(isOAuthStateShape("short")).toBe(false);
    expect(isOAuthStateShape(`${"a".repeat(42)}!`)).toBe(false);
    expect(isOAuthStateShape(null)).toBe(false);
  });
  it("lives 15 minutes", () => {
    expect(OAUTH_STATE_TTL_MS).toBe(15 * 60_000);
  });
});

describe("buildManifest", () => {
  const urls = { siteUrl: "https://app.example.com", convexSiteUrl: "https://x.convex.site" };

  it("describes a read-only App with the unified callback and request_oauth_on_install", () => {
    const { manifest, formActionUrl } = buildManifest({ ...urls, state: "STATE" });
    expect(manifest).toEqual({
      url: "https://app.example.com",
      hook_attributes: { url: "https://x.convex.site/webhooks/github", active: true },
      redirect_url: "https://x.convex.site/integrations/github/manifest/callback",
      callback_urls: ["https://x.convex.site/integrations/github/oauth/callback"],
      request_oauth_on_install: true,
      public: true,
      default_permissions: { pull_requests: "read", metadata: "read", members: "read" },
      default_events: ["pull_request", "pull_request_review"],
    });
    expect(formActionUrl).toBe("https://github.com/settings/apps/new?state=STATE");
  });

  it("registers under an organization, private by default and public only when asked", () => {
    const org = buildManifest({ ...urls, state: "S", orgLogin: "niway-dev" });
    expect(org.formActionUrl).toBe(
      "https://github.com/organizations/niway-dev/settings/apps/new?state=S",
    );
    expect(org.manifest.public).toBe(false);
    expect(
      buildManifest({ ...urls, state: "S", orgLogin: "niway-dev", isPublic: true }).manifest.public,
    ).toBe(true);
  });

  it("lets a personal-account registration opt out of public", () => {
    expect(buildManifest({ ...urls, state: "S", isPublic: false }).manifest.public).toBe(false);
  });

  it("strips trailing slashes from both base URLs", () => {
    const { manifest } = buildManifest({
      siteUrl: "https://app.example.com/",
      convexSiteUrl: "https://x.convex.site//",
      state: "S",
    });
    expect(manifest.url).toBe("https://app.example.com");
    expect(manifest.redirect_url).toBe(
      "https://x.convex.site/integrations/github/manifest/callback",
    );
  });
});

describe("returnPath hardening", () => {
  it("refuses a path that resolves out of /w/", () => {
    expect(validateReturnPath("/w/../api/auth/sign-out")).toBe(false);
    expect(validateReturnPath("/w/%2e%2e/x")).toBe(false);
    expect(validateReturnPath("/w/a/../../b")).toBe(false);
    expect(validateReturnPath("/w/a/../b")).toBe(true); // still inside /w/
  });

  it("drops an outcome parameter the stored path already carries", () => {
    const url = buildConfirmRedirect(
      "https://app.example.com",
      "/w/rumik/settings?github_error=x&github_confirm=old&tab=github",
      { github_confirm: "fresh" },
    );
    const params = new URL(url).searchParams;
    expect(params.getAll("github_confirm")).toEqual(["fresh"]);
    expect(params.has("github_error")).toBe(false);
    expect(params.get("tab")).toBe("github");
  });
});

describe("buildConfirmRedirect", () => {
  it("lands on the return path of the site with the state as github_confirm", () => {
    const url = buildConfirmRedirect("https://app.example.com", "/w/rumik/settings?tab=github", {
      github_confirm: "STATE",
    });
    expect(url).toBe("https://app.example.com/w/rumik/settings?tab=github&github_confirm=STATE");
  });
  it("carries an error code the same way", () => {
    expect(
      buildConfirmRedirect("https://app.example.com", "/w/rumik/settings", {
        github_error: "exchange_failed",
      }),
    ).toBe("https://app.example.com/w/rumik/settings?github_error=exchange_failed");
  });
  it("never leaves the site's origin, whatever the stored path", () => {
    expect(() =>
      buildConfirmRedirect("https://app.example.com", "//evil.example/w/x", {
        github_confirm: "S",
      }),
    ).toThrow();
  });
});
