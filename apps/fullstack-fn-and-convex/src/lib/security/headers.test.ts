import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ENFORCED_CONTENT_SECURITY_POLICY,
  STATIC_SECURITY_HEADERS,
  STRICT_TRANSPORT_SECURITY,
  applySecurityHeaders,
  buildSecurityHeaders,
  createCspNonce,
  fullContentSecurityPolicy,
} from "./headers";

const env = {
  VITE_CONVEX_URL: "https://example-cloud.convex.cloud",
  VITE_CONVEX_SITE_URL: "https://example-site.convex.site",
};

function directives(policy: string): Map<string, string[]> {
  return new Map(
    policy.split(";").map((part) => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name ?? "", values];
    }),
  );
}

describe("security headers", () => {
  it("enables the static browser protections with a microphone-only Permissions-Policy", () => {
    expect(STATIC_SECURITY_HEADERS).toEqual({
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "X-Frame-Options": "DENY",
      "Permissions-Policy": "microphone=(self), camera=(), geolocation=(), payment=()",
    });
  });

  it("sends HSTS without subdomains or preload off loopback", () => {
    const headers = buildSecurityHeaders({
      url: "https://app.example.test/w/workspace",
      nonce: "abc123",
      env,
    });
    expect(headers["Strict-Transport-Security"]).toBe(STRICT_TRANSPORT_SECURITY);
    expect(STRICT_TRANSPORT_SECURITY).toBe("max-age=31536000");
  });

  it("omits HSTS on loopback", () => {
    for (const url of [
      "http://localhost:3004/",
      "http://127.0.0.1:8787/assets/app.js",
      "http://[::1]:8787/",
    ]) {
      const headers = buildSecurityHeaders({ url, nonce: "abc123", env });
      expect(headers["Strict-Transport-Security"]).toBeUndefined();
    }
  });

  it("omits HSTS when a local dev host header fronts a configured public route", () => {
    const headers = buildSecurityHeaders({
      url: "https://app.example.test/auth/login",
      host: "localhost:3004",
      nonce: "abc123",
      env,
    });
    expect(headers["Strict-Transport-Security"]).toBeUndefined();
  });

  it("treats an empty or malformed Host header as absent", () => {
    for (const host of ["", "   ", "[", "bad host", "example.com:notaport", ":"]) {
      const headers = buildSecurityHeaders({
        url: "https://app.example.test/",
        host,
        nonce: "abc123",
        env,
      });
      expect(headers["Strict-Transport-Security"]).toBe(STRICT_TRANSPORT_SECURITY);
      expect(headers["Content-Security-Policy"]).toBe(ENFORCED_CONTENT_SECURITY_POLICY);
    }
    const local = buildSecurityHeaders({
      url: "http://localhost:3004/",
      host: "bad host",
      nonce: "abc123",
      env,
    });
    expect(local["Strict-Transport-Security"]).toBeUndefined();
  });

  it("enforces the directives that cannot break the app", () => {
    const headers = buildSecurityHeaders({
      url: "https://app.example.test/",
      nonce: "abc123",
      env,
    });
    expect(headers["Content-Security-Policy"]).toBe(ENFORCED_CONTENT_SECURITY_POLICY);
    const map = directives(headers["Content-Security-Policy"] ?? "");
    expect(map.get("frame-ancestors")).toEqual(["'none'"]);
    expect(map.get("base-uri")).toEqual(["'self'"]);
    expect(map.get("object-src")).toEqual(["'none'"]);
    expect(map.get("form-action")).toEqual(["'self'", "https://github.com"]);
  });

  it("allows the GitHub App manifest form post in both policies", () => {
    const headers = buildSecurityHeaders({
      url: "https://app.example.test/",
      nonce: "abc123",
      env,
    });
    for (const name of ["Content-Security-Policy", "Content-Security-Policy-Report-Only"]) {
      expect(directives(headers[name] ?? "").get("form-action")).toEqual([
        "'self'",
        "https://github.com",
      ]);
    }
  });

  it("builds the full policy as report-only with the request nonce and env origins", () => {
    const headers = buildSecurityHeaders({
      url: "https://app.example.test/",
      nonce: "abc123",
      env,
    });
    const reportOnly = headers["Content-Security-Policy-Report-Only"] ?? "";
    expect(reportOnly).toBe(fullContentSecurityPolicy({ env, nonce: "abc123" }));
    const map = directives(reportOnly);
    expect(map.get("default-src")).toEqual(["'self'"]);
    expect(map.get("script-src")).toEqual(["'self'", "'nonce-abc123'", "'wasm-unsafe-eval'"]);
    expect(map.get("worker-src")).toEqual(["'self'"]);
    expect(map.get("img-src")).toContain("blob:");
    expect(map.get("img-src")).toContain("data:");
    expect(map.get("img-src")).toContain("https://example-site.convex.site");
    expect(map.get("connect-src")).toEqual([
      "'self'",
      "https://example-cloud.convex.cloud",
      "wss://example-cloud.convex.cloud",
      "https://example-site.convex.site",
      "wss://example-site.convex.site",
    ]);
    expect(map.get("style-src")).toEqual(["'self'", "'unsafe-inline'"]);
    expect(map.get("font-src")).toEqual(["'self'", "data:"]);
  });

  it("derives websocket schemes from the env protocol", () => {
    const policy = fullContentSecurityPolicy({
      env: {
        VITE_CONVEX_URL: "http://127.0.0.1:3210",
        VITE_CONVEX_SITE_URL: "http://127.0.0.1:3211",
      },
      nonce: "n",
    });
    const map = directives(policy);
    expect(map.get("connect-src")).toEqual([
      "'self'",
      "http://127.0.0.1:3210",
      "ws://127.0.0.1:3210",
      "http://127.0.0.1:3211",
      "ws://127.0.0.1:3211",
    ]);
  });

  it("generates distinct nonces", () => {
    const first = createCspNonce();
    const second = createCspNonce();
    expect(first).toMatch(/^[0-9a-f]{32}$/);
    expect(second).toMatch(/^[0-9a-f]{32}$/);
    expect(first).not.toBe(second);
  });
});

