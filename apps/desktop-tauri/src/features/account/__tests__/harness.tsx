import { ConvexProviderWithAuth } from "convex/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { useSyncExternalStore, type ReactNode } from "react";
import { vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import { SettingsProvider } from "@/app/settings-context";
import { I18nRoot } from "@/app/i18n-root";
import type { GateAuthClient, GateConvexClient } from "../account-gate";

export const USER_DOC_ID = "user-doc-1";
export const WORKSPACE_A = { workspaceId: "ws-a", name: "Acme", slug: "acme", role: "owner" };
export const WORKSPACE_B = { workspaceId: "ws-b", name: "Beta", slug: "beta", role: "member" };

type Session = { data: { user: { id: string; email: string } } | null; isPending: boolean };
export const SIGNED_IN: Session = {
  data: { user: { id: "u1", email: "a@x.io" } },
  isPending: false,
};
export const SIGNED_OUT: Session = { data: null, isPending: false };
export const PENDING: Session = { data: null, isPending: true };

type SignInResult = { data: unknown; error: { code?: string; message?: string } | null };

type Refusal = { code?: string } | null;
type Enrolment = { totpURI: string; backupCodes: string[] } | null;

export function fakeTwoStepClient() {
  return {
    verifyTotp: vi.fn(async (_input: { code: string }) => ({ error: null as Refusal })),
    verifyBackupCode: vi.fn(async (_input: { code: string }) => ({ error: null as Refusal })),
    enable: vi.fn(async (_input: { password: string }) => ({
      data: null as Enrolment,
      error: null as Refusal,
    })),
    disable: vi.fn(async (_input: { password: string }) => ({ error: null as Refusal })),
    generateBackupCodes: vi.fn(async (_input: { password: string }) => ({
      data: null as { backupCodes: string[] } | null,
      error: null as Refusal,
    })),
  };
}

/** A Better Auth client whose session is a tiny external store, so a sign-in re-renders the gate. */
export function createFakeAuth(initial: Session, { signOutClearsSession = true } = {}) {
  let session = initial;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const setSession = (next: Session) => {
    session = next;
    for (const listener of listeners) listener();
  };
  const signIn = {
    email: vi.fn(async (_input: { email: string; password: string }): Promise<SignInResult> => {
      setSession(SIGNED_IN);
      return { data: {}, error: null };
    }),
  };
  const twoFactor = {
    ...fakeTwoStepClient(),
    verifyTotp: vi.fn(async (_input: { code: string }) => {
      setSession(SIGNED_IN);
      return { error: null };
    }),
  };
  const client: GateAuthClient = {
    useSession: () => useSyncExternalStore(subscribe, () => session),
    signIn,
    twoFactor,
    listAccounts: vi.fn(async () => ({ data: [{ providerId: "credential" }], error: null })),
    signOut: vi.fn(async () => {
      if (signOutClearsSession) setSession(SIGNED_OUT);
      return {};
    }),
  };
  return { client, setSession, signIn };
}

export type FakeConvex = ReturnType<typeof createFakeConvex>;

/** A Convex client the real `useQuery` and the real sync transport can run against. */
export function createFakeConvex(
  results: { workspaces?: unknown; currentUser?: unknown } = {
    workspaces: [WORKSPACE_A],
    currentUser: { _id: USER_DOC_ID },
  },
) {
  const updateListeners = new Map<string, Set<() => void>>();
  const state = {
    online: true,
    results: new Map<string, unknown>([
      ["workspaces:listMyWorkspaces", results.workspaces],
      ["auth:getCurrentUser", results.currentUser],
      // The engine starts a round only when the feed heads have a result, as a live client gives.
      ["sync:syncHeads", {}],
    ]),
    /** Live `watchQuery` subscriptions by function name: the real `useQuery` unsubscribes on "skip". */
    active: new Map<string, number>(),
    /** Named mutation handlers; an unregistered mutation resolves to `{}`. */
    mutations: new Map<string, (args: never) => Promise<unknown> | unknown>(),
    /** What a sync query answers. The default fails fast: a pending call would hang the engine's `idle()`. */
    query: vi.fn(async (_name: string, _args: unknown): Promise<unknown> => {
      throw new ConvexError({ code: "INTERNAL", message: "no server in this test" });
    }),
    /** Updates a live query result and notifies its watchers, like the real client pushing a row. */
    publishResult: (name: string, value: unknown) => {
      state.results.set(name, value);
      for (const listener of updateListeners.get(name) ?? []) listener();
    },
  };
  const client = {
    connectionState: () => ({ isWebSocketConnected: state.online }) as never,
    query: ((ref: never, args: never) => state.query(getFunctionName(ref), args)) as never,
    mutation: vi.fn(async (ref: never, args: never) => {
      const handler = state.mutations.get(getFunctionName(ref));
      return handler ? handler(args) : {};
    }) as never,
    watchQuery: ((ref: never) => ({
      onUpdate: (callback?: () => void) => {
        const name = getFunctionName(ref);
        state.active.set(name, (state.active.get(name) ?? 0) + 1);
        if (callback) {
          const set = updateListeners.get(name) ?? new Set<() => void>();
          updateListeners.set(name, set);
          set.add(callback);
        }
        return () => {
          state.active.set(name, (state.active.get(name) ?? 1) - 1);
          if (callback) updateListeners.get(name)?.delete(callback);
        };
      },
      localQueryResult: () => {
        const result = state.results.get(getFunctionName(ref));
        // The real client throws a failed query's error here.
        if (result instanceof Error) throw result;
        return result;
      },
      localQueryLogs: () => undefined,
      journal: () => undefined,
    })) as never,
    setAuth: ((_fetch: unknown, onChange: (authenticated: boolean) => void) => {
      queueMicrotask(() => onChange(true));
    }) as never,
    clearAuth: () => {},
  } as unknown as GateConvexClient;
  return { client, state };
}

export function fakeOpenStore() {
  const stores: (MemoryLocalStore & { close: ReturnType<typeof vi.fn> })[] = [];
  const openStore = vi.fn(async (_profile: unknown) => {
    const store = Object.assign(new MemoryLocalStore(), { close: vi.fn(async () => {}) });
    stores.push(store);
    return store;
  });
  return { openStore, stores };
}

/** The same provider order as `app/bootstrap.tsx`, with the Convex auth state the real provider would give. */
export function Providers({
  convex,
  authenticated = true,
  children,
}: {
  convex: FakeConvex;
  authenticated?: boolean;
  children: ReactNode;
}) {
  return (
    <SettingsProvider initialSettings={{ locale: "en", theme: "system" }}>
      <I18nRoot>
        <ConvexProviderWithAuth
          client={convex.client as never}
          useAuth={() => ({
            isLoading: false,
            isAuthenticated: authenticated,
            fetchAccessToken: async () => "token",
          })}
        >
          {children}
        </ConvexProviderWithAuth>
      </I18nRoot>
    </SettingsProvider>
  );
}
