import { useConvexAuth, useQuery } from "convex/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import type { ConvexSyncClient } from "@rumik/infra-sync";
import { DesktopSyncProvider, type OpenStore } from "@/features/sync/desktop-sync-provider";
import { DEFAULT_SERVER_PROFILE_ID } from "@/lib/server-profile";
import { useOnline } from "@/lib/use-online";
import {
  clearLastProfile,
  clearLastWorkspace,
  readLastProfile,
  writeLastProfile,
  type CachedProfile,
} from "./account-storage";
import { AccountActionsContext, signOutServerSession } from "./account-actions";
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
  serverProfileId = DEFAULT_SERVER_PROFILE_ID,
  deploymentUrl = import.meta.env.VITE_CONVEX_URL,
  onClearSession,
  openStore,
  webUrl = import.meta.env.VITE_WEB_URL,
  children,
}: {
  authClient: GateAuthClient;
  convexClient: GateConvexClient;
  serverProfileId?: string;
  deploymentUrl?: string;
  onClearSession?: () => Promise<void>;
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
  const [waited, setWaited] = useState(false);

  // One shot at startup: if there is still no connection, this launch is an offline launch.
  const onlineNow = useRef(online);
  onlineNow.current = online;
  useEffect(() => {
    const id = setTimeout(() => {
      setWaited(true);
      setOfflineLaunch(!onlineNow.current);
    }, OFFLINE_WAIT_MS);
    return () => clearTimeout(id);
  }, []);

  const cached = readLastProfile(serverProfileId);
  const launchedOffline = useRef(false);
  useEffect(() => {
    if (!offlineLaunch || launchedOffline.current || profile !== null || cached === null) return;
    launchedOffline.current = true;
    setProfile(cached);
  }, [offlineLaunch, profile, cached]);

  const query = signedIn && isAuthenticated && profile === null && !expired ? {} : "skip";
  const workspaces = useQuery(api.workspaces.listMyWorkspaces, query);
  const currentUser = useQuery(api.auth.getCurrentUser, query);

  // `expired` also covers a sign-out in progress: the Better Auth session clears a tick after
  // `signOut()` is called, and until then the gate would see a signed-in user and reopen a workspace.
  const endSession = useCallback(async (): Promise<void> => {
    setExpired(true);
    setProfile(null);
    await signOutServerSession({
      signOut: () => authClient.signOut(),
      clearSession: onClearSession,
    });
  }, [authClient, onClearSession]);
  const closeProfile = useCallback(async (): Promise<void> => {
    clearLastProfile(serverProfileId);
    clearLastWorkspace(serverProfileId);
    await endSession();
  }, [endSession, serverProfileId]);
  // The server refused the token: drop the stale client session too, or a new sign-in would find
  // the old one still "signed in" and query with it. The replica and its outbox stay.
  const onSessionExpired = useCallback(() => void endSession(), [endSession]);

  if (profile !== null) {
    return (
      <DesktopSyncProvider
        key={`${serverProfileId}|${profile.userId}|${profile.workspaceId}`}
        profile={{ deploymentUrl, ...profile }}
        convexClient={convexClient}
        openStore={openStore}
        authenticated={isAuthenticated}
        onSessionExpired={onSessionExpired}
        onSignOut={() => void closeProfile()}
      >
        <AccountActionsContext.Provider value={closeProfile}>
          {children}
        </AccountActionsContext.Provider>
      </DesktopSyncProvider>
    );
  }

  if (offlineLaunch && !online && cached === null) {
    return <p className={styles.splash}>Connect to the internet to sign in.</p>;
  }
  // A cold offline launch reads no session yet: wait out the connection check before asking to sign in.
  if (expired || (!session.isPending && !signedIn && (online || waited))) {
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
      serverProfileId={serverProfileId}
      onSelect={(workspaceId) => {
        const next = { userId: currentUser._id, workspaceId };
        writeLastProfile(next, serverProfileId);
        setProfile(next);
      }}
    />
  );
}
