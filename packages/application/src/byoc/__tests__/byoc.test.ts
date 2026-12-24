import { describe, expect, it, vi } from "vitest";
import {
  AUTH_SECRET_PATTERN,
  ByocError,
  ConvexManagementClient,
  bearerAuthHeader,
  buildByocEnvVars,
  buildJoinLink,
  checkServerOrigin,
  deployKeyAuthHeader,
  generateAuthSecret,
  parseJoinInput,
  parseJoinLink,
  redactEnvVars,
  redactSecrets,
  validateServerOrigin,
  type ByocConfig,
  type FetchPort,
} from "../index";

const TOKEN = "A".repeat(20) + "b".repeat(20) + "_-9";
const SECRET = generateAuthSecret();

async function caught(promise: Promise<unknown>): Promise<ByocError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ByocError) return error;
    throw error;
  }
  throw new Error("expected the promise to reject");
}

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof ByocError ? error.code : `not a ByocError: ${String(error)}`;
  }
  return undefined;
}

describe("generateAuthSecret", () => {
  it("is 43 base64url characters (256 bits)", () => {
    for (let i = 0; i < 20; i++) expect(generateAuthSecret()).toMatch(AUTH_SECRET_PATTERN);
  });

  it("never repeats", () => {
    const seen = new Set(Array.from({ length: 200 }, () => generateAuthSecret()));
    expect(seen.size).toBe(200);
  });

  it("encodes exactly 32 CSPRNG bytes as base64url", () => {
    const fill = vi.fn((bytes: Uint8Array<ArrayBuffer>) => bytes.fill(0xfb));
    const secret = generateAuthSecret(fill);
    expect(fill).toHaveBeenCalledTimes(1);
    expect(fill.mock.calls[0]![0]).toHaveLength(32);
    // 0xfb repeated is "-_v7" per 3 bytes in base64url ("+/v7" in base64); 32 bytes leave a 2-byte tail.
    expect(secret.startsWith("-_v7-_v7")).toBe(true);
    expect(secret).toBe(Buffer.alloc(32, 0xfb).toString("base64url"));
    expect(Buffer.from(secret, "base64url")).toEqual(Buffer.alloc(32, 0xfb));
  });

  it("uses the platform CSPRNG with all bits in play", () => {
    const bytes = Buffer.from(generateAuthSecret(), "base64url");
    expect(bytes).toHaveLength(32);
    expect(new Set(bytes).size).toBeGreaterThan(16);
  });
});

describe("validateServerOrigin", () => {
  it("accepts an https origin and normalizes it", () => {
    expect(validateServerOrigin("https://acme-eng.convex.site")).toEqual({
      origin: "https://acme-eng.convex.site",
      host: "acme-eng.convex.site",
    });
    expect(validateServerOrigin("  https://Acme.Example.com:8443/ ")).toEqual({
      origin: "https://acme.example.com:8443",
      host: "acme.example.com:8443",
    });
  });

  it("allows http only for localhost and 127.0.0.1", () => {
    expect(validateServerOrigin("http://localhost:3211")).toEqual({
      origin: "http://localhost:3211",
      host: "localhost:3211",
    });
    expect(validateServerOrigin("http://127.0.0.1:3210").host).toBe("127.0.0.1:3210");
    expect(validateServerOrigin("https://localhost").origin).toBe("https://localhost");
    for (const bad of [
      "http://example.com",
      "http://localhost.evil.com",
      "http://127.0.0.1.evil.com",
      "http://192.168.0.5:3210",
      "http://[::1]:3210",
    ]) {
      expect(
        codeOf(() => validateServerOrigin(bad)),
        bad,
      ).toBe("INVALID_ORIGIN");
    }
  });

  it("rejects embedded credentials, including the userinfo lookalike trick", () => {
    for (const bad of [
      "https://user:pass@acme.convex.site",
      "https://acme.convex.site@evil.example",
      "https://user@acme.convex.site",
      "https://acme.convex.site\\@evil.example",
    ]) {
      expect(checkServerOrigin(bad).ok, bad).toBe(false);
    }
  });

  it("rejects paths, queries and fragments", () => {
    for (const bad of [
      "https://acme.convex.site/join",
      "https://acme.convex.site/a/b",
      "https://acme.convex.site?x=1",
      "https://acme.convex.site/?",
      "https://acme.convex.site#frag",
      "https://acme.convex.site/#",
    ]) {
      expect(checkServerOrigin(bad).ok, bad).toBe(false);
    }
  });

  it("rejects non-HTTP schemes and malformed input", () => {
    for (const bad of [
      "javascript:alert(1)",
      "ftp://acme.convex.site",
      "file:///etc/passwd",
      "rumik://acme.convex.site",
      "acme.convex.site",
      "//acme.convex.site",
      "",
      "   ",
      "https://",
      "https://singlelabel",
      "https://acme.convex.site.",
      "https://acme .convex.site",
      "https://acme.convex.site\n.evil.example",
      "https://acme\t.convex.site",
      "https://аcme.convex.site", // Cyrillic "а"
      `https://${"a".repeat(3000)}.example.com`,
    ]) {
      expect(checkServerOrigin(bad).ok, JSON.stringify(bad)).toBe(false);
    }
    for (const bad of [undefined, null, 42, {}, ["https://a.example.com"]]) {
      expect(codeOf(() => validateServerOrigin(bad))).toBe("INVALID_ORIGIN");
    }
  });

  it("gives a reason a human can read, without echoing the input", () => {
    const result = checkServerOrigin("https://user:topsecret@acme.convex.site");
    expect(result).toEqual({ ok: false, reason: "The server URL cannot contain credentials." });
  });
});

