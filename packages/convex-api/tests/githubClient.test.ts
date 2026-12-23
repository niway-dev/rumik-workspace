import { describe, expect, it } from "vitest";
import { isManifestCode } from "../convex/lib/githubClient";
import {
  GitHubApiError,
  RETRY_BACKOFF_MS,
  TOKEN_EXPIRY_BUFFER_MS,
  classifyGitHubError,
  createGitHubClient,
  nextLink,
  retryDelayMs,
  type InstallationTokenStore,
} from "../convex/lib/githubClient";
import {
  base64ToBytes,
  bytesToBase64,
  decryptField,
  encryptField,
  type GitHubAppCredentials,
} from "../convex/lib/githubCrypto";

const NOW = 1_800_000_000_000;
const SECRETS = { auth: "auth-secret" };

async function makeCredentials() {
  const pair = await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
    },
    true,
    ["sign", "verify"],
  );
  const der = new Uint8Array(await crypto.subtle.exportKey("pkcs8", pair.privateKey));
  const credentials: GitHubAppCredentials = {
    source: "env",
    appId: "123",
    slug: "rumik-dev",
    privateKeyPem: `-----BEGIN PRIVATE KEY-----\n${bytesToBase64(der)}\n-----END PRIVATE KEY-----`,
    webhookSecret: "w",
    clientId: "c",
    clientSecret: "s",
  };
  return { credentials, publicKey: pair.publicKey };
}

type Call = { url: string; method: string; authorization: string };
type Reply = { status?: number; body?: unknown; headers?: Record<string, string> };

/** A `fetch` that answers from a queue and records each call; an empty queue is a failing test. */
function stubFetch(replies: Reply[]) {
  const calls: Call[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      authorization: headers.get("authorization") ?? "",
    });
    const reply = replies.shift();
    if (reply === undefined) throw new Error(`unexpected fetch ${String(input)}`);
    return new Response(JSON.stringify(reply.body ?? {}), {
      status: reply.status ?? 200,
      headers: reply.headers,
    });
  }) as typeof fetch;
  return { impl, calls };
}

function memoryStore(initial?: Record<string, { encryptedToken: string; expiresAt: number }>) {
  const rows = new Map(Object.entries(initial ?? {}));
  const store: InstallationTokenStore = {
    get: async (id) => rows.get(id) ?? null,
    put: async (id, value) => void rows.set(id, value),
  };
  return { store, rows };
}

describe("installation token cache", () => {
  it("mints with the App JWT, stores the token encrypted and expiring 5 minutes early", async () => {
    const { credentials, publicKey } = await makeCredentials();
    const { impl, calls } = stubFetch([
      {
        status: 201,
        body: { token: "ghs_live", expires_at: new Date(NOW + 3_600_000).toISOString() },
      },
    ]);
    const { store, rows } = memoryStore();
    const client = createGitHubClient({
      credentials,
      secrets: SECRETS,
      tokenStore: store,
      fetchImpl: impl,
      now: () => NOW,
    });

    expect(await client.installationToken("555")).toBe("ghs_live");

    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: "https://api.github.com/app/installations/555/access_tokens",
    });
    // The bearer is a JWT signed by the App's key.
    const jwt = calls[0]!.authorization.replace("Bearer ", "");
    const [h, p, sig] = jwt.split(".") as [string, string, string];
    const b64 = (v: string) => v.replace(/-/g, "+").replace(/_/g, "/");
    expect(
      await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        publicKey,
        base64ToBytes(b64(sig)),
        new TextEncoder().encode(`${h}.${p}`),
      ),
    ).toBe(true);
    // Stored encrypted (never the plaintext), expiring 5 minutes before GitHub does.
    const row = rows.get("555")!;
    expect(row.encryptedToken).not.toContain("ghs_live");
    expect(await decryptField(SECRETS, "installToken", row.encryptedToken)).toBe("ghs_live");
    expect(row.expiresAt).toBe(NOW + 3_600_000 - TOKEN_EXPIRY_BUFFER_MS);
  });

  it("reuses a valid cached token without calling GitHub", async () => {
    const { credentials } = await makeCredentials();
    const { impl, calls } = stubFetch([]);
    const { store } = memoryStore({
      "555": {
        encryptedToken: await encryptField(SECRETS, "installToken", "ghs_cached"),
        expiresAt: NOW + 1,
      },
    });
    const client = createGitHubClient({
      credentials,
      secrets: SECRETS,
      tokenStore: store,
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(await client.installationToken("555")).toBe("ghs_cached");
    expect(calls).toEqual([]);
  });

  it("mints again when the cached token expired or no longer decrypts", async () => {
    const { credentials } = await makeCredentials();
    for (const cached of [
      { encryptedToken: await encryptField(SECRETS, "installToken", "old"), expiresAt: NOW },
      { encryptedToken: "v1:auth:AAAA:AAAA", expiresAt: NOW + 10_000 },
    ]) {
      const { impl, calls } = stubFetch([
        {
          status: 201,
          body: { token: "ghs_new", expires_at: new Date(NOW + 3_600_000).toISOString() },
        },
      ]);
      const { store } = memoryStore({ "555": cached });
      const client = createGitHubClient({
        credentials,
        secrets: SECRETS,
        tokenStore: store,
        fetchImpl: impl,
        now: () => NOW,
      });
      expect(await client.installationToken("555")).toBe("ghs_new");
      expect(calls).toHaveLength(1);
    }
  });
});

