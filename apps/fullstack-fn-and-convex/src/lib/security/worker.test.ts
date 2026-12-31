import { describe, expect, it } from "vitest";
import { createWebWorker } from "./worker";

const env = {
  VITE_CONVEX_URL: "https://example-cloud.convex.cloud",
  VITE_CONVEX_SITE_URL: "https://example-site.convex.site",
};

describe("web worker entry", () => {
  it("turns a handler rejection into a plain 500 carrying the security headers and logs without request data", async () => {
    const logged: unknown[][] = [];
    const error = new Error("boom");
    const worker = createWebWorker({
      handler: () => {
        throw error;
      },
      env,
      log: (...args) => logged.push(args),
    });
    const request = new Request("https://app.example.test/private?token=secret-token", {
      headers: { "x-secret": "secret-header", "x-csp-nonce": "client-supplied" },
    });

    const response = await worker.fetch(request);

    expect(response.status).toBe(500);
    expect(response.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
    expect(await response.text()).toBe("Internal Server Error");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(response.headers.get("Content-Security-Policy")).toContain("form-action");
    expect(response.headers.get("Content-Security-Policy-Report-Only")).toContain(
      "script-src 'self' 'nonce-",
    );
    expect(response.headers.get("Strict-Transport-Security")).toBe("max-age=31536000");
    expect(logged).toEqual([["Unhandled web request error", error]]);
    const serializedLog = JSON.stringify(logged.map((args) => args.map(String)));
    expect(serializedLog).not.toContain("secret-token");
    expect(serializedLog).not.toContain("secret-header");
    expect(serializedLog).not.toContain("app.example.test");
  });

  it("overwrites a client-supplied nonce request header and adds headers to the response", async () => {
    let seenNonce: string | null = null;
    const worker = createWebWorker({
      handler: (request) => {
        seenNonce = request.headers.get("x-csp-nonce");
        return new Response("ok", { status: 200 });
      },
      env,
      log: () => undefined,
    });

    const response = await worker.fetch(
      new Request("https://app.example.test/", {
        headers: { "x-csp-nonce": "client-supplied" },
      }),
    );

    expect(seenNonce).toMatch(/^[0-9a-f]{32}$/);
    expect(seenNonce).not.toBe("client-supplied");
    expect(response.headers.get("Content-Security-Policy-Report-Only")).toContain(
      `'nonce-${seenNonce}'`,
    );
    expect(response.headers.get("X-Frame-Options")).toBe("DENY");
  });
});
