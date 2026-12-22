import { describe, expect, it } from "vitest";
import {
  ByocError,
  createIdentityCache,
  fetchDeploymentIdentity,
  IDENTITY_CACHE_MAX_AGE_MS,
  validateDeploymentIdentity,
  type FetchPort,
  type IdentityCacheStorage,
} from "../index";

const SITE = "https://happy-otter-123.convex.site";

function errorCodeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof ByocError ? error.code : `not a ByocError: ${String(error)}`;
  }
  return undefined;
}

const validRaw = {
  name: "  Acme Workspace  ",
  logoUrl: "/brand/logo.png",
  mode: "self-hosted",
  authMethods: ["password", "google", "password"],
  signup: "invite-only",
  webUrl: "https://rumik.acme.com/",
  convexUrl: "https://acme-eng.convex.cloud",
};

describe("validateDeploymentIdentity", () => {
  it("validates, trims and normalizes a complete identity", () => {
    expect(validateDeploymentIdentity(validRaw, SITE)).toEqual({
      name: "Acme Workspace",
      logoUrl: `${SITE}/brand/logo.png`,
      mode: "self-hosted",
      authMethods: ["password", "google"],
      signup: "invite-only",
      webUrl: "https://rumik.acme.com",
      convexUrl: "https://acme-eng.convex.cloud",
    });
  });

  it("accepts the minimal document without optional fields", () => {
    expect(
      validateDeploymentIdentity(
        { name: "Acme", logoUrl: null, mode: "cloud", authMethods: ["password"], signup: "open" },
        SITE,
      ),
    ).toEqual({
      name: "Acme",
      logoUrl: null,
      mode: "cloud",
      authMethods: ["password"],
      signup: "open",
    });
  });

  it("turns a cross-origin or malformed logoUrl into null instead of failing", () => {
    for (const logoUrl of [
      "https://tracker.example/pixel.png",
      "//tracker.example/pixel.png",
      "javascript:alert(1)",
      "https://user@happy-otter-123.convex.site/logo.png",
      "/brand/\nlogo.png",
      "",
    ]) {
      expect(
        validateDeploymentIdentity({ ...validRaw, logoUrl }, SITE).logoUrl,
        logoUrl,
      ).toBeNull();
    }
  });

  it("rejects malformed names, modes, authMethods, signup and optional origins", () => {
    const cases: Record<string, unknown>[] = [
      {},
      { ...validRaw, name: "" },
      { ...validRaw, name: "   " },
      { ...validRaw, name: "a".repeat(81) },
      { ...validRaw, name: "Acme\u0000" },
      { ...validRaw, name: "Acme\nWorkspace" },
      { ...validRaw, mode: "trial" },
      { ...validRaw, authMethods: [] },
      { ...validRaw, authMethods: "password" },
      { ...validRaw, authMethods: ["password", "sso"] },
      { ...validRaw, signup: "closed" },
      { ...validRaw, logoUrl: 42 },
      { ...validRaw, logoUrl: undefined },
      { ...validRaw, webUrl: "http://evil.example" },
      { ...validRaw, webUrl: "https://u:p@rumik.acme.com" },
      { ...validRaw, webUrl: "https://rumik.acme.com/path" },
      { ...validRaw, webUrl: null },
      { ...validRaw, convexUrl: "not a url" },
      { ...validRaw, convexUrl: null },
    ];
    for (const raw of cases) {
      expect(
        errorCodeOf(() => validateDeploymentIdentity(raw, SITE)),
        JSON.stringify(raw),
      ).toBe("INVALID_RESPONSE");
    }
    for (const raw of [null, undefined, [], "text", 7]) {
      expect(errorCodeOf(() => validateDeploymentIdentity(raw, SITE))).toBe("INVALID_RESPONSE");
    }
  });
});

type FakeReply = {
  status?: number;
  contentType?: string | null;
  text?: string;
  chunks?: Uint8Array[];
  omitHeaders?: boolean;
  throwOnRead?: Error;
};

function streamOf(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

function fakeFetch(
  reply: FakeReply | (() => never) | ((init: Parameters<FetchPort>[1]) => Promise<never>),
) {
  const calls: { url: string; init: Parameters<FetchPort>[1] }[] = [];
  const fetchImpl: FetchPort = async (url, init) => {
    calls.push({ url, init });
    if (typeof reply === "function") return reply(init);
    const status = reply.status ?? 200;
    const contentType = reply.contentType === undefined ? "application/json" : reply.contentType;
    const text = reply.text ?? JSON.stringify(validRaw);
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: reply.omitHeaders
        ? undefined
        : {
            get: (name: string) => (name.toLowerCase() === "content-type" ? contentType : null),
          },
      body: reply.chunks === undefined ? null : streamOf(reply.chunks),
      text: async () => {
        if (reply.throwOnRead) throw reply.throwOnRead;
        return text;
      },
    };
  };
  return { fetchImpl, calls };
}

