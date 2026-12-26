import { useSyncExternalStore } from "react";
import type { AuthClient } from "@convex-dev/better-auth/react";

/**
 * Lets a tab whose Convex identity was dropped get it back without a reload.
 *
 * The Convex provider asks for a token only when the session appears or changes, so an identity
 * dropped while the session is still valid never returns. `restore()` asks the server for the
 * session and, only when there is one, shows it to the provider as loading for a moment: the
 * provider then signs the socket as it does on a page load.
 */
export function withIdentityRestore(client: AuthClient): {
  client: AuthClient;
  restore: () => Promise<void>;
} {
  let restarting = false;
  let inFlight: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const setRestarting = (next: boolean) => {
    restarting = next;
    for (const listener of listeners) listener();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };

  const useSession = () => {
    const session = client.useSession();
    const hidden = useSyncExternalStore(
      subscribe,
      () => restarting,
      () => false,
    );
    return hidden ? { ...session, data: null, isPending: true } : session;
  };

  async function run(): Promise<void> {
    try {
      const answer = (await client.getSession()) as { data?: unknown } | null;
      if (!answer?.data) return;
    } catch {
      return; // No answer: the next return to the tab asks again.
    }
    setRestarting(true);
    // Its own task, so React commits the loading state before the session is back.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    setRestarting(false);
  }

  return {
    client: { ...client, useSession } as AuthClient,
    restore: () => {
      inFlight ??= run().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
  };
}
