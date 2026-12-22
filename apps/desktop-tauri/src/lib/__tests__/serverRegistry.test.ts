import type { ConvexReactClient } from "convex/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { writeLastProfile, readLastProfile } from "@/features/account/account-storage";
import { createMemoryAuthSessionPersistence } from "../auth-session-store";
import { createDefaultServerProfile, createServerProfile } from "../server-profile";
import { SERVER_REGISTRY_KEY, createServerRegistry } from "../server-registry";
import { createServerRuntimeManager } from "../server-runtime";

const personal = createServerProfile({
  id: "personal",
  label: "Personal",
  kind: "byoc",
  convexUrl: "https://personal.convex.cloud",
  convexSiteUrl: "https://personal.convex.site",
  lastEmail: "cristian@gmail.com",
});
const company = createServerProfile({
  id: "company1",
  label: "Company 1",
  kind: "invited",
  convexUrl: "https://acme-eng.convex.cloud",
  convexSiteUrl: "https://acme-eng.convex.site",
  lastEmail: "cristian@company1.com",
});

function memoryStorage() {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => void entries.set(key, value),
    removeItem: (key: string) => void entries.delete(key),
  };
}

function setup() {
  const storage = memoryStorage();
  const registry = createServerRegistry({ storage, defaultProfile: null });
  const persistence = createMemoryAuthSessionPersistence();
  const closed: string[] = [];
  const wiped: string[] = [];
  const manager = createServerRuntimeManager({
    registry,
    persistence,
    createConvexClient: (url) =>
      ({ close: async () => void closed.push(url) }) as unknown as ConvexReactClient,
    wipeReplica: async (profile) => void wiped.push(profile.id),
  });
  return { storage, registry, persistence, manager, closed, wiped };
}

/** What `crossDomainClient` writes after a sign-in on a profile's server. */
async function signInOn(
  manager: ReturnType<typeof setup>["manager"],
  profile: typeof personal,
  token: string,
) {
  const runtime = await manager.acquire(profile);
  const store = runtime.auth.sessionStore;
  await store.storage.setItem(
    `${store.storagePrefix}_cookie`,
    JSON.stringify({ "better-auth.session_token": { value: token, expires: null } }),
  );
  await store.flush();
  return runtime;
}

beforeEach(() => {
  localStorage.clear();
});