describe("join links", () => {
  const server = "https://acme-eng.convex.site";
  const cloud = "https://acme-eng.convex.cloud";

  it("round-trips the https v2 form and the rumik legacy form", () => {
    const httpsLink = buildJoinLink({ serverOrigin: server, token: TOKEN });
    expect(httpsLink).toBe(`https://rumik.dev/join#acme-eng/${TOKEN}`);
    expect(parseJoinLink(httpsLink)).toEqual({
      scheme: "https",
      server: { origin: server, host: "acme-eng.convex.site" },
      token: TOKEN,
      derivedConvexUrl: cloud,
      format: "v2",
    });

    const rumikLink = buildJoinLink({ serverOrigin: server, token: TOKEN, scheme: "rumik" });
    expect(rumikLink).toBe(`rumik://join?server=${encodeURIComponent(server)}&token=${TOKEN}`);
    expect(parseJoinLink(rumikLink)).toEqual({
      scheme: "rumik",
      server: { origin: server, host: "acme-eng.convex.site" },
      token: TOKEN,
      derivedConvexUrl: cloud,
      format: "v1",
    });
  });

  it("builds the documented shapes, with custom origins percent-encoded", () => {
    expect(buildJoinLink({ serverOrigin: server, token: TOKEN })).toBe(
      `https://rumik.dev/join#acme-eng/${TOKEN}`,
    );
    const custom = "https://rumik.acme.com";
    expect(buildJoinLink({ serverOrigin: custom, token: TOKEN })).toBe(
      `https://rumik.dev/join#${encodeURIComponent(custom)}/${TOKEN}`,
    );
    expect(
      buildJoinLink({ serverOrigin: "http://localhost:3211", token: TOKEN, scheme: "rumik" }),
    ).toBe(`rumik://join?server=http%3A%2F%2Flocalhost%3A3211&token=${TOKEN}`);
  });

  it("parses legacy v1 query links identically", () => {
    const query = new URLSearchParams({ server, token: TOKEN }).toString();
    expect(parseJoinLink(`https://rumik.dev/join?${query}`)).toEqual({
      scheme: "https",
      server: { origin: server, host: "acme-eng.convex.site" },
      token: TOKEN,
      derivedConvexUrl: cloud,
      format: "v1",
    });
    expect(parseJoinLink(`rumik://join?${query}`)).toMatchObject({
      scheme: "rumik",
      format: "v1",
    });
  });

  it("accepts v2 bare slugs, percent-encoded origins, loopback and punycode", () => {
    expect(parseJoinLink(`https://rumik.dev/join#happy-otter-123/${TOKEN}`)).toMatchObject({
      server: {
        origin: "https://happy-otter-123.convex.site",
        host: "happy-otter-123.convex.site",
      },
      derivedConvexUrl: "https://happy-otter-123.convex.cloud",
      format: "v2",
    });
    for (const target of [
      "https://rumik.acme.com",
      encodeURIComponent("https://rumik.acme.com"),
      "http://localhost:3211",
      encodeURIComponent("http://127.0.0.1:3211"),
    ]) {
      expect(parseJoinLink(`https://rumik.dev/join#${target}/${TOKEN}`)).toMatchObject({
        format: "v2",
        scheme: "https",
      });
    }
    expect(parseJoinLink(`rumik://join#https://rumik.acme.com/${TOKEN}`)).toMatchObject({
      scheme: "rumik",
      server: { origin: "https://rumik.acme.com", host: "rumik.acme.com" },
      format: "v2",
    });
    const puny = "https://xn--bcher-kva.example";
    expect(
      parseJoinLink(`https://rumik.dev/join#${encodeURIComponent(puny)}/${TOKEN}`),
    ).toMatchObject({
      server: { origin: puny, host: "xn--bcher-kva.example" },
    });
  });

  it("rejects short tokens such as 7Q2K-M4 on parse and on build", () => {
    expect(codeOf(() => parseJoinLink(`https://rumik.dev/join#acme-eng/7Q2K-M4`))).toBe(
      "INVALID_TOKEN",
    );
    expect(codeOf(() => buildJoinLink({ serverOrigin: server, token: "7Q2K-M4" }))).toBe(
      "INVALID_TOKEN",
    );
  });

  it("round-trips a localhost server and a port through the legacy builder", () => {
    for (const origin of ["http://localhost:3211", "https://rumik.acme.com:8443"]) {
      const parsed = parseJoinLink(
        buildJoinLink({ serverOrigin: origin, token: TOKEN, scheme: "rumik" }),
      );
      expect(parsed.server.origin).toBe(origin);
    }
  });

  const good = (extra = "") =>
    `https://rumik.dev/join?server=${encodeURIComponent(server)}&token=${TOKEN}${extra}`;
  const v2 = (target: string, token = TOKEN) => `https://rumik.dev/join#${target}/${token}`;

  it("rejects a link on another host or path", () => {
    for (const bad of [
      good().replace("rumik.dev", "evil.example"),
      good().replace("rumik.dev", "rumik.dev.evil.example"),
      good().replace("rumik.dev", "www.rumik.dev"),
      good().replace("/join", "/joined"),
      good().replace("/join", "/join/"),
      good().replace("https://", "https://rumik.dev@evil.example/@"),
      good().replace("rumik.dev", "rumik.dev:8443"),
      good() + "#frag",
      good().replace("https:", "http:"),
      `rumik://evil/join?server=${encodeURIComponent(server)}&token=${TOKEN}`,
      `rumik://join/x?server=${encodeURIComponent(server)}&token=${TOKEN}`,
      `javascript:alert(1)`,
      "",
      "not a url",
    ]) {
      expect(
        codeOf(() => parseJoinLink(bad)),
        bad,
      ).toBe("INVALID_JOIN_LINK");
    }
  });

  it("rejects a hostile server, extra or duplicate params", () => {
    for (const bad of [
      good().replace(encodeURIComponent(server), encodeURIComponent("http://evil.example")),
      good().replace(encodeURIComponent(server), encodeURIComponent("https://u:p@evil.example")),
      good().replace(encodeURIComponent(server), encodeURIComponent(`${server}/path`)),
      good().replace(encodeURIComponent(server), encodeURIComponent(`${server}/`)),
      good().replace(encodeURIComponent(server), encodeURIComponent("https://ACME.example.com")),
      good("&redirect=https://evil.example"),
      good(`&server=${encodeURIComponent("https://evil.example.com")}`),
      `https://rumik.dev/join?token=${TOKEN}`,
      `https://rumik.dev/join?server=${encodeURIComponent(server)}`,
    ]) {
      expect(
        codeOf(() => parseJoinLink(bad)),
        bad,
      ).toBe("INVALID_JOIN_LINK");
    }
  });

  it("rejects malformed v2 targets, tokens, queries and fragments", () => {
    for (const bad of [
      "https://rumik.dev/join#",
      "https://rumik.dev/join#acme-eng/",
      v2(""),
      v2("acme-eng/extra"),
      v2("https://evil.example", "short"),
      v2("http://evil.example"),
      v2("https://u:p@evil.example"),
      v2("https://ACME.example.com"),
      v2("happy-otter-123", "7Q2K-M4"),
      `https://rumik.dev/join?server=${encodeURIComponent(server)}#acme-eng/${TOKEN}`,
      `https://rumik.dev/join#acme-eng/${TOKEN}?x=1`,
      `https://rumik.dev/join#https%ZZ/${TOKEN}`,
      `rumik://join/x#acme-eng/${TOKEN}`,
    ]) {
      expect(
        codeOf(() => parseJoinLink(bad)),
        bad,
      ).toMatch(/^INVALID_(JOIN_LINK|TOKEN)$/);
    }
  });

  it("rejects a malformed token on parse and on build", () => {
    for (const token of ["short", "x".repeat(44), `${"a".repeat(42)}!`, `${"a".repeat(42)} `, ""]) {
      expect(codeOf(() => parseJoinLink(good().replace(TOKEN, encodeURIComponent(token))))).toBe(
        "INVALID_TOKEN",
      );
      expect(codeOf(() => buildJoinLink({ serverOrigin: server, token }))).toBe("INVALID_TOKEN");
    }
  });

  it("refuses to build for an untrusted server", () => {
    expect(codeOf(() => buildJoinLink({ serverOrigin: "http://evil.example", token: TOKEN }))).toBe(
      "INVALID_ORIGIN",
    );
  });
});

