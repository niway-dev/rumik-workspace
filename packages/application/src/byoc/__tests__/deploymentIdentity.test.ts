import { describe, expect, it } from "vitest";
import {
  ByocError,
  createIdentityCache,
  IDENTITY_CACHE_MAX_AGE_MS,
  validateDeploymentIdentity,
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

  it("reports staleness after five minutes and clears entries", () => {
    const storage = memoryStorage();
    const cache = createIdentityCache(storage);
    expect(cache.isStale(SITE, 1_000)).toBe(true);
    cache.write(SITE, identity, 1_000);
    expect(cache.isStale(SITE, 1_000 + IDENTITY_CACHE_MAX_AGE_MS)).toBe(false);
    expect(cache.isStale(SITE, 1_000 + IDENTITY_CACHE_MAX_AGE_MS + 1)).toBe(true);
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