describe("applying security headers to a response", () => {
  it("adds missing headers, keeps existing ones, preserves Set-Cookie and streams the body", async () => {
    const setCookies = ["session=one; Path=/; HttpOnly", "prefs=two; Path=/; SameSite=Lax"];
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("hello "));
          controller.enqueue(new TextEncoder().encode("world"));
          controller.close();
        },
      }),
      {
        status: 201,
        headers: [
          ["Content-Type", "text/plain"],
          ["Content-Security-Policy", "default-src 'none'"],
        ],
      },
    );
    response.headers.append("Set-Cookie", setCookies[0]!);
    response.headers.append("Set-Cookie", setCookies[1]!);

    const result = applySecurityHeaders(response, {
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy": "default-src 'self'",
    });

    expect(result.status).toBe(201);
    expect(result.headers.get("Content-Type")).toBe("text/plain");
    expect(result.headers.get("Content-Security-Policy")).toBe("default-src 'none'");
    expect(result.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(result.headers.get("X-Frame-Options")).toBe("DENY");
    expect(result.headers.getSetCookie()).toEqual(setCookies);
    expect(await result.text()).toBe("hello world");
  });

  it("keeps redirect responses and their headers intact", () => {
    const redirect = new Response(null, {
      status: 302,
      headers: { Location: "/auth/login" },
    });
    const result = applySecurityHeaders(redirect, { "X-Frame-Options": "DENY" });
    expect(result.status).toBe(302);
    expect(result.headers.get("Location")).toBe("/auth/login");
    expect(result.headers.get("X-Frame-Options")).toBe("DENY");
  });
});

describe("static asset headers", () => {
  it("keeps the same static header set in public/_headers", () => {
    const text = readFileSync(resolve(__dirname, "../../../public/_headers"), "utf8");
    expect(text).toContain("/assets/*");
    expect(text).toContain("Cache-Control: public, max-age=31536000, immutable");
    expect(text).toContain("Strict-Transport-Security: max-age=31536000");
    const lines = text.split("\n").map((line) => line.trim());
    for (const [name, value] of Object.entries(STATIC_SECURITY_HEADERS)) {
      expect(lines).toContain(`${name}: ${value}`);
    }
  });
});