describe("parseJoinInput", () => {
  const server = "https://acme-eng.convex.site";
  const cloud = "https://acme-eng.convex.cloud";

  it("returns an invite for v2 and legacy v1 links", () => {
    for (const link of [
      `https://rumik.dev/join#acme-eng/${TOKEN}`,
      `https://rumik.dev/join?server=${encodeURIComponent(server)}&token=${TOKEN}`,
      `rumik://join#acme-eng/${TOKEN}`,
      `rumik://join?server=${encodeURIComponent(server)}&token=${TOKEN}`,
    ]) {
      expect(parseJoinInput(link)).toMatchObject({
        kind: "invite",
        link: { server: { origin: server, host: "acme-eng.convex.site" }, token: TOKEN },
      });
    }
  });

  it("accepts a scheme-less rumik.dev/join link from the Join input", () => {
    expect(parseJoinInput(`rumik.dev/join#acme-eng/${TOKEN}`)).toMatchObject({
      kind: "invite",
      link: { format: "v2", server: { origin: server } },
    });
    expect(parseJoinInput(`rumik.dev/join#https://rumik.acme.com/${TOKEN}`)).toMatchObject({
      kind: "invite",
      link: { format: "v2", server: { origin: "https://rumik.acme.com" } },
    });
    expect(
      parseJoinInput(`rumik.dev/join?server=${encodeURIComponent(server)}&token=${TOKEN}`),
    ).toMatchObject({ kind: "invite", link: { format: "v1" } });
  });

  it("does not turn a single dotless word into a convex.site deployment", () => {
    for (const bad of ["localhost", "intranet", "123", "nas"]) {
      expect(
        codeOf(() => parseJoinInput(bad)),
        bad,
      ).toBe("INVALID_ORIGIN");
      expect(
        codeOf(() => parseJoinLink(`https://rumik.dev/join#${bad}/${TOKEN}`)),
        bad,
      ).toBe("INVALID_JOIN_LINK");
    }
  });

  it("returns a deployment for a bare slug, an origin and a bare hostname", () => {
    expect(parseJoinInput("happy-otter-123")).toEqual({
      kind: "deployment",
      server: {
        origin: "https://happy-otter-123.convex.site",
        host: "happy-otter-123.convex.site",
      },
      derivedConvexUrl: "https://happy-otter-123.convex.cloud",
    });
    expect(parseJoinInput(server)).toEqual({
      kind: "deployment",
      server: { origin: server, host: "acme-eng.convex.site" },
      derivedConvexUrl: cloud,
    });
    expect(parseJoinInput("rumik.acme.com")).toEqual({
      kind: "deployment",
      server: { origin: "https://rumik.acme.com", host: "rumik.acme.com" },
      derivedConvexUrl: null,
    });
    expect(parseJoinInput("https://xn--bcher-kva.example")).toMatchObject({
      kind: "deployment",
      server: { origin: "https://xn--bcher-kva.example", host: "xn--bcher-kva.example" },
      derivedConvexUrl: null,
    });
  });

  it("rejects invalid input with typed ByocError", () => {
    expect(codeOf(() => parseJoinInput(""))).toBe("INVALID_ORIGIN");
    expect(codeOf(() => parseJoinInput("ftp://acme.example.com"))).toBe("INVALID_ORIGIN");
    expect(codeOf(() => parseJoinInput("http://acme.example.com"))).toBe("INVALID_ORIGIN");
    expect(codeOf(() => parseJoinInput("https://u:p@acme.example.com"))).toBe("INVALID_ORIGIN");
    expect(codeOf(() => parseJoinInput("https://acme.example.com/path"))).toBe("INVALID_ORIGIN");
    expect(codeOf(() => parseJoinInput("https://acme.example.com bad"))).toBe("INVALID_ORIGIN");
    expect(codeOf(() => parseJoinInput(`https://rumik.dev/join#acme-eng/7Q2K-M4`))).toBe(
      "INVALID_TOKEN",
    );
    expect(codeOf(() => parseJoinInput("https://rumik.dev/join?server=x"))).toBe(
      "INVALID_JOIN_LINK",
    );
  });
});

