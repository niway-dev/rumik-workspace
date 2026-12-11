import { useConvexAuth, useQuery } from "convex/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import type { ConvexSyncClient } from "@rumik/infra-sync";
import { useSyncEngine, useSyncStatus } from "@rumik/sync-react";
import { DesktopSyncProvider, type OpenStore } from "@/features/sync/desktop-sync-provider";
import { Button } from "@/ui/button";
import { useOnline } from "@/lib/use-online";
import {
  clearLastProfile,
  readLastProfile,
  writeLastProfile,
  type CachedProfile,
} from "./account-storage";
import { SignInScreen, type SignInClient } from "./sign-in-screen";
import { WorkspacePicker } from "./workspace-picker";
import styles from "./account.module.css";

/** How long a launch waits for a connection before it trusts the cached profile. */
const OFFLINE_WAIT_MS = 3000;

/** The part of the Better Auth client the gate uses. The session hook is the real one's shape. */
export type GateAuthClient = SignInClient & {
  useSession(): { data: unknown; isPending: boolean };
  signOut(): Promise<unknown>;
};
export type GateConvexClient = ConvexSyncClient;

/**
 * Decides what the workspace area shows: a splash, the sign-in screen, the workspace picker, or the
 * synced replica of one workspace. The sign-in session is Better Auth's; the replica is opened
 * from the cached profile alone when the launch is offline, so the app stays usable without a
 * network. The clients are props (wired in `App`) so tests inject fakes and the module imports
 * nothing that opens a connection.
 */
export function AccountGate({
  authClient,
  convexClient,
  openStore,
  webUrl = import.meta.env.VITE_WEB_URL,
  children,
}: {
  authClient: GateAuthClient;
  convexClient: GateConvexClient;
  openStore?: OpenStore;
  webUrl?: string;
  children: ReactNode;
}) {
  const web = webUrl.replace(/\/+$/, "");
  const session = authClient.useSession();
  const signedIn = session.data !== null && session.data !== undefined;
  const online = useOnline(convexClient);
  const { isAuthenticated } = useConvexAuth();

  const [profile, setProfile] = useState<CachedProfile | null>(null);
  const [expired, setExpired] = useState(false);
  const [offlineLaunch, setOfflineLaunch] = useState(false);

  // One shot at startup: if there is still no connection, this launch is an offline launch.
  const onlineNow = useRef(online);
  onlineNow.current = online;
  useEffect(() => {
    const id = setTimeout(() => setOfflineLaunch(!onlineNow.current), OFFLINE_WAIT_MS);
    return () => clearTimeout(id);
  }, []);

  const cached = readLastProfile();
  const launchedOffline = useRef(false);
  useEffect(() => {
    if (!offlineLaunch || launchedOffline.current || profile !== null || cached === null) return;
    launchedOffline.current = true;
    setProfile(cached);
  }, [offlineLaunch, profile, cached]);

  const query = signedIn && isAuthenticated && profile === null && !expired ? {} : "skip";
  const workspaces = useQuery(api.workspaces.listMyWorkspaces, query);
  const currentUser = useQuery(api.auth.getCurrentUser, query);

  const closeProfile = useCallback(async (): Promise<void> => {
    clearLastProfile();
    setProfile(null);
    try {
      await authClient.signOut();
    } catch {
      // Offline, the server cannot end the session. The cached profile is already gone.
    }
  }, [authClient]);
  const onSessionExpired = useCallback(() => {
    setExpired(true);
    setProfile(null);
  }, []);

  if (profile !== null) {
    return (
      <DesktopSyncProvider
        key={`${profile.userId}|${profile.workspaceId}`}
        profile={{ deploymentUrl: import.meta.env.VITE_CONVEX_URL, ...profile }}
        convexClient={convexClient}
        openStore={openStore}
        onSessionExpired={onSessionExpired}
        onSignOut={() => void closeProfile()}
      >
        <AccountBar onClosed={closeProfile} />
        {children}
      </DesktopSyncProvider>
    );
  }

  if (offlineLaunch && !online && cached === null) {
    return <p className={styles.splash}>Connect to the internet to sign in.</p>;
  }
  if (expired || (!session.isPending && !signedIn)) {
    return (
      <SignInScreen authClient={authClient} webUrl={web} onSignedIn={() => setExpired(false)} />
    );
  }
  if (
    session.isPending ||
    !isAuthenticated ||
    workspaces === undefined ||
    currentUser === undefined ||
    currentUser === null
  ) {
    return <p className={styles.splash}>Loading…</p>;
  }
  return (
    <WorkspacePicker
      workspaces={workspaces}
      webUrl={web}
      onSelect={(workspaceId) => {
        const next = { userId: currentUser._id, workspaceId };
        writeLastProfile(next);
        setProfile(next);
      }}
    />
  );
}

/** Sign-out menu. Both actions drop the cached profile so the next offline launch opens nothing. */
function AccountBar({ onClosed }: { onClosed: () => Promise<void> }) {
  const { signOutLocal } = useSyncEngine();
  const { pending, state } = useSyncStatus();
  const [confirming, setConfirming] = useState(false);

  // Closing the profile unmounts the provider, which stops the engine, waits for its round and
  // closes the store; only "remove local data" empties the replica first.
  const removeLocal = async () => {
    await signOutLocal();
    await onClosed();
  };

  return (
    <div className={styles.bar}>
      <span>{state === "offline" ? "Offline" : state === "syncing" ? "Syncing…" : "Synced"}</span>
      {confirming ? (
        <>
          <span role="alert" className={styles.confirm}>
            {pending} {pending === 1 ? "change has" : "changes have"} not synced and will be lost.
          </span>
          <Button variant="danger" onClick={() => void removeLocal()}>
            Remove anyway
          </Button>
          <Button onClick={() => setConfirming(false)}>Cancel</Button>
        </>
      ) : (
        <>
          <Button onClick={() => void onClosed()}>Sign out</Button>
          <Button onClick={() => (pending > 0 ? setConfirming(true) : void removeLocal())}>
            Sign out and remove local data
          </Button>
        </>
      )}
    </div>
  );
}