describe("server registry", () => {
  it("seeds the configured default server as Rumik Cloud so single-server installs are unchanged", () => {
    const seed = createServerProfile({
      id: "default",
      label: "Rumik Cloud",
      kind: "trial",
      mode: "cloud",
      convexUrl: "https://placeholder.convex.cloud",
      convexSiteUrl: "https://placeholder.convex.site",
    });
    const registry = createServerRegistry({ storage: memoryStorage(), defaultProfile: seed });
    expect(registry.getSnapshot()).toEqual({ profiles: [seed], activeServerId: "default" });
    expect(seed.label).toBe("Rumik Cloud");
    expect(seed.kind).toBe("trial");
    expect(seed.mode).toBe("cloud");
  });

  it("seeds the build default with the Rumik Cloud label and cloud mode", () => {
    const seed = createDefaultServerProfile({
      convexUrl: "https://placeholder.convex.cloud",
      convexSiteUrl: "https://placeholder.convex.site",
    });
    expect(seed).toMatchObject({ label: "Rumik Cloud", kind: "trial", mode: "cloud" });
  });

  it("reads a stored rumik.servers.v1 from before this change, mapping legacy kinds to modes", () => {
    const storage = memoryStorage();
    storage.setItem(
      SERVER_REGISTRY_KEY,
      JSON.stringify({
        profiles: [
          {
            id: "cloud",
            label: "Cloud",
            kind: "trial",
            convexUrl: "https://c.convex.cloud",
            convexSiteUrl: "https://c.convex.site",
            lastEmail: "me@example.com",
          },
          {
            id: "invited",
            label: "Acme",
            kind: "invited",
            convexUrl: "https://a.convex.cloud",
            convexSiteUrl: "https://a.convex.site",
          },
          {
            id: "byoc",
            label: "Mine",
            kind: "byoc",
            convexUrl: "https://b.convex.cloud",
            convexSiteUrl: "https://b.convex.site",
          },
        ],
        activeServerId: "invited",
      }),
    );
    const registry = createServerRegistry({ storage, defaultProfile: null });
    expect(registry.getSnapshot().activeServerId).toBe("invited");
    expect(registry.get("cloud")).toMatchObject({
      mode: "cloud",
      lastEmail: "me@example.com",
    });
    expect(registry.get("invited")?.mode).toBe("self-hosted");
    expect(registry.get("byoc")?.mode).toBe("self-hosted");
    expect(registry.get("cloud")?.authMethods).toBeUndefined();
    expect(registry.get("cloud")?.cachedWorkspaces).toBeUndefined();
  });

  it("persists and reads the cached identity metadata and workspaces", () => {
    const storage = memoryStorage();
    const registry = createServerRegistry({ storage, defaultProfile: null });
    registry.add(personal);
    registry.update("personal", {
      mode: "self-hosted",
      logoUrl: "https://personal.convex.site/logo.png",
      authMethods: ["password", "google"],
      signup: "invite-only",
      identityFetchedAt: 1234,
      cachedWorkspaces: [{ workspaceId: "w1", name: "Acme", slug: "acme" }],
      webUrl: "https://rumik.acme.example",
    });
    const reloaded = createServerRegistry({ storage, defaultProfile: null });
    expect(reloaded.get("personal")).toMatchObject({
      mode: "self-hosted",
      logoUrl: "https://personal.convex.site/logo.png",
      authMethods: ["password", "google"],
      signup: "invite-only",
      identityFetchedAt: 1234,
      cachedWorkspaces: [{ workspaceId: "w1", name: "Acme", slug: "acme" }],
      webUrl: "https://rumik.acme.example",
    });
    reloaded.update("personal", { webUrl: null });
    expect(reloaded.get("personal")?.webUrl).toBeUndefined();
  });

  it("keeps fetched metadata and cached workspaces when the default server is re-seeded", () => {
    const storage = memoryStorage();
    const seed = createDefaultServerProfile({
      convexUrl: "https://placeholder.convex.cloud",
      convexSiteUrl: "https://placeholder.convex.site",
    });
    const first = createServerRegistry({ storage, defaultProfile: seed });
    first.update("default", {
      logoUrl: "https://placeholder.convex.site/logo.png",
      authMethods: ["password", "google"],
      signup: "open",
      identityFetchedAt: 99,
      cachedWorkspaces: [{ workspaceId: "w1", name: "Acme", slug: "acme" }],
      lastEmail: "me@example.com",
    });
    const reloaded = createServerRegistry({ storage, defaultProfile: seed });
    expect(reloaded.get("default")).toMatchObject({
      label: "Rumik Cloud",
      mode: "cloud",
      authMethods: ["password", "google"],
      identityFetchedAt: 99,
      cachedWorkspaces: [{ workspaceId: "w1", name: "Acme", slug: "acme" }],
      lastEmail: "me@example.com",
    });
  });

  it("starts empty without a configured server, and keeps every added server", () => {
    const { registry } = setup();
    expect(registry.getSnapshot()).toEqual({ profiles: [], activeServerId: null });

    registry.add(personal);
    registry.add(company);
    expect(registry.getSnapshot().profiles.map((profile) => profile.id)).toEqual([
      "personal",
      "company1",
    ]);
    // The first server becomes active; adding another does not steal focus.
    expect(registry.getSnapshot().activeServerId).toBe("personal");
  });

  it("switches the active server and persists it across a reload", () => {
    const { registry, storage } = setup();
    registry.add(personal);
    registry.add(company);
    registry.setActive("company1");

    const reloaded = createServerRegistry({ storage, defaultProfile: null });
    expect(reloaded.getSnapshot().activeServerId).toBe("company1");
    expect(reloaded.get("company1")?.lastEmail).toBe("cristian@company1.com");
    expect(() => registry.setActive("nope")).toThrow(/Unknown server/);
  });

  it("notifies subscribers and rejects a duplicate id", () => {
    const { registry } = setup();
    const listener = vi.fn();
    registry.subscribe(listener);
    registry.add(personal);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(() => registry.add(personal)).toThrow(/already exists/);
  });

  it("records the last email without touching other fields", () => {
    const { registry } = setup();
    registry.add(createServerProfile({ ...personal, lastEmail: undefined }));
    registry.update("personal", { lastEmail: "me@gmail.com" });
    expect(registry.get("personal")).toMatchObject({
      label: "Personal",
      convexUrl: "https://personal.convex.cloud",
      lastEmail: "me@gmail.com",
    });
  });

  it("drops stored entries with an invalid id or no URLs instead of crashing", () => {
    const storage = memoryStorage();
    storage.setItem(
      SERVER_REGISTRY_KEY,
      JSON.stringify({
        profiles: [
          { id: "Bad Id", convexUrl: "https://a", convexSiteUrl: "https://b" },
          { id: "ok", convexUrl: "https://a.convex.cloud", convexSiteUrl: "https://a.convex.site" },
          { id: "ok", convexUrl: "https://dup", convexSiteUrl: "https://dup" },
          { id: "nourl" },
          "junk",
        ],
        activeServerId: "gone",
      }),
    );
    const registry = createServerRegistry({ storage, defaultProfile: null });
    expect(registry.getSnapshot().profiles.map((profile) => profile.id)).toEqual(["ok"]);
    expect(registry.getSnapshot().activeServerId).toBe("ok");
  });

  it("derives a unique lowercase id from a label", () => {
    const { registry } = setup();
    registry.add(personal);
    expect(registry.uniqueId("Acme Eng!")).toBe("acme-eng");
    expect(registry.uniqueId("personal")).toBe("personal-2");
    expect(registry.uniqueId("default")).toBe("default-2");
    expect(registry.uniqueId("!!!")).toBe("server");
  });
});