describe("buildByocEnvVars", () => {
  const base: ByocConfig = { authSecret: SECRET, siteUrl: "https://acme-eng.convex.site/" };

  it("builds the minimal payload with a normalized SITE_URL", () => {
    expect(buildByocEnvVars(base)).toEqual({
      BETTER_AUTH_SECRET: SECRET,
      SITE_URL: "https://acme-eng.convex.site",
    });
  });

  it("builds the Cloudflare, Resend and none email variants", () => {
    expect(
      buildByocEnvVars({
        ...base,
        email: { provider: "cloudflare", accountId: "acc", apiToken: "cf-token-1", from: "a@b.co" },
      }),
    ).toMatchObject({
      EMAIL_PROVIDER: "cloudflare",
      CF_ACCOUNT_ID: "acc",
      CF_EMAIL_API_TOKEN: "cf-token-1",
      MAIL_FROM: "a@b.co",
    });
    const resend = buildByocEnvVars({
      ...base,
      email: { provider: "resend", apiKey: "re_123456", from: "Rumik <a@b.co>" },
    });
    expect(resend).toMatchObject({ EMAIL_PROVIDER: "resend", RESEND_API_KEY: "re_123456" });
    expect(resend).not.toHaveProperty("CF_ACCOUNT_ID");
    expect(buildByocEnvVars({ ...base, email: { provider: "none" } }).EMAIL_PROVIDER).toBe("none");
  });

  it("adds Google OAuth only when both halves are present", () => {
    expect(
      buildByocEnvVars({ ...base, google: { clientId: "id.apps", clientSecret: "gsecret-1" } }),
    ).toMatchObject({ GOOGLE_CLIENT_ID: "id.apps", GOOGLE_CLIENT_SECRET: "gsecret-1" });
    expect(buildByocEnvVars({ ...base, google: {} })).not.toHaveProperty("GOOGLE_CLIENT_ID");
    expect(buildByocEnvVars({ ...base, google: { clientId: " ", clientSecret: "" } })).toEqual(
      buildByocEnvVars(base),
    );
  });

  it("fails closed on every missing or half-set required field, naming the field", () => {
    const cases: [ByocConfig | undefined, string][] = [
      [{ siteUrl: base.siteUrl }, "authSecret"],
      [{ authSecret: "  ", siteUrl: base.siteUrl }, "authSecret"],
      [{ authSecret: SECRET }, "siteUrl"],
      [{ ...base, email: { provider: "cloudflare" } as never }, "email.accountId"],
      [
        { ...base, email: { provider: "cloudflare", accountId: "a", apiToken: "t" } as never },
        "email.from",
      ],
      [{ ...base, email: { provider: "resend", from: "a@b.co" } as never }, "email.apiKey"],
      [{ ...base, google: { clientId: "id" } }, "google.clientSecret"],
      [{ ...base, google: { clientSecret: "secret-value" } }, "google.clientId"],
    ];
    for (const [config, field] of cases) {
      try {
        buildByocEnvVars(config as ByocConfig);
        expect.unreachable(`should reject ${field}`);
      } catch (error) {
        expect(error).toBeInstanceOf(ByocError);
        expect((error as ByocError).code).toBe("MISSING_FIELD");
        expect((error as ByocError).field).toBe(field);
      }
    }
    expect(codeOf(() => buildByocEnvVars(undefined as never))).toBe("INVALID_INPUT");
  });

  it("rejects weak secrets, bad origins, unknown providers and control characters", () => {
    for (const config of [
      { ...base, authSecret: "short" },
      { ...base, authSecret: "!".repeat(43) },
      { ...base, siteUrl: "http://evil.example" },
      { ...base, siteUrl: "https://acme.convex.site/path" },
      { ...base, email: { provider: "sendgrid" } as never },
      { ...base, email: { provider: "resend", apiKey: "re_1\nX=1", from: "a@b.co" } },
      { ...base, email: { provider: "resend", apiKey: "re_123456", from: "a@b.co\r\nBcc: x" } },
    ] as ByocConfig[]) {
      expect(codeOf(() => buildByocEnvVars(config))).toBe("INVALID_FIELD");
    }
  });

  it("never puts a secret value in an error message", () => {
    const secrets = ["super-secret-api-token-xyz", "client-secret-abc-123", SECRET] as [
      string,
      string,
      string,
    ];
    const attempts: ByocConfig[] = [
      { authSecret: SECRET, siteUrl: `https://${secrets[0]}@evil.example` },
      { authSecret: SECRET, siteUrl: "http://evil.example", google: { clientSecret: secrets[1] } },
      { ...base, google: { clientSecret: secrets[1] } },
      { ...base, email: { provider: "resend", apiKey: secrets[0], from: "" } },
      {
        ...base,
        email: { provider: "cloudflare", accountId: "", apiToken: secrets[0], from: "x" },
      },
      { authSecret: `${secrets[0]}\n`, siteUrl: base.siteUrl },
      { authSecret: secrets[0], siteUrl: base.siteUrl },
    ];
    for (const config of attempts) {
      try {
        buildByocEnvVars(config);
        expect.unreachable("should reject");
      } catch (error) {
        const shown = `${(error as Error).message} ${JSON.stringify(error)} ${String(error)}`;
        for (const secret of secrets) expect(shown).not.toContain(secret);
      }
    }
  });

  it("redactEnvVars hides exactly the secret values", () => {
    const vars = buildByocEnvVars({
      ...base,
      email: { provider: "resend", apiKey: "re_123456", from: "a@b.co" },
      google: { clientId: "id.apps", clientSecret: "gsecret-1" },
    });
    expect(redactEnvVars(vars)).toEqual({
      BETTER_AUTH_SECRET: "[REDACTED]",
      SITE_URL: "https://acme-eng.convex.site",
      EMAIL_PROVIDER: "resend",
      RESEND_API_KEY: "[REDACTED]",
      MAIL_FROM: "a@b.co",
      GOOGLE_CLIENT_ID: "id.apps",
      GOOGLE_CLIENT_SECRET: "[REDACTED]",
    });
  });
});

