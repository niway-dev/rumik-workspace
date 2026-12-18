import { describe, expect, it } from "vitest";
import { buildDesktopCallbackLink } from "../convex/lib/desktopRoutes";
import { newTest } from "./helpers";

const STATE = "a".repeat(64);
const OTT = "Zx3_k-9.Tt~1";

const bridge = (query: string) => newTest().fetch(`/auth/desktop/callback?${query}`);

const unescapeAttr = (value: string) => value.replaceAll("&amp;", "&");

/** The `rumik://` link the page hands off to, read from its fallback anchor. */
function handoffLink(html: string): string | null {
  const href = /<a id="open" href="([^"]*)"/.exec(html)?.[1];
  return href === undefined ? null : unescapeAttr(href);
}

/** The link the page offers to copy, for a browser that could not open the app. */
function copyableLink(html: string): string | null {
  const value = /<input id="link" readonly aria-label="Sign-in link" value="([^"]*)"/.exec(
    html,
  )?.[1];
  return value === undefined ? null : unescapeAttr(value);
}

describe("GET /auth/desktop/callback", () => {
  it("hands a one-time token to the app over rumik://auth/callback", async () => {
    const res = await bridge(`profile=personal&state=${STATE}&ott=${OTT}`);
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    const html = await res.text();
    const link = `rumik://auth/callback?profile=personal&state=${STATE}&ott=${OTT}`;
    expect(handoffLink(html)).toBe(link);
    expect(html).toContain(`location.replace(${JSON.stringify(link)})`);
    expect(html).toContain("Opening Rumik");
    expect(html).toContain("You can close this tab");
    expect(html).toContain("Open Rumik");
  });

  it("offers the same link to copy, for a browser that cannot open the app", async () => {
    const res = await bridge(`profile=personal&state=${STATE}&ott=${OTT}`);
    const html = await res.text();
    expect(copyableLink(html)).toBe(
      `rumik://auth/callback?profile=personal&state=${STATE}&ott=${OTT}`,
    );
    expect(html).toContain("paste it on the Rumik sign-in screen");
    // Escaped in the attributes, so no `&name` can read as a character reference.
    expect(html).not.toMatch(/(href|value)="[^"]*&(?!amp;)/);
  });

  it("returns the browser to the app's loopback listener when the desktop names a port", async () => {
    const res = await bridge(`profile=personal&state=${STATE}&ott=${OTT}&port=51234`);
    expect(res.status).toBe(200);
    const html = await res.text();
    const target = `http://127.0.0.1:51234/callback?profile=personal&state=${STATE}&ott=${OTT}`;
    expect(handoffLink(html)).toBe(target);
    expect(html).toContain(`location.replace(${JSON.stringify(target)})`);
    // The pasteable rumik:// link stays available, without the port.
    expect(copyableLink(html)).toBe(
      `rumik://auth/callback?profile=personal&state=${STATE}&ott=${OTT}`,
    );
  });

  it("refuses a port that is not a single unprivileged number", async () => {
    for (const port of ["80", "0", "65536", "99999", "5000x", "1e4", "-1", ""]) {
      const res = await bridge(`profile=personal&state=${STATE}&ott=${OTT}&port=${port}`);
      expect(res.status, port).toBe(400);
    }
    const twice = await bridge(`profile=personal&state=${STATE}&ott=${OTT}&port=5000&port=5001`);
    expect(twice.status).toBe(400);
  });

  it("hands a failure code to the app", async () => {
    const res = await bridge(`profile=personal&state=${STATE}&error=account_not_linked`);
    expect(res.status).toBe(200);
    expect(handoffLink(await res.text())).toBe(
      `rumik://auth/callback?profile=personal&state=${STATE}&error=account_not_linked`,
    );
  });

  it("is not cacheable, leaks no referrer and carries a strict CSP", async () => {
    const res = await bridge(`profile=personal&state=${STATE}&ott=${OTT}`);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-type")).toContain("text/html");
    const csp = res.headers.get("content-security-policy") ?? "";
    expect(csp).toContain("default-src 'none'");
    expect(csp).toMatch(/script-src 'nonce-[0-9a-f]{32}'/);
    expect(csp).toContain("frame-ancestors 'none'");
    // The nonce on the CSP is the one on the script, and nothing loads from outside.
    const nonce = /nonce-([0-9a-f]{32})/.exec(csp)![1];
    const html = await res.text();
    expect(html).toContain(`<script nonce="${nonce}">`);
    expect(html).not.toMatch(/(src|href)="https?:/);
  });

  it.each([
    ["no parameters", ""],
    ["no profile", `state=${STATE}&ott=${OTT}`],
    ["no state", `profile=personal&ott=${OTT}`],
    ["neither ott nor error", `profile=personal&state=${STATE}`],
    ["both ott and error", `profile=personal&state=${STATE}&ott=${OTT}&error=access_denied`],
    ["an uppercase profile", `profile=Personal&state=${STATE}&ott=${OTT}`],
    ["a dot-dot profile", `profile=..&state=${STATE}&ott=${OTT}`],
    ["a repeated ott", `profile=personal&state=${STATE}&ott=${OTT}&ott=other`],
    ["a repeated profile", `profile=a&profile=b&state=${STATE}&ott=${OTT}`],
    ["an empty ott", `profile=personal&state=${STATE}&ott=`],
    ["an empty error", `profile=personal&state=${STATE}&error=`],
    ["an ott with a slash", `profile=personal&state=${STATE}&ott=a%2Fb`],
    ["an overlong ott", `profile=personal&state=${STATE}&ott=${"a".repeat(513)}`],
    ["an error code with a dash", `profile=personal&state=${STATE}&error=a-b`],
  ])("answers 400 and never redirects for %s", async (_name, query) => {
    const res = await bridge(query);
    expect(res.status).toBe(400);
    expect(res.headers.get("location")).toBeNull();
    const html = await res.text();
    expect(html).not.toContain("rumik://");
    expect(html).not.toContain("<script");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("never lets a parameter choose the scheme, host or path", async () => {
    const attacks = [
      `profile=personal&state=${STATE}&ott=${OTT}&redirect=https://evil.example`,
      `profile=personal&state=${STATE}&ott=${OTT}&callbackURL=javascript:alert(1)`,
      `profile=personal&state=${STATE}&ott=${OTT}&next=//evil.example`,
      `profile=personal&state=${STATE}&ott=${encodeURIComponent('x"><script>alert(1)</script>')}`,
      `profile=${encodeURIComponent("personal&ott=1")}&state=${STATE}&ott=${OTT}`,
      `profile=personal&state=${encodeURIComponent("s/../../evil")}&ott=${OTT}`,
      `profile=personal&state=${STATE}&ott=${encodeURIComponent("https://evil.example")}`,
      `profile=personal&state=${STATE}&error=${encodeURIComponent('x"><img src=//evil.example>')}`,
    ];
    for (const query of attacks) {
      const res = await bridge(query);
      const html = await res.text();
      expect(res.headers.get("location"), query).toBeNull();
      expect(html, query).not.toContain("evil");
      expect(html, query).not.toContain("javascript:");
      expect(html, query).not.toContain("alert(1)");
      const link = handoffLink(html);
      if (link !== null) {
        // The only successful shape: a fixed rumik://auth/callback with the three known keys.
        expect(link.startsWith("rumik://auth/callback?profile=personal&state=")).toBe(true);
        expect(link).toBe(`rumik://auth/callback?profile=personal&state=${STATE}&ott=${OTT}`);
      }
    }
  });

  it("only answers GET", async () => {
    const res = await newTest().fetch(
      `/auth/desktop/callback?profile=personal&state=${STATE}&ott=${OTT}`,
      { method: "POST" },
    );
    expect(res.status).not.toBe(200);
  });
});

describe("buildDesktopCallbackLink", () => {
  const params = (q: string) => new URLSearchParams(q);

  it("builds only the fixed callback and ignores extra parameters", () => {
    expect(
      buildDesktopCallbackLink(params(`profile=p1&state=${STATE}&ott=${OTT}&x=https://evil`)),
    ).toBe(`rumik://auth/callback?profile=p1&state=${STATE}&ott=${OTT}`);
  });

  it("lets a state with the characters the desktop accepts through", () => {
    expect(buildDesktopCallbackLink(params(`profile=p&state=a.B_c~d-9&error=ACCESS_DENIED`))).toBe(
      "rumik://auth/callback?profile=p&state=a.B_c~d-9&error=ACCESS_DENIED",
    );
  });
});
