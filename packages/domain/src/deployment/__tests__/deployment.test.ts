import { describe, expect, it } from "vitest";
import {
  formatJoinLink,
  isDeploymentSlug,
  isSameOriginLogoUrl,
  resolveDisplayMode,
  sanitizeLogoUrl,
  type DeploymentIdentity,
} from "..";

const SITE = "https://happy-otter-123.convex.site";
const TOKEN = "A".repeat(20) + "b".repeat(20) + "_-9";

describe("sanitizeLogoUrl", () => {
  it("resolves a relative path against the deployment origin", () => {
    expect(sanitizeLogoUrl("/brand/logo.png", SITE)).toBe(`${SITE}/brand/logo.png`);
    expect(sanitizeLogoUrl("  /brand/logo.png  ", SITE)).toBe(`${SITE}/brand/logo.png`);
    expect(sanitizeLogoUrl("/brand/logo.png", `${SITE}/`)).toBe(`${SITE}/brand/logo.png`);
  });

  it("keeps a same-origin absolute URL and rejects a cross-origin one", () => {
    expect(sanitizeLogoUrl(`${SITE}/logo.svg`, SITE)).toBe(`${SITE}/logo.svg`);
    expect(sanitizeLogoUrl("https://tracker.example/pixel.png", SITE)).toBeNull();
    expect(sanitizeLogoUrl("//tracker.example/pixel.png", SITE)).toBeNull();
    expect(sanitizeLogoUrl("http://happy-otter-123.convex.site/logo.png", SITE)).toBeNull();
  });

  it("rejects credentials, non-http schemes, control characters and blank input", () => {
    expect(
      sanitizeLogoUrl(`https://user:pass@happy-otter-123.convex.site/logo.png`, SITE),
    ).toBeNull();
    expect(sanitizeLogoUrl(`https://user@happy-otter-123.convex.site/logo.png`, SITE)).toBeNull();
    expect(sanitizeLogoUrl("javascript:alert(1)", SITE)).toBeNull();
    expect(sanitizeLogoUrl("data:image/png;base64,AAAA", SITE)).toBeNull();
    expect(sanitizeLogoUrl("/brand/\nlogo.png", SITE)).toBeNull();
    expect(sanitizeLogoUrl("/brand/\u0000logo.png", SITE)).toBeNull();
    expect(sanitizeLogoUrl("   ", SITE)).toBeNull();
    expect(sanitizeLogoUrl("", SITE)).toBeNull();
  });

  it("accepts http only on loopback development origins", () => {
    expect(sanitizeLogoUrl("/logo.png", "http://localhost:3210")).toBe(
      "http://localhost:3210/logo.png",
    );
    expect(sanitizeLogoUrl("/logo.png", "http://127.0.0.1:3210")).toBe(
      "http://127.0.0.1:3210/logo.png",
    );
    expect(sanitizeLogoUrl("http://localhost:3210/logo.png", "http://localhost:3210")).toBe(
      "http://localhost:3210/logo.png",
    );
    expect(sanitizeLogoUrl("https://example.com/logo.png", "http://example.com")).toBeNull();
    expect(sanitizeLogoUrl("/logo.png", "http://example.com")).toBeNull();
  });

  it("fails closed on an invalid or credentialed deployment origin", () => {
    expect(sanitizeLogoUrl("/logo.png", "not a url")).toBeNull();
    expect(sanitizeLogoUrl("/logo.png", "")).toBeNull();
    expect(sanitizeLogoUrl("/logo.png", "ftp://happy-otter-123.convex.site")).toBeNull();
    expect(
      sanitizeLogoUrl("/logo.png", "https://user:pass@happy-otter-123.convex.site"),
    ).toBeNull();
  });
});

describe("isSameOriginLogoUrl", () => {
  it("is the boolean form of the logo rule", () => {
    expect(isSameOriginLogoUrl(`${SITE}/logo.png`, SITE)).toBe(true);
    expect(isSameOriginLogoUrl("/logo.png", SITE)).toBe(true);
    expect(isSameOriginLogoUrl("https://tracker.example/logo.png", SITE)).toBe(false);
    expect(isSameOriginLogoUrl("https://user@happy-otter-123.convex.site/logo.png", SITE)).toBe(
      false,
    );
    expect(isSameOriginLogoUrl(null, SITE)).toBe(false);
  });
});

describe("resolveDisplayMode", () => {
  const identity = (mode: DeploymentIdentity["mode"], name = "Acme"): DeploymentIdentity => ({
    name,
    logoUrl: null,
    mode,
    authMethods: ["password"],
    signup: "open",
  });

  it("shows cloud only for a cloud identity on a trusted cloud origin", () => {
    expect(resolveDisplayMode(identity("cloud"), SITE, [SITE])).toBe("cloud");
    expect(resolveDisplayMode(identity("cloud"), SITE, ["https://cloud.example"])).toBe(
      "self-hosted",
    );
    expect(resolveDisplayMode(identity("cloud"), SITE, [])).toBe("self-hosted");
    expect(resolveDisplayMode(identity("self-hosted"), SITE, [SITE])).toBe("self-hosted");
  });

  it("never trusts a self-hosted host that claims to be Rumik Cloud", () => {
    expect(
      resolveDisplayMode(identity("cloud", "Rumik Cloud"), "https://evil.example", [SITE]),
    ).toBe("self-hosted");
  });

  it("compares normalized origins and fails closed on invalid origins", () => {
    expect(resolveDisplayMode(identity("cloud"), `${SITE}/`, [SITE])).toBe("cloud");
    expect(resolveDisplayMode(identity("cloud"), "not a url", [SITE])).toBe("self-hosted");
    expect(resolveDisplayMode(identity("cloud"), SITE, ["not a url"])).toBe("self-hosted");
    expect(resolveDisplayMode(identity("cloud"), "data:text/plain,x", ["about:blank"])).toBe(
      "self-hosted",
    );
  });
});

describe("isDeploymentSlug", () => {
  it("accepts hyphenated deployment slugs and rejects single dotless words", () => {
    expect(isDeploymentSlug("happy-otter-123")).toBe(true);
    expect(isDeploymentSlug("acme-eng")).toBe(true);
    for (const bad of ["localhost", "intranet", "123", "nas", "-acme", "acme-", "ACME-ENG", ""]) {
      expect(isDeploymentSlug(bad), bad).toBe(false);
    }
  });
});

describe("formatJoinLink", () => {
  it("uses a bare deployment slug for a *.convex.site origin", () => {
    expect(formatJoinLink(SITE, TOKEN)).toBe(`https://rumik.dev/join#happy-otter-123/${TOKEN}`);
  });

  it("percent-encodes a custom or loopback origin", () => {
    const custom = "https://rumik.acme.com";
    expect(formatJoinLink(custom, TOKEN)).toBe(
      `https://rumik.dev/join#${encodeURIComponent(custom)}/${TOKEN}`,
    );
    const loopback = "http://localhost:3211";
    expect(formatJoinLink(loopback, TOKEN)).toBe(
      `https://rumik.dev/join#${encodeURIComponent(loopback)}/${TOKEN}`,
    );
    const withPort = `${SITE}:8443`;
    expect(formatJoinLink(withPort, TOKEN)).toBe(
      `https://rumik.dev/join#${encodeURIComponent(withPort)}/${TOKEN}`,
    );
  });

  it("keeps a punycode host intact", () => {
    const idn = "https://xn--bcher-kva.example";
    expect(formatJoinLink(idn, TOKEN)).toBe(
      `https://rumik.dev/join#${encodeURIComponent(idn)}/${TOKEN}`,
    );
  });
});