describe("installation reads", () => {
  it("reads the installation with the App JWT", async () => {
    const { credentials } = await makeCredentials();
    const installation = {
      id: 555,
      account: { login: "niway-dev", type: "Organization" },
      suspended_at: null,
    };
    const { impl, calls } = stubFetch([{ body: installation }]);
    const client = createGitHubClient({
      credentials,
      secrets: SECRETS,
      tokenStore: memoryStore().store,
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(await client.getInstallation("555")).toEqual(installation);
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: "https://api.github.com/app/installations/555",
    });
    expect(calls[0]!.authorization.split(".")).toHaveLength(3);
  });

  it("lists repositories through Link pages with the installation token", async () => {
    const { credentials } = await makeCredentials();
    const repo = (id: number) => ({
      id,
      full_name: `o/r${id}`,
      default_branch: "main",
      private: id % 2 === 0,
    });
    const { impl, calls } = stubFetch([
      {
        status: 201,
        body: { token: "ghs_t", expires_at: new Date(NOW + 3_600_000).toISOString() },
      },
      {
        body: { repositories: [repo(1), repo(2)] },
        headers: {
          link: '<https://api.github.com/installation/repositories?per_page=100&page=2>; rel="next"',
        },
      },
      { body: { repositories: [repo(3)] } },
    ]);
    const client = createGitHubClient({
      credentials,
      secrets: SECRETS,
      tokenStore: memoryStore().store,
      fetchImpl: impl,
      now: () => NOW,
    });
    const { repos, truncated } = await client.listInstallationRepositories("555");
    expect(repos.map((r) => r.id)).toEqual([1, 2, 3]);
    expect(truncated).toBe(false);
    expect(calls.slice(1).map((c) => c.url)).toEqual([
      "https://api.github.com/installation/repositories?per_page=100",
      "https://api.github.com/installation/repositories?per_page=100&page=2",
    ]);
    expect(calls[1]!.authorization).toBe("Bearer ghs_t");
  });

  it("stops after 10 pages", async () => {
    const { credentials } = await makeCredentials();
    const page = {
      body: { repositories: [] },
      headers: { link: '<https://api.github.com/installation/repositories?page=9>; rel="next"' },
    };
    const { impl, calls } = stubFetch([
      { status: 201, body: { token: "t", expires_at: new Date(NOW + 3_600_000).toISOString() } },
      ...Array.from({ length: 12 }, () => page),
    ]);
    const client = createGitHubClient({
      credentials,
      secrets: SECRETS,
      tokenStore: memoryStore().store,
      fetchImpl: impl,
      now: () => NOW,
    });
    const result = await client.listInstallationRepositories("555");
    expect(result.repos).toEqual([]);
    expect(result.truncated).toBe(true);
    expect(calls.length - 1).toBe(10);
  });

  it("tracks rate-limit remaining per installation and ignores App-JWT calls", async () => {
    const { credentials } = await makeCredentials();
    const { impl } = stubFetch([
      { body: { repositories: [] }, headers: { "x-ratelimit-remaining": "42" } },
      { body: { repositories: [] }, headers: { "x-ratelimit-remaining": "7" } },
      { body: [], headers: { "x-ratelimit-remaining": "0" } },
    ]);
    const client = createGitHubClient({
      credentials,
      secrets: SECRETS,
      tokenStore: memoryStore({
        "555": {
          encryptedToken: await encryptField(SECRETS, "installToken", "ghs_555"),
          expiresAt: NOW + 1,
        },
        "666": {
          encryptedToken: await encryptField(SECRETS, "installToken", "ghs_666"),
          expiresAt: NOW + 1,
        },
      }).store,
      fetchImpl: impl,
      now: () => NOW,
    });
    expect(client.rateLimitRemaining("555")).toBeNull();
    await client.listInstallationRepositories("555");
    await client.listInstallationRepositories("666");
    await client.listHookDeliveries();
    expect(client.rateLimitRemaining("555")).toBe(42);
    expect(client.rateLimitRemaining("666")).toBe(7);
    expect(client.rateLimitRemaining()).toBeNull();
  });

  it("refuses an installation id that is not a decimal integer, before any request", async () => {
    const { credentials } = await makeCredentials();
    const { impl, calls } = stubFetch([]);
    const client = createGitHubClient({
      credentials,
      secrets: SECRETS,
      tokenStore: memoryStore().store,
      fetchImpl: impl,
      now: () => NOW,
    });
    for (const id of ["..", ".", "1/../..", "12a", ""]) {
      await expect(client.installationToken(id)).rejects.toThrow(/installation id/);
      await expect(client.getInstallation(id)).rejects.toThrow(/installation id/);
    }
    expect(calls).toEqual([]);
  });

  it("never follows a Link to another host with the token", async () => {
    const { credentials } = await makeCredentials();
    const { impl, calls } = stubFetch([
      { status: 201, body: { token: "t", expires_at: new Date(NOW + 3_600_000).toISOString() } },
      { body: { repositories: [] }, headers: { link: '<https://evil.example/steal>; rel="next"' } },
    ]);
    const client = createGitHubClient({
      credentials,
      secrets: SECRETS,
      tokenStore: memoryStore().store,
      fetchImpl: impl,
      now: () => NOW,
    });
    await expect(client.listInstallationRepositories("555")).rejects.toThrow(/non-GitHub/);
    expect(calls.every((c) => c.url.startsWith("https://api.github.com/"))).toBe(true);
  });

  it("turns a failure into a GitHubApiError carrying the rate-limit headers", async () => {
    const { credentials } = await makeCredentials();
    const { impl } = stubFetch([
      { status: 403, headers: { "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1800000100" } },
    ]);
    const client = createGitHubClient({
      credentials,
      secrets: SECRETS,
      tokenStore: memoryStore().store,
      fetchImpl: impl,
      now: () => NOW,
    });
    await expect(client.getInstallation("1")).rejects.toMatchObject({
      status: 403,
      rateLimitRemaining: "0",
      rateLimitResetMs: 1_800_000_100_000,
    });
  });

  it("sanitizes a JSON API message and never throws on a non-JSON or HTML error body", async () => {
    const { credentials } = await makeCredentials();
    const clientWith = (body: string, status: number, headers: Record<string, string> = {}) =>
      createGitHubClient({
        credentials,
        secrets: SECRETS,
        tokenStore: memoryStore().store,
        fetchImpl: (async () => new Response(body, { status, headers })) as typeof fetch,
        now: () => NOW,
      });

    const json = clientWith(
      JSON.stringify({
        message: `You have exceeded a secondary rate limit.\n\t${"x".repeat(300)}`,
      }),
      403,
      { "content-type": "application/json" },
    );
    const error = await json.getInstallation("1").catch((err: unknown) => err);
    expect(error).toMatchObject({ status: 403 });
    const message = (error as { apiMessage?: string }).apiMessage;
    expect(message).toMatch(/^You have exceeded a secondary rate limit\. x+$/);
    expect(message!.length).toBeLessThanOrEqual(200);
    expect(
      [...message!].some((char) => {
        const code = char.charCodeAt(0);
        return code < 0x20 || code === 0x7f;
      }),
    ).toBe(false);

    const html = clientWith("<html>Bad Gateway</html>", 502, { "content-type": "text/html" });
    await expect(html.getInstallation("1")).rejects.toMatchObject({
      status: 502,
      apiMessage: null,
    });

    const dated = clientWith(JSON.stringify({ message: "secondary rate limit" }), 403, {
      "retry-after": new Date(NOW + 90_000).toUTCString(),
    });
    await expect(dated.getInstallation("1")).rejects.toMatchObject({ retryAfterMs: 90_000 });
  });

  it("reads 64-bit hook delivery ids exactly as strings and validates them", async () => {
    const { credentials } = await makeCredentials();
    const clientWith = (body: string) =>
      createGitHubClient({
        credentials,
        secrets: SECRETS,
        tokenStore: memoryStore().store,
        fetchImpl: (async () =>
          new Response(body, {
            status: 200,
            headers: { "content-type": "application/json" },
          })) as typeof fetch,
        now: () => NOW,
      });

    const parsed = await clientWith(
      `[{"id": 9007199254740993, "guid": "\\"id\\":42", "delivered_at": "2026-12-16T12:00:00Z", "redelivery": false, "status_code": 502, "event": "push"}]`,
    ).listHookDeliveries();
    expect(parsed.deliveries).toEqual([
      {
        id: "9007199254740993",
        guid: '"id":42',
        delivered_at: "2026-12-16T12:00:00Z",
        redelivery: false,
        status_code: 502,
        event: "push",
      },
    ]);

    const calls: string[] = [];
    const redeliver = createGitHubClient({
      credentials,
      secrets: SECRETS,
      tokenStore: memoryStore().store,
      fetchImpl: (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return new Response(JSON.stringify({}), { status: 202 });
      }) as typeof fetch,
      now: () => NOW,
    });
    await redeliver.redeliverHookDelivery("9007199254740993");
    expect(calls).toEqual(["https://api.github.com/app/hook/deliveries/9007199254740993/attempts"]);

    await expect(
      clientWith(
        `[{"id": "abc", "guid": "g", "delivered_at": "2026-12-16T12:00:00Z", "redelivery": false, "status_code": 502, "event": "push"}]`,
      ).listHookDeliveries(),
    ).rejects.toThrow(/delivery id/i);
  });
});

