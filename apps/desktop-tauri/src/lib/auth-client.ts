import { convexClient, crossDomainClient } from "@convex-dev/better-auth/client/plugins";
import { twoFactorClient } from "better-auth/client/plugins";
import { createAuthClient } from "better-auth/react";
import {
  createAuthSessionStore,
  type AuthSessionPersistence,
  type AuthSessionStore,
} from "./auth-session-store";
import {
  createDefaultServerProfile,
  serverProfileStoragePrefix,
  type ServerProfile,
} from "./server-profile";

export interface CreateAuthClientForServerOptions {
  persistence?: AuthSessionPersistence;
  migrateLegacyLocalStorage?: boolean;
  onPersistenceError?: (error: unknown) => void;
  /** Optional custom fetch implementation (used by tests to avoid real network calls). */
  customFetchImpl?: typeof fetch;
}

// Keep twoFactorClient ahead of crossDomainClient: docs/features/auth.md, "How it works".
export function desktopAuthPlugins(
  storage: NonNullable<Parameters<typeof crossDomainClient>[0]>["storage"],
  storagePrefix: string,
) {
  return [convexClient(), twoFactorClient(), crossDomainClient({ storage, storagePrefix })];
}

/**
 * Creates a Better Auth client isolated to one server profile.
 *
 * The webview is a different origin from the Convex site, so `crossDomainClient` sends the stored
 * cookie in the `Better-Auth-Cookie` header. Rather than sharing global `localStorage`, each
 * profile gets its own in-memory storage adapter backed by the Rust OS keychain slot
 * `rumik.auth.<profileId>`.
 */
export function createAuthClientForServer(
  profileId: string,
  convexSiteUrl: string,
  options: CreateAuthClientForServerOptions = {},
) {
  const storagePrefix = serverProfileStoragePrefix(profileId);
  const sessionStore: AuthSessionStore = createAuthSessionStore(profileId, {
    persistence: options.persistence,
    migrateLegacyLocalStorage: options.migrateLegacyLocalStorage,
    onPersistenceError: options.onPersistenceError,
  });

  const authClient = createAuthClient({
    baseURL: convexSiteUrl,
    ...(options.customFetchImpl
      ? { fetchOptions: { customFetchImpl: options.customFetchImpl } }
      : {}),
    plugins: desktopAuthPlugins(sessionStore.storage, storagePrefix),
  });

  return {
    profileId,
    convexSiteUrl,
    storagePrefix,
    sessionStore,
    authClient,
    hydrate: (): Promise<void> => sessionStore.hydrate(),
    allowWrites: (): void => sessionStore.allowWrites(),
    clearSession: (): Promise<void> => sessionStore.clear(),
  };
}

export type ServerAuthClient = ReturnType<typeof createAuthClientForServer>;
export type DesktopAuthClient = ServerAuthClient["authClient"];

/** Default single-server profile built from the Vite environment (`VITE_CONVEX_*`). */
export const defaultServerProfile: ServerProfile = createDefaultServerProfile();

/** Default server auth session handle; hydrated in `app/bootstrap.tsx` before mounting the auth provider. */
export const defaultServerAuth: ServerAuthClient = createAuthClientForServer(
  defaultServerProfile.id,
  defaultServerProfile.convexSiteUrl,
);

export const authClient: DesktopAuthClient = defaultServerAuth.authClient;