describe("fetchDeploymentIdentity", () => {
  it("requests rumik.json without credentials and returns the validated identity", async () => {
    const { fetchImpl, calls } = fakeFetch({});
    const before = Date.now();
    const result = await fetchDeploymentIdentity(`${SITE}/`, { fetchImpl });
    expect(result).toMatchObject({
      ok: true,
      identity: {
        name: "Acme Workspace",
        mode: "self-hosted",
        authMethods: ["password", "google"],
        signup: "invite-only",
      },
    });
    expect(result.ok && result.fetchedAt).toBeGreaterThanOrEqual(before);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${SITE}/.well-known/rumik.json`);
    expect(calls[0]!.init).toMatchObject({
      method: "GET",
      credentials: "omit",
      redirect: "error",
      headers: { accept: "application/json" },
    });
    expect(calls[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it("accepts a JSON content-type with parameters and an uppercase type", async () => {
    const { fetchImpl } = fakeFetch({ contentType: "Application/JSON; charset=utf-8" });
    await expect(fetchDeploymentIdentity(SITE, { fetchImpl })).resolves.toMatchObject({ ok: true });
  });

  it("sanitizes a cross-origin logoUrl out of a fetched identity", async () => {
    const reply = fakeFetch({
      text: JSON.stringify({ ...validRaw, logoUrl: "https://tracker.example/pixel.png" }),
    });
    const result = await fetchDeploymentIdentity(SITE, { fetchImpl: reply.fetchImpl });
    expect(result).toMatchObject({ ok: true, identity: { logoUrl: null } });
  });

  it("classifies non-Rumik responses as not-a-rumik-workspace", async () => {
    const cases: { name: string; reply: FakeReply }[] = [
      { name: "404", reply: { status: 404, text: "missing" } },
      { name: "500", reply: { status: 500, text: "error" } },
      { name: "201", reply: { status: 201 } },
      { name: "302", reply: { status: 302 } },
      { name: "HTML 200", reply: { contentType: "text/html", text: "<html>ok</html>" } },
      { name: "missing headers", reply: { omitHeaders: true } },
      { name: "invalid JSON", reply: { text: "{not json" } },
      { name: "wrong schema", reply: { text: JSON.stringify({ ...validRaw, mode: "trial" }) } },
    ];
    for (const { name, reply } of cases) {
      const { fetchImpl } = fakeFetch(reply);
      const result = await fetchDeploymentIdentity(SITE, { fetchImpl });
      expect(result, name).toMatchObject({ ok: false, reason: "not-a-rumik-workspace" });
      expect(result.ok ? "" : result.detail, name).not.toBe("");
    }
  });

  it("stops reading an oversized streamed body at its byte cap", async () => {
    const chunks = [
      new Uint8Array(8).fill(32),
      new Uint8Array(8).fill(32),
      new Uint8Array(8).fill(32),
    ];
    const { fetchImpl } = fakeFetch({ chunks });
    const result = await fetchDeploymentIdentity(SITE, { fetchImpl, maxBytes: 16 });
    expect(result).toMatchObject({ ok: false, reason: "not-a-rumik-workspace" });
    const textReply = fakeFetch({ text: JSON.stringify(validRaw) });
    await expect(
      fetchDeploymentIdentity(SITE, { fetchImpl: textReply.fetchImpl, maxBytes: 10 }),
    ).resolves.toMatchObject({ ok: false, reason: "not-a-rumik-workspace" });
  });

  it("enforces the 16 KiB default cap and accepts a body at the cap", async () => {
    const padded = JSON.stringify(validRaw);
    const exact = padded + " ".repeat(16_384 - padded.length);
    expect(new TextEncoder().encode(exact).byteLength).toBe(16_384);
    const atCap = fakeFetch({ chunks: [new TextEncoder().encode(exact)] });
    await expect(
      fetchDeploymentIdentity(SITE, { fetchImpl: atCap.fetchImpl }),
    ).resolves.toMatchObject({ ok: true });
    const over = fakeFetch({ chunks: [new TextEncoder().encode(exact), new Uint8Array([32])] });
    await expect(
      fetchDeploymentIdentity(SITE, { fetchImpl: over.fetchImpl }),
    ).resolves.toMatchObject({ ok: false, reason: "not-a-rumik-workspace" });
  });

  it("classifies a redirect rejection as not-a-rumik-workspace", async () => {
    const direct = fakeFetch(() => {
      throw new TypeError("unexpected redirect");
    });
    await expect(
      fetchDeploymentIdentity(SITE, { fetchImpl: direct.fetchImpl }),
    ).resolves.toMatchObject({ ok: false, reason: "not-a-rumik-workspace" });

    const nested = fakeFetch(() => {
      throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
    });
    await expect(
      fetchDeploymentIdentity(SITE, { fetchImpl: nested.fetchImpl }),
    ).resolves.toMatchObject({ ok: false, reason: "not-a-rumik-workspace" });
  });

  it("classifies a network failure or aborted read as unreachable without throwing", async () => {
    const { fetchImpl } = fakeFetch(() => {
      throw new TypeError("Failed to fetch");
    });
    await expect(fetchDeploymentIdentity(SITE, { fetchImpl })).resolves.toMatchObject({
      ok: false,
      reason: "unreachable",
    });
    const aborted = new Error("aborted");
    aborted.name = "AbortError";
    const readError = fakeFetch({ throwOnRead: aborted });
    await expect(
      fetchDeploymentIdentity(SITE, { fetchImpl: readError.fetchImpl }),
    ).resolves.toMatchObject({ ok: false, reason: "unreachable" });
  });

  it("times out a hung request even when the port ignores the abort signal", async () => {
    const signalAware = fakeFetch(
      (init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
          );
        }),
    );
    await expect(
      fetchDeploymentIdentity(SITE, { fetchImpl: signalAware.fetchImpl, timeoutMs: 10 }),
    ).resolves.toMatchObject({ ok: false, reason: "unreachable" });
    const ignoresSignal = fakeFetch(() => new Promise<never>(() => undefined));
    await expect(
      fetchDeploymentIdentity(SITE, { fetchImpl: ignoresSignal.fetchImpl, timeoutMs: 10 }),
    ).resolves.toMatchObject({ ok: false, reason: "unreachable" });
  });

  it("rejects an invalid site origin as not-a-rumik-workspace", async () => {
    const { fetchImpl, calls } = fakeFetch({});
    await expect(
      fetchDeploymentIdentity("http://evil.example", { fetchImpl }),
    ).resolves.toMatchObject({ ok: false, reason: "not-a-rumik-workspace" });
    expect(calls).toHaveLength(0);
  });
});

function memoryStorage(): IdentityCacheStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

describe("createIdentityCache", () => {
  const identity = validateDeploymentIdentity({ ...validRaw, logoUrl: null }, SITE);

  it("keys cached identities by normalized site origin", () => {
    const storage = memoryStorage();
    const cache = createIdentityCache(storage);
    cache.write(`${SITE}/`, identity, 1_000);
    expect(storage.values.size).toBe(1);
    expect(cache.read(SITE)?.identity).toEqual(identity);
    expect(cache.read(`https://HAPPY-OTTER-123.convex.site`)?.fetchedAt).toBe(1_000);
    expect(createIdentityCache(storage).read(SITE)?.identity.name).toBe("Acme Workspace");
  });

  it("treats missing, corrupt or schema-invalid entries as absent", () => {
    const storage = memoryStorage();
    const cache = createIdentityCache(storage);
    expect(cache.read(SITE)).toBeNull();
    cache.write(SITE, identity, 1_000);
    const storedKey = [...storage.values.keys()][0];
    expect(storedKey).toBeDefined();
    storage.values.set(storedKey!, "{not json");
    expect(cache.read(SITE)).toBeNull();
    storage.values.set(storedKey!, JSON.stringify({ identity: { name: 7 }, fetchedAt: 1 }));
    expect(cache.read(SITE)).toBeNull();
    storage.values.set(
      storedKey!,
      JSON.stringify({
        identity: { ...identity, logoUrl: "https://tracker.example/x.png" },
        fetchedAt: 1,
      }),
    );
    expect(cache.read(SITE)?.identity.logoUrl).toBeNull();
  });

  it("reports staleness after five minutes, treats future timestamps as stale and clears", () => {
    const storage = memoryStorage();
    const cache = createIdentityCache(storage);
    const { isStale } = cache;
    expect(isStale(SITE, 1_000)).toBe(true);
    cache.write(SITE, identity, 1_000);
    expect(isStale(SITE, 1_000 + IDENTITY_CACHE_MAX_AGE_MS)).toBe(false);
    expect(isStale(SITE, 1_000 + IDENTITY_CACHE_MAX_AGE_MS + 1)).toBe(true);
    expect(isStale(SITE, 500)).toBe(true);
    cache.clear(SITE);
    expect(cache.read(SITE)).toBeNull();
  });

  it("survives a storage that refuses reads, writes and removals", () => {
    const storage: IdentityCacheStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("denied");
      },
    };
    const cache = createIdentityCache(storage);
    expect(cache.read(SITE)).toBeNull();
    expect(cache.write(SITE, identity, 1_000)).toEqual({ identity, fetchedAt: 1_000 });
    expect(() => cache.clear(SITE)).not.toThrow();
  });
});