describe("redactSecrets", () => {
  it("replaces known secrets and authorization-shaped credentials", () => {
    expect(redactSecrets("bad token abc12345 here", ["abc12345"])).toBe(
      "bad token [REDACTED] here",
    );
    expect(redactSecrets("sent Bearer abc.def-123 ok", [])).toBe("sent Bearer [REDACTED] ok");
    expect(redactSecrets("key Convex prod:name|01abc rejected", [])).toBe(
      "key Convex [REDACTED] rejected",
    );
    expect(redactSecrets("a b", ["a"])).toBe("a b");
  });
});

describe("ConvexManagementClient", () => {
  const ACCESS = "convex-access-token-0123456789";
  const DEPLOY_KEY = "prod:acme-eng-123|0123456789abcdef0123456789abcdef";

  type Call = { url: string; init: Parameters<FetchPort>[1] };

  function mockFetch(reply: { status?: number; body?: unknown; text?: string } | (() => never)): {
    fetch: FetchPort;
    calls: Call[];
  } {
    const calls: Call[] = [];
    const fetch: FetchPort = async (url, init) => {
      calls.push({ url, init });
      if (typeof reply === "function") return reply();
      const status = reply.status ?? 200;
      const text = reply.text ?? (reply.body === undefined ? "" : JSON.stringify(reply.body));
      return { ok: status >= 200 && status < 300, status, text: async () => text };
    };
    return { fetch, calls };
  }

  const client = (fetch: FetchPort) => new ConvexManagementClient({ fetch, accessToken: ACCESS });

  it("requires an access token", () => {
    const { fetch } = mockFetch({});
    expect(codeOf(() => new ConvexManagementClient({ fetch, accessToken: " " }))).toBe(
      "MISSING_FIELD",
    );
  });

  it("listTeams calls GET /v1/teams with a bearer token and maps the teams", async () => {
    const { fetch, calls } = mockFetch({
      body: [
        { id: 7, name: "Acme", slug: "acme" },
        { id: "8", name: "Solo" },
      ],
    });
    await expect(client(fetch).listTeams()).resolves.toEqual([
      { id: "7", name: "Acme", slug: "acme" },
      { id: "8", name: "Solo" },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.convex.dev/v1/teams");
    expect(calls[0]!.init.method).toBe("GET");
    expect(calls[0]!.init.headers.authorization).toBe(`Bearer ${ACCESS}`);
    expect(calls[0]!.init.body).toBeUndefined();
  });

  it("listTeams rejects an unexpected shape", async () => {
    const { fetch } = mockFetch({ body: { nope: true } });
    await expect(client(fetch).listTeams()).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
  });

  it("createProject posts the project and returns a validated deployment", async () => {
    const { fetch, calls } = mockFetch({
      body: {
        projectId: 42,
        deploymentName: "happy-animal-123",
        deploymentUrl: "https://happy-animal-123.convex.cloud",
      },
    });
    await expect(
      client(fetch).createProject({
        teamId: "7",
        projectName: " rumik-prod ",
        deploymentType: "prod",
      }),
    ).resolves.toEqual({
      projectId: "42",
      deploymentName: "happy-animal-123",
      deploymentUrl: "https://happy-animal-123.convex.cloud",
    });
    expect(calls[0]!.url).toBe("https://api.convex.dev/v1/teams/7/create_project");
    expect(calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(calls[0]!.init.body!)).toEqual({
      projectName: "rumik-prod",
      deploymentType: "prod",
    });
  });

  it("createProject validates its input before any request and distrusts the returned URL", async () => {
    const { fetch, calls } = mockFetch({
      body: { projectId: 1, deploymentName: "x", deploymentUrl: "http://evil.example" },
    });
    const c = client(fetch);
    await expect(
      c.createProject({ teamId: "../x", projectName: "p", deploymentType: "prod" }),
    ).rejects.toMatchObject({ code: "INVALID_FIELD", field: "teamId" });
    await expect(
      c.createProject({ teamId: "7", projectName: "", deploymentType: "prod" }),
    ).rejects.toMatchObject({ field: "projectName" });
    await expect(
      c.createProject({ teamId: "7", projectName: "p", deploymentType: "staging" as never }),
    ).rejects.toMatchObject({ field: "deploymentType" });
    expect(calls).toHaveLength(0);
    await expect(
      c.createProject({ teamId: "7", projectName: "p", deploymentType: "dev" }),
    ).rejects.toMatchObject({ code: "INVALID_ORIGIN" });
  });

  it("updateEnvironmentVariables posts the changes to the deployment API", async () => {
    const { fetch, calls } = mockFetch({ status: 200 });
    const envVars = { BETTER_AUTH_SECRET: SECRET, SITE_URL: "https://acme-eng.convex.site" };
    await expect(
      client(fetch).updateEnvironmentVariables({
        deploymentUrl: "https://happy-animal-123.convex.cloud/",
        authHeader: deployKeyAuthHeader(DEPLOY_KEY),
        envVars,
      }),
    ).resolves.toEqual({ updated: ["BETTER_AUTH_SECRET", "SITE_URL"] });
    expect(calls[0]!.url).toBe(
      "https://happy-animal-123.convex.cloud/api/v1/update_environment_variables",
    );
    expect(calls[0]!.init.headers.authorization).toBe(`Convex ${DEPLOY_KEY}`);
    expect(JSON.parse(calls[0]!.init.body!)).toEqual({
      changes: [
        { name: "BETTER_AUTH_SECRET", value: SECRET },
        { name: "SITE_URL", value: "https://acme-eng.convex.site" },
      ],
    });
  });

  it("updateEnvironmentVariables refuses an unsafe target or payload before sending anything", async () => {
    const { fetch, calls } = mockFetch({ status: 200 });
    const c = client(fetch);
    const ok = {
      deploymentUrl: "https://happy-animal-123.convex.cloud",
      authHeader: bearerAuthHeader(ACCESS),
      envVars: { SITE_URL: "https://acme.convex.site" },
    };
    await expect(
      c.updateEnvironmentVariables({ ...ok, deploymentUrl: "http://evil.example" }),
    ).rejects.toMatchObject({ code: "INVALID_ORIGIN" });
    await expect(
      c.updateEnvironmentVariables({ ...ok, deploymentUrl: "https://u:p@x.example.com" }),
    ).rejects.toMatchObject({ code: "INVALID_ORIGIN" });
    await expect(
      c.updateEnvironmentVariables({ ...ok, authHeader: "Bearer x\r\nX: y" }),
    ).rejects.toMatchObject({ field: "authHeader" });
    await expect(c.updateEnvironmentVariables({ ...ok, envVars: {} })).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    await expect(
      c.updateEnvironmentVariables({ ...ok, envVars: { "BAD NAME": "x" } }),
    ).rejects.toMatchObject({ field: "envVars" });
    expect(calls).toHaveLength(0);
  });

  it("an HTTP error carries the status and a redacted detail, never a token or value", async () => {
    const envVars = { BETTER_AUTH_SECRET: SECRET, SITE_URL: "https://acme.convex.site" };
    const { fetch } = mockFetch({
      status: 401,
      body: {
        code: "Unauthorized",
        message: `bad header Convex ${DEPLOY_KEY} and secret ${SECRET} and token ${ACCESS}`,
      },
    });
    let thrown: unknown;
    try {
      await client(fetch).updateEnvironmentVariables({
        deploymentUrl: "https://happy-animal-123.convex.cloud",
        authHeader: deployKeyAuthHeader(DEPLOY_KEY),
        envVars,
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ByocError);
    const error = thrown as ByocError;
    expect(error.code).toBe("HTTP_ERROR");
    expect(error.status).toBe(401);
    const shown = `${error.message} ${JSON.stringify(error)} ${error.stack ?? ""}`;
    for (const secret of [DEPLOY_KEY, SECRET, ACCESS]) expect(shown).not.toContain(secret);
    expect(error.message).toContain("[REDACTED]");
  });

  it("redacts a secret before cutting the detail, so one straddling the cut leaves no prefix", async () => {
    const message = `${"x".repeat(190)}${ACCESS}${"y".repeat(50)}`; // ACCESS spans index 200
    const { fetch } = mockFetch({ status: 500, body: { message } });
    const error = await caught(client(fetch).listTeams());
    expect(error.message).not.toContain(ACCESS.slice(0, 8));
    expect(error.message).not.toContain("convex-");
    expect(error.message).toContain("[REDACTED]");
  });

  it("redacts the bare credential when an error body echoes it without the scheme", async () => {
    const { fetch } = mockFetch({
      status: 500,
      body: { message: `invalid key ${DEPLOY_KEY} for deployment` },
    });
    let thrown: unknown;
    try {
      await client(fetch).updateEnvironmentVariables({
        deploymentUrl: "https://happy-animal-123.convex.cloud",
        authHeader: deployKeyAuthHeader(DEPLOY_KEY),
        envVars: { SITE_URL: "https://acme.convex.site" },
      });
    } catch (error) {
      thrown = error;
    }
    const error = thrown as ByocError;
    expect(error.status).toBe(500);
    expect(error.message).not.toContain(DEPLOY_KEY);
    expect(error.message).not.toContain("0123456789abcdef");
    expect(error.message).toContain("[REDACTED]");
  });

  it("does not echo a non-JSON error body", async () => {
    const { fetch } = mockFetch({ status: 502, text: `<html>proxy saw ${ACCESS}</html>` });
    const error = await caught(client(fetch).listTeams());
    expect(error.message).toBe("Convex responded with status 502.");
  });

  it("wraps a network failure without leaking the cause", async () => {
    const { fetch } = mockFetch(() => {
      throw new Error(`connect failed for Authorization: Bearer ${ACCESS}`);
    });
    const error = await caught(client(fetch).listTeams());
    expect(error).toBeInstanceOf(ByocError);
    expect(error.code).toBe("NETWORK");
    expect(`${error.message} ${JSON.stringify(error)}`).not.toContain(ACCESS);
    expect((error as { cause?: unknown }).cause).toBeUndefined();
  });

  it("times out a hung request", async () => {
    const hang: FetchPort = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
        );
      });
    const c = new ConvexManagementClient({ fetch: hang, accessToken: ACCESS, timeoutMs: 10 });
    await expect(c.listTeams()).rejects.toMatchObject({
      code: "NETWORK",
      message: "The request to Convex timed out.",
    });
  });
});