describe("multi-account sessions per server", () => {
  it("keeps cristian@gmail.com and cristian@company1.com in separate keychain slots", async () => {
    const { manager, registry, persistence } = setup();
    registry.add(personal);
    registry.add(company);

    await signInOn(manager, personal, "token-gmail");
    await signInOn(manager, company, "token-company");

    expect([...persistence.entries.keys()].sort()).toEqual(["company1", "personal"]);
    expect(persistence.entries.get("personal")).toContain("token-gmail");
    expect(persistence.entries.get("personal")).not.toContain("token-company");
    expect(persistence.entries.get("company1")).toContain("token-company");
    expect(persistence.entries.get("company1")).not.toContain("token-gmail");
  });

  it("removing a server wipes only its keychain slot, caches and registry entry", async () => {
    const { manager, registry, persistence, closed, wiped } = setup();
    registry.add(personal);
    registry.add(company);
    await signInOn(manager, personal, "token-gmail");
    await signInOn(manager, company, "token-company");
    writeLastProfile({ userId: "u1", workspaceId: "w1" }, "personal");
    writeLastProfile({ userId: "u2", workspaceId: "w2" }, "company1");

    await manager.remove("company1");

    expect(persistence.entries.has("company1")).toBe(false);
    expect(persistence.entries.get("personal")).toContain("token-gmail");
    expect(registry.get("company1")).toBeNull();
    expect(registry.get("personal")).not.toBeNull();
    expect(readLastProfile("company1")).toBeNull();
    expect(readLastProfile("personal")).toEqual({ userId: "u1", workspaceId: "w1" });
    expect(wiped).toEqual(["company1"]);
    expect(closed).toEqual(["https://acme-eng.convex.cloud"]);
    expect(manager.peek("personal")).not.toBeNull();
    expect(manager.peek("company1")).toBeNull();
  });

  it("removing a server that was never opened this run still wipes its slot", async () => {
    const { manager, registry, persistence } = setup();
    registry.add(company);
    persistence.entries.set("company1", '{"x":"y"}');
    persistence.entries.set("personal", '{"keep":"me"}');

    await manager.remove("company1");

    expect(persistence.entries.has("company1")).toBe(false);
    expect(persistence.entries.get("personal")).toBe('{"keep":"me"}');
  });

  it("keeps the server when its keychain slot cannot be wiped, so removal can be retried", async () => {
    const { manager, registry, persistence } = setup();
    registry.add(company);
    persistence.entries.set("company1", '{"x":"y"}');
    vi.spyOn(persistence, "clear").mockRejectedValueOnce(new Error("keychain locked"));

    await expect(manager.remove("company1")).rejects.toThrow("keychain locked");
    expect(registry.get("company1")).not.toBeNull();

    await manager.remove("company1");
    expect(registry.get("company1")).toBeNull();
    expect(persistence.entries.has("company1")).toBe(false);
  });

  it("releasing a server closes its Convex client once", async () => {
    const { manager, registry, closed } = setup();
    registry.add(personal);
    await manager.acquire(personal);
    await manager.release("personal");
    await manager.release("personal");
    expect(closed).toEqual(["https://personal.convex.cloud"]);
    expect(manager.peek("personal")).toBeNull();
  });

  it("never writes auth cookies or tokens to localStorage", async () => {
    const { manager, registry } = setup();
    registry.add(personal);
    registry.add(company);
    // The registry persists through the real localStorage here.
    const real = createServerRegistry({ storage: localStorage, defaultProfile: null });
    real.add(personal);
    await signInOn(manager, personal, "token-gmail-secret");
    await signInOn(manager, company, "token-company-secret");

    const dump = Object.keys(localStorage)
      .map((key) => `${key}=${localStorage.getItem(key)}`)
      .join("\n");
    expect(dump).toContain("personal.convex.site");
    expect(dump).not.toContain("secret");
    expect(dump).not.toContain("session_token");
  });
});