describe("failure classification", () => {
  const api = (
    status: number,
    extra: { remaining?: string; resetMs?: number; retryAfterMs?: number } = {},
  ) =>
    new GitHubApiError(
      status,
      "/x",
      extra.remaining ?? null,
      extra.resetMs ?? null,
      extra.retryAfterMs ?? null,
    );

  it("404 is terminal; 401 and a plain 403 degrade the installation", () => {
    expect(classifyGitHubError(api(404), NOW)).toMatchObject({ kind: "terminal" });
    expect(classifyGitHubError(api(401), NOW)).toMatchObject({ kind: "degraded" });
    expect(classifyGitHubError(api(403), NOW)).toMatchObject({ kind: "degraded" });
    expect(classifyGitHubError(api(403, { remaining: "42" }), NOW)).toMatchObject({
      kind: "degraded",
    });
  });

  it("a 403 with Retry-After is a secondary rate limit, not a degraded installation", () => {
    expect(classifyGitHubError(api(403, { remaining: "42", retryAfterMs: 60_000 }), NOW)).toEqual({
      kind: "rate_limited",
      retryAtMs: NOW + 60_000,
    });
  });

  it("a secondary-limit 403 without Retry-After waits 60 seconds and ignores the primary reset", () => {
    const secondary = new GitHubApiError(
      403,
      "/x",
      "42",
      NOW + 3_600_000,
      null,
      "You have exceeded a secondary rate limit. Please wait a few minutes.",
    );
    expect(classifyGitHubError(secondary, NOW)).toEqual({
      kind: "rate_limited",
      retryAtMs: NOW + 60_000,
    });
    const abuse = new GitHubApiError(
      403,
      "/x",
      null,
      NOW + 1_000,
      null,
      "You have triggered an abuse detection mechanism.",
    );
    expect(classifyGitHubError(abuse, NOW)).toEqual({
      kind: "rate_limited",
      retryAtMs: NOW + 60_000,
    });
    const plain = new GitHubApiError(
      403,
      "/x",
      "42",
      NOW + 1_000,
      null,
      "Resource not accessible by integration",
    );
    expect(classifyGitHubError(plain, NOW)).toEqual({
      kind: "degraded",
      reason: "GitHub answered 403",
    });
  });

  it("429 and an exhausted 403 retry 5 seconds after the reset, capped at one hour", () => {
    const reset = NOW + 120_000;
    expect(classifyGitHubError(api(403, { remaining: "0", resetMs: reset }), NOW)).toEqual({
      kind: "rate_limited",
      retryAtMs: reset + 5_000,
    });
    expect(classifyGitHubError(api(429, { resetMs: NOW + 99 * 3_600_000 }), NOW)).toEqual({
      kind: "rate_limited",
      retryAtMs: NOW + 3_600_000,
    });
    expect(classifyGitHubError(api(429, { retryAfterMs: 30_000 }), NOW)).toEqual({
      kind: "rate_limited",
      retryAtMs: NOW + 30_000,
    });
  });

  it("a 5xx or a network error retries with the backoff, five times at most", () => {
    expect(classifyGitHubError(api(502), NOW)).toMatchObject({ kind: "retryable" });
    expect(classifyGitHubError(new TypeError("fetch failed"), NOW)).toMatchObject({
      kind: "retryable",
    });
    expect(RETRY_BACKOFF_MS).toEqual([30_000, 120_000, 600_000, 1_800_000, 7_200_000]);
    expect([1, 2, 3, 4, 5, 6].map(retryDelayMs)).toEqual([...RETRY_BACKOFF_MS, null]);
  });

  it("reads the next page out of a Link header", () => {
    expect(nextLink(null)).toBeNull();
    expect(nextLink('<https://a/1>; rel="prev", <https://a/3>; rel="next"')).toBe("https://a/3");
    expect(nextLink('<https://a/1>; rel="prev"')).toBeNull();
  });
});

describe("isManifestCode", () => {
  it("accepts a code alphabet and refuses dot segments that would climb the URL path", () => {
    expect(isManifestCode("a1B2_c-d.e")).toBe(true);
    for (const code of ["", ".", "..", "a/b", "a b", "x".repeat(201)]) {
      expect(isManifestCode(code)).toBe(false);
    }
  });
});
