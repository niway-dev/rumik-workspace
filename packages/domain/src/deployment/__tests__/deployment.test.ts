import { describe, expect, it } from "vitest";
import { isSameOriginLogoUrl, sanitizeLogoUrl } from "..";

const SITE = "https://happy-otter-123.convex.site";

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
