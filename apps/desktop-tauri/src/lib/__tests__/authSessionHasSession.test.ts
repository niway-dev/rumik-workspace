import { describe, expect, it } from "vitest";
import { createAuthSessionStore, createMemoryAuthSessionPersistence } from "../auth-session-store";

const DAY = 24 * 60 * 60 * 1000;

describe("auth session store: hasSession", () => {
  it("is false for an empty keychain slot", async () => {
    const store = createAuthSessionStore("default", {
      persistence: createMemoryAuthSessionPersistence(),
      migrateLegacyLocalStorage: false,
    });
    await store.hydrate();
    expect(store.hasSession()).toBe(false);
  });

  it("is true for a stored, unexpired session token", async () => {
    const store = createAuthSessionStore("default", {
      persistence: createMemoryAuthSessionPersistence(),
      migrateLegacyLocalStorage: false,
    });
    await store.hydrate();
    await store.storage.setItem(
      `${store.storagePrefix}_cookie`,
      JSON.stringify({
        "better-auth.session_token": {
          value: "abc",
          expires: new Date(Date.now() + DAY).toISOString(),
        },
      }),
    );
    expect(store.hasSession()).toBe(true);
  });

  it("is false for an expired token, an empty token, other cookies and malformed data", async () => {
    const store = createAuthSessionStore("default", {
      persistence: createMemoryAuthSessionPersistence(),
      migrateLegacyLocalStorage: false,
    });
    await store.hydrate();
    const key = `${store.storagePrefix}_cookie`;
    const set = (value: string) => store.storage.setItem(key, value);

    await set(
      JSON.stringify({
        "better-auth.session_token": {
          value: "abc",
          expires: new Date(Date.now() - DAY).toISOString(),
        },
      }),
    );
    expect(store.hasSession()).toBe(false);

    await set(JSON.stringify({ "better-auth.session_token": { value: "", expires: null } }));
    expect(store.hasSession()).toBe(false);

    await set(JSON.stringify({ "better-auth.convex_jwt": { value: "x", expires: null } }));
    expect(store.hasSession()).toBe(false);

    await set("not json");
    expect(store.hasSession()).toBe(false);
  });

  it("is false again after sign-out clears the slot", async () => {
    const store = createAuthSessionStore("default", {
      persistence: createMemoryAuthSessionPersistence(),
      migrateLegacyLocalStorage: false,
    });
    await store.hydrate();
    await store.storage.setItem(
      `${store.storagePrefix}_cookie`,
      JSON.stringify({ "better-auth.session_token": { value: "abc", expires: null } }),
    );
    expect(store.hasSession()).toBe(true);
    await store.clear();
    expect(store.hasSession()).toBe(false);
  });
});
