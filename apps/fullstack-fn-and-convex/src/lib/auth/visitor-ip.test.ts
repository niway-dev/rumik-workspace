import { visitorAddress } from "@rumik/convex-api/convex/lib/visitorAddress";
import { describe, expect, it } from "vitest";

import { withVisitorIp } from "./visitor-ip";

const SECRET = "p".repeat(32);
const signUp = (headers: Record<string, string>) =>
  new Request("https://app.example.com/api/auth/sign-up/email", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ email: "a@example.com" }),
  });
const seenByConvex = (request: Request) =>
  visitorAddress(request.headers, { AUTH_PROXY_SECRET: SECRET });

describe("withVisitorIp", () => {
  it("names the address Cloudflare saw, in the form Convex believes, and keeps the request", async () => {
    const proxied = withVisitorIp(signUp({ "cf-connecting-ip": "192.0.2.1" }), SECRET);
    expect(await seenByConvex(proxied)).toBe("192.0.2.1");
    expect(proxied.method).toBe("POST");
    expect(proxied.url).toBe("https://app.example.com/api/auth/sign-up/email");
    expect(proxied.headers.get("content-type")).toBe("application/json");
    expect(await proxied.json()).toEqual({ email: "a@example.com" });
  });

  it("drops an address the visitor wrote themselves", async () => {
    const forged = { "x-rumik-visitor-ip": "192.0.2.66", "x-rumik-proxy-secret": "guess" };
    const proxied = withVisitorIp(signUp({ "cf-connecting-ip": "192.0.2.1", ...forged }), SECRET);
    expect(await seenByConvex(proxied)).toBe("192.0.2.1");
    const unproven = withVisitorIp(signUp(forged), undefined);
    expect(unproven.headers.has("x-rumik-visitor-ip")).toBe(false);
    expect(unproven.headers.has("x-rumik-proxy-secret")).toBe(false);
  });

  it.each([
    ["no secret", { "cf-connecting-ip": "192.0.2.1" }, undefined],
    ["a blank secret", { "cf-connecting-ip": "192.0.2.1" }, " "],
    ["no Cloudflare address", {}, SECRET],
  ])("names nobody with %s", (_case, headers, secret) => {
    const proxied = withVisitorIp(signUp(headers as Record<string, string>), secret);
    expect(proxied.headers.has("x-rumik-visitor-ip")).toBe(false);
    expect(proxied.headers.has("x-rumik-proxy-secret")).toBe(false);
  });
});
