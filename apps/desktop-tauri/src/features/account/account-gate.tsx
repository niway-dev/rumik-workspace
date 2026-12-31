import { useConvexAuth, useQuery } from "convex/react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { resolveDisplayMode } from "@rumik/domain/deployment";
import type { ConvexSyncClient } from "@rumik/infra-sync";
import * as stylex from "@stylexjs/stylex";
import { radii } from "@rumik/tokens/radii.stylex";
import { typeScale } from "@rumik/tokens/type.stylex";
import { v5 } from "@rumik/tokens/v5.stylex";
import { Button, UI_COPY, useUiCopy, type TwoStepSettingsClient, type UiCopy } from "@rumik/web-ui";
import { DesktopSyncProvider, type OpenStore } from "@/features/sync/desktop-sync-provider";
import {
  formatErrorMessage,
  type AuthSessionStore,
  type AuthSessionStoreSnapshot,
} from "@/lib/auth-session-store";
import { AppShellSkeleton, BootSplash } from "@/features/boot/boot-splash";
import { useServers } from "@/features/servers/servers-context";
import {
  DEFAULT_SERVER_PROFILE_ID,
  legacyProfileMode,
  serverHost,
  type ServerProfile,
} from "@/lib/server-profile";
import { useOnline } from "@/lib/use-online";
import {
  clearLastProfile,
  clearLastWorkspace,
  readLastProfile,
  readLastWorkspace,
  writeLastProfile,
  writeLastWorkspace,
  type CachedProfile,
} from "./account-storage";
import {
  AccountActionsContext,
  AccountIdentityContext,
  TwoStepAccountContext,
  WorkspaceActionsContext,
  signOutServerSession,
} from "./account-actions";
import { sessionEmail, sessionName, sessionTwoFactor } from "./account-identity";
import {
  DesktopOnboarding,
  initialOnboardingProgress,
  type OnboardingProgress,
} from "./desktop-onboarding";
import { GateProblem } from "./gate-problem";
import { SignInScreen, type SignInClient } from "./sign-in-screen";
import { WorkspacePicker } from "./workspace-picker";
import { useGoogleEnabled } from "./use-google-enabled";
import styles from "./account.module.css";

// The keychain notices use the amber of the design system, which a CSS module cannot reach.
const notices = stylex.create({
  warning: {
    backgroundColor: v5.dbadge,
    borderColor: v5.dline,
    borderRadius: radii.chip,
    borderStyle: "solid",
    borderWidth: "1px",
    color: v5.ink,
    display: "flex",
    flexDirection: "column",
    fontSize: typeScale.label,
    gap: "8px",
    margin: 0,
    padding: "8px 10px",
  },
  banner: {
    backgroundColor: v5.dbadge,
    borderBottomColor: v5.line,
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    padding: "8px 12px",
  },
});

/** How long a launch waits for a connection before it trusts the cached profile. */
const OFFLINE_WAIT_MS = 3000;

/**
 * How long a launch with a stored session waits for the account to open (session, token exchange,
 * workspaces) before it says the workspace is unreachable and offers Try again, Switch workspace
 * and, with a local replica, Work offline. A card that appears too early heals itself: when the account
 * opens afterwards the card gives way to the workspace.
 */
export const ACCOUNT_LOAD_TIMEOUT_MS = 3000;

/** How long the splash waits before it names the workspace it is waiting for. */
export const REACHING_NOTICE_MS = 600;

/** The part of the Better Auth client the gate uses. The session hook is the real one's shape. */
export type GateAuthClient = SignInClient &
  TwoStepSettingsClient & {
    useSession(): { data: unknown; isPending: boolean };
    signOut(): Promise<unknown>;
  };
export type GateConvexClient = ConvexSyncClient;
export type GateSessionStore = Pick<
  AuthSessionStore,
  "getSnapshot" | "subscribe" | "hasSession" | "hydrate" | "allowWrites" | "clear"
>;

const FALLBACK_SESSION_SNAPSHOT: AuthSessionStoreSnapshot = {
  hydrationState: "ready",
  hydrationError: null,
  persistenceError: null,
  sealed: false,
};
const noopSubscribe = () => () => {};
const getFallbackSnapshot = () => FALLBACK_SESSION_SNAPSHOT;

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
  siteUrl = import.meta.env.VITE_CONVEX_SITE_URL,
  sessionStore,
  onClearSession,
  openStore,
  webUrl = import.meta.env.VITE_WEB_URL ?? "",
  onGoogleSignIn,
  externalSignInSignal = 0,
  serverProfile,
  workspaceName,
  workspaceHost,
  onRetry = () => window.location.reload(),
  children,
}: {
  authClient: GateAuthClient;
  convexClient: GateConvexClient;
  serverProfileId?: string;
  deploymentUrl?: string;
  /** The active server's Convex HTTP site URL, for onboarding's CLI and MCP snippets. */
  siteUrl?: string;
  sessionStore?: GateSessionStore;
  onClearSession?: () => Promise<void>;
  openStore?: OpenStore;
  webUrl?: string;
  /** Starts the system-browser Google sign-in; the sign-in screen shows its button when given. */
  onGoogleSignIn?: () => Promise<string | void>;
  /** Changes whenever a sign-in finished outside the form (the browser callback stored a session). */
  externalSignInSignal?: number;
  /** The active workspace profile: its cached identity metadata and resolved display mode. */
  serverProfile?: ServerProfile;
  /** The workspace name shown on unreachable screens and while waiting. */
  workspaceName?: string;
  /** The exact normalized host, shown as secondary monospace text. */
  workspaceHost?: string;
  /** Retries a launch that stopped waiting; defaults to reloading the window, which restarts the sign-in. */
  onRetry?: () => void;
  children: ReactNode;
}) {
  const words = useUiCopy().feedback.account;
  const web = webUrl.replace(/\/+$/, "");
  const servers = useServers();
  const refreshSessionStatusRef = useRef(servers?.refreshSessionStatus);
  refreshSessionStatusRef.current = servers?.refreshSessionStatus;
  const trustedCloudOrigin = servers?.trustedCloudOrigin ?? import.meta.env.VITE_CONVEX_SITE_URL;
  const resolvedProfile: ServerProfile =
    serverProfile ??
    ({
      id: serverProfileId,
      label: workspaceName ?? "Rumik Cloud",
      kind: "trial",
      mode: "cloud",
      convexUrl: deploymentUrl,
      convexSiteUrl: siteUrl ?? deploymentUrl,
      ...(web === "" ? {} : { webUrl: web }),
    } satisfies ServerProfile);
  const legacyProbe = serverProfile !== undefined && serverProfile.authMethods === undefined;
  const legacyGoogle = useGoogleEnabled(deploymentUrl, legacyProbe);
  const authMethods =
    serverProfile?.authMethods ??
    (serverProfile === undefined
      ? onGoogleSignIn === undefined
        ? (["password"] as const)
        : (["password", "google"] as const)
      : legacyGoogle
        ? (["password", "google"] as const)
        : (["password"] as const));
  const signInIdentity = {
    name: resolvedProfile.label,
    logoUrl: resolvedProfile.logoUrl ?? null,
    authMethods,
    signup: resolvedProfile.signup ?? "open",
  } as const;
  const deploymentOrigin = resolvedProfile.convexSiteUrl;
  const displayMode = resolveDisplayMode(
    { mode: resolvedProfile.mode ?? legacyProfileMode(resolvedProfile) },
    deploymentOrigin,
    [trustedCloudOrigin],
  );
  const signInHost = serverHost(resolvedProfile);
  const hasWorkspace =
    servers?.preSession.screen === "signin" ? servers.preSession.hasWorkspace : false;
  const hasWorkspaceIdentity = workspaceName !== undefined || serverProfile !== undefined;
  const effectiveWorkspaceName = workspaceName ?? serverProfile?.label ?? "";
  const effectiveWorkspaceHost = workspaceHost ?? (serverProfile === undefined ? "" : signInHost);
  const hostLabel = hasWorkspaceIdentity
    ? displayMode === "cloud"
      ? "Hosted by Rumik"
      : effectiveWorkspaceHost
    : undefined;
  const session = authClient.useSession();
  const signedIn = session.data !== null && session.data !== undefined;
  const online = useOnline(convexClient);
  const { isAuthenticated } = useConvexAuth();
  const sessionState = useSyncExternalStore(
    sessionStore ? sessionStore.subscribe : noopSubscribe,
    sessionStore ? sessionStore.getSnapshot : getFallbackSnapshot,
  );

  const [profile, setProfile] = useState<CachedProfile | null>(null);
  const [expired, setExpired] = useState(false);
  const [offlineLaunch, setOfflineLaunch] = useState(false);
  const [waited, setWaited] = useState(false);
  const [clearSessionError, setClearSessionError] = useState<string | null>(null);
  // The server whose sign-in waits for a code: docs/features/desktop-tauri.md, "Accounts and sync".
  const [secondStepOn, setSecondStepOn] = useState<string | null>(null);
  const waitingForCode = secondStepOn === serverProfileId && !signedIn;
  const [retryingKeychain, setRetryingKeychain] = useState(false);
  const [stalled, setStalled] = useState(false);
  const [slow, setSlow] = useState(false);
  // Sticky onboarding mode and progress; see docs/features/desktop-tauri.md (Onboarding runs natively on Desktop).
  const [flow, setFlow] = useState<
    { kind: "auto" } | { kind: "onboarding"; hadWorkspaces: boolean } | { kind: "picker" }
  >({ kind: "auto" });
  const [onboardingProgress, setOnboardingProgress] =
    useState<OnboardingProgress>(initialOnboardingProgress);

  // Opens one workspace on this deployment: remembers it for the next launch and switches the
  // replica/tabs provider to it. The active deployment's session stays untouched.
  const openWorkspaceFor = useCallback(
    (userId: string, workspaceId: string) => {
      const next = { userId, workspaceId };
      writeLastWorkspace(workspaceId, serverProfileId);
      writeLastProfile(next, serverProfileId);
      setFlow({ kind: "auto" });
      setOnboardingProgress(initialOnboardingProgress());
      setProfile(next);
    },
    [serverProfileId],
  );

  // A browser sign-in stored a session: leave the sign-in screen the same way the form does.
  const lastSignal = useRef(externalSignInSignal);
  useEffect(() => {
    if (lastSignal.current === externalSignInSignal) return;
    lastSignal.current = externalSignInSignal;
    setClearSessionError(null);
    setExpired(false);
  }, [externalSignInSignal]);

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

  const readCachedProfile = readLastProfile(serverProfileId);
  const rememberedWorkspace = readLastWorkspace(serverProfileId);
  const cached =
    readCachedProfile !== null &&
    rememberedWorkspace !== null &&
    rememberedWorkspace !== readCachedProfile.workspaceId
      ? { userId: readCachedProfile.userId, workspaceId: rememberedWorkspace }
      : readCachedProfile;
  const launchedOffline = useRef(false);
  useEffect(() => {
    if (!offlineLaunch || launchedOffline.current || profile !== null || cached === null) return;
    launchedOffline.current = true;
    setProfile(cached);
  }, [offlineLaunch, profile, cached]);

  // The keychain slot is read before the gate mounts, so "no stored session" is a local fact: the
  // sign-in form can show at once, with no wait for the socket or the offline timer. A launch with
  // a remembered profile keeps the wait, because offline it opens that profile's replica.
  const noStoredSession =
    sessionStore !== undefined &&
    sessionState.hydrationState === "ready" &&
    !sessionStore.hasSession();
  const earlySignIn = noStoredSession && cached === null && !signedIn;

  const query = signedIn && isAuthenticated && profile === null && !expired ? {} : "skip";
  const workspaces = useQuery(api.workspaces.listMyWorkspaces, query);
  const currentUser = useQuery(api.auth.getCurrentUser, query);

  useEffect(() => {
    if (servers === null || workspaces === undefined || workspaces === null) return;
    servers.recordWorkspaces(
      serverProfileId,
      workspaces.map((workspace) => ({
        workspaceId: workspace.workspaceId,
        name: workspace.name,
        slug: workspace.slug,
      })),
    );
  }, [servers, serverProfileId, workspaces]);

  const activeUserId = currentUser?._id;
  // A different account on the same deployment must not reuse the previous account's cached
  // profile for offline launches; the next workspace open writes the new account's profile.
  useEffect(() => {
    if (activeUserId === undefined) return;
    const cachedProfile = readLastProfile(serverProfileId);
    if (cachedProfile !== null && cachedProfile.userId !== activeUserId) {
      clearLastProfile(serverProfileId);
    }
  }, [activeUserId, serverProfileId]);
  const zeroWorkspaces = workspaces !== undefined && workspaces !== null && workspaces.length === 0;
  const startOnboarding = (hadWorkspaces: boolean) => {
    setOnboardingProgress(initialOnboardingProgress(activeUserId));
    setFlow({ kind: "onboarding", hadWorkspaces });
  };
  useEffect(() => {
    if (flow.kind !== "auto" || !zeroWorkspaces || activeUserId === undefined) return;
    setOnboardingProgress(initialOnboardingProgress(activeUserId));
    setFlow({ kind: "onboarding", hadWorkspaces: false });
  }, [flow.kind, zeroWorkspaces, activeUserId]);

  const progressOwner = onboardingProgress.userId;
  const ownerChanged = progressOwner !== undefined && progressOwner !== activeUserId;
  // Onboarding started by a 0-workspace account must yield if a workspace appears (for example
  // an accepted invite) before the person has left the welcome step or created anything.
  const onboardingUntouched =
    onboardingProgress.step === "welcome" &&
    onboardingProgress.slug === undefined &&
    onboardingProgress.createdWorkspaceId === undefined &&
    onboardingProgress.touched !== true;
  useEffect(() => {
    if (
      flow.kind === "onboarding" &&
      !flow.hadWorkspaces &&
      onboardingUntouched &&
      workspaces !== undefined &&
      workspaces !== null &&
      workspaces.length > 0
    ) {
      setFlow({ kind: "auto" });
      setOnboardingProgress(initialOnboardingProgress());
    }
  }, [flow, onboardingUntouched, workspaces]);
  useEffect(() => {
    if (ownerChanged && activeUserId !== undefined) {
      setFlow({ kind: "auto" });
      setOnboardingProgress(initialOnboardingProgress(activeUserId));
      return;
    }
    if (
      flow.kind === "onboarding" &&
      activeUserId !== undefined &&
      onboardingProgress.userId === undefined
    ) {
      setOnboardingProgress((prev) => ({ ...prev, userId: activeUserId }));
    }
  }, [ownerChanged, activeUserId, flow.kind, onboardingProgress.userId]);

  // A stored session that never turns into an open account (a revoked session, a failed token
  // exchange) must not leave "Loading…" up for good: after a bounded wait the gate shows the way out.
  const waiting =
    profile === null &&
    !expired &&
    !earlySignIn &&
    (session.isPending ||
      (signedIn && (!isAuthenticated || workspaces === undefined || currentUser === undefined)));
  useEffect(() => {
    if (!waiting) {
      setStalled(false);
      setSlow(false);
      return;
    }
    const slowId = setTimeout(() => setSlow(true), REACHING_NOTICE_MS);
    const stalledId = setTimeout(() => setStalled(true), ACCOUNT_LOAD_TIMEOUT_MS);
    return () => {
      clearTimeout(slowId);
      clearTimeout(stalledId);
    };
  }, [waiting]);

  // "Work offline" from the unreachable card: the same cached profile an offline launch opens.
  const workOffline = useCallback(() => {
    if (cached === null) return;
    launchedOffline.current = true;
    setProfile(cached);
  }, [cached]);

  const effectiveClearSession = useCallback(async (): Promise<void> => {
    if (onClearSession) {
      await onClearSession();
      return;
    }
    if (sessionStore) {
      await sessionStore.clear();
    }
  }, [onClearSession, sessionStore]);
  const hasClearSession = onClearSession !== undefined || sessionStore !== undefined;

  const retryKeychain = useCallback(async (): Promise<void> => {
    if (!sessionStore) return;
    setRetryingKeychain(true);
    try {
      await sessionStore.hydrate();
    } catch (error: unknown) {
      console.error("[account-gate] failed to retry keychain hydration", error);
    } finally {
      setRetryingKeychain(false);
    }
  }, [sessionStore]);

  // `expired` also covers a sign-out in progress: the Better Auth session clears a tick after
  // `signOut()` is called, and until then the gate would see a signed-in user and reopen a workspace.
  const endSession = useCallback(async (): Promise<void> => {
    setExpired(true);
    setProfile(null);
    setFlow({ kind: "auto" });
    setOnboardingProgress(initialOnboardingProgress());
    const result = await signOutServerSession({
      signOut: () => authClient.signOut(),
      clearSession: hasClearSession ? effectiveClearSession : undefined,
    });
    refreshSessionStatusRef.current?.(serverProfileId);
    if (result.clearSessionError !== null) {
      setClearSessionError(
        `Signed out of this window, but failed to clear your saved session from the OS keychain (${formatErrorMessage(result.clearSessionError)}). Your previous session may still exist on this device and return on the next launch.`,
      );
    } else {
      setClearSessionError(null);
    }
  }, [authClient, effectiveClearSession, hasClearSession, serverProfileId]);
  const closeProfile = useCallback(async (): Promise<void> => {
    clearLastProfile(serverProfileId);
    clearLastWorkspace(serverProfileId);
    await endSession();
  }, [endSession, serverProfileId]);
  // The server refused the token: drop the stale client session too, or a new sign-in would find
  // the old one still "signed in" and query with it. The replica and its outbox stay.
  const onSessionExpired = useCallback(() => void endSession(), [endSession]);

  const keychainNotice = (words: UiCopy["feedback"]["account"]) =>
    sessionState.hydrationState === "failed" ? (
      <div role="alert" {...stylex.props(notices.warning)}>
        <span>
          {words.keychainLocked({
            detail: sessionState.hydrationError ? ` (${sessionState.hydrationError})` : "",
          })}
        </span>
        {sessionStore ? (
          <div className={styles.noticeActions}>
            <Button
              type="button"
              variant="outline"
              disabled={retryingKeychain}
              onClick={() => void retryKeychain()}
            >
              {retryingKeychain ? words.retrying : words.retryKeychain}
            </Button>
          </div>
        ) : null}
      </div>
    ) : sessionState.persistenceError !== null ? (
      <div role="alert" {...stylex.props(notices.warning)}>
        <span>{words.keychainSave({ reason: sessionState.persistenceError })}</span>
      </div>
    ) : null;

  // The sign-in screen is pre-session, which stays English; the signed-in app follows the language.
  const keychainStorageNotice = keychainNotice(UI_COPY.feedback.account);
  const signedInNotice = keychainNotice(words);

  const signInNotices =
    clearSessionError !== null || keychainStorageNotice !== null ? (
      <div className={styles.noticeStack}>
        {clearSessionError !== null ? (
          <p role="alert" className={styles.error}>
            {clearSessionError}
          </p>
        ) : null}
        {keychainStorageNotice}
      </div>
    ) : null;

  // The wrapper is identical whether or not the banner shows, so a keychain notice appearing or
  // clearing never changes the root element type and never remounts the workspace or the picker.
  const withKeychainBanner = (content: ReactNode) => (
    <div className={styles.gateWithBanner}>
      {keychainStorageNotice !== null ? (
        <div {...stylex.props(notices.banner)}>{signedInNotice}</div>
      ) : null}
      <div className={styles.gateBody}>{content}</div>
    </div>
  );

  if (profile !== null) {
    const identity = {
      email: sessionEmail(session.data) ?? "",
      name: sessionName(session.data),
    };
    const twoStep = { client: authClient, enabled: sessionTwoFactor(session.data) };
    const workspaceActions = {
      switchWorkspace: (workspaceId: string) => openWorkspaceFor(profile.userId, workspaceId),
    };
    const syncContent = (
      <DesktopSyncProvider
        key={`${serverProfileId}|${profile.userId}|${profile.workspaceId}`}
        profile={{ deploymentUrl, ...profile }}
        convexClient={convexClient}
        openStore={openStore}
        authenticated={isAuthenticated}
        onSessionExpired={onSessionExpired}
        onSignOut={() => void closeProfile()}
      >
        <WorkspaceActionsContext.Provider value={workspaceActions}>
          <AccountActionsContext.Provider value={closeProfile}>
            <AccountIdentityContext.Provider value={identity}>
              <TwoStepAccountContext.Provider value={twoStep}>
                {children}
              </TwoStepAccountContext.Provider>
            </AccountIdentityContext.Provider>
          </AccountActionsContext.Provider>
        </WorkspaceActionsContext.Provider>
      </DesktopSyncProvider>
    );
    return withKeychainBanner(syncContent);
  }

  if (offlineLaunch && !online && cached === null && !noStoredSession) {
    return <p className={styles.splash}>Connect to the internet to sign in.</p>;
  }
  // A cold offline launch reads no session yet: wait out the connection check before asking to sign in.
  if (
    waitingForCode ||
    expired ||
    earlySignIn ||
    (!session.isPending && !signedIn && (online || waited))
  ) {
    return (
      <SignInScreen
        key={serverProfileId}
        authClient={authClient}
        webUrl={web}
        notice={signInNotices}
        onBeforeSignIn={() => sessionStore?.allowWrites()}
        onGoogleSignIn={onGoogleSignIn}
        identity={signInIdentity}
        deploymentOrigin={deploymentOrigin}
        displayMode={displayMode}
        host={signInHost}
        hasWorkspace={hasWorkspace}
        onSwitchWorkspace={servers?.openChooser}
        onJoinWorkspace={servers?.openJoin}
        onSelfHostedSignIn={servers?.openJoin}
        onSecondStep={(waiting) => setSecondStepOn(waiting ? serverProfileId : null)}
        onSignedIn={() => {
          setSecondStepOn(null);
          setClearSessionError(null);
          setExpired(false);
          refreshSessionStatusRef.current?.(serverProfileId);
        }}
      />
    );
  }
  const noAccount = signedIn && isAuthenticated && currentUser === null;
  // A cached profile that an offline launch is about to open must not flash the card first.
  const opensOffline = offlineLaunch && cached !== null;
  if (noAccount || (waiting && stalled && !opensOffline)) {
    return (
      <GateProblem
        kind={noAccount ? "no-account" : "timeout"}
        email={sessionEmail(session.data)}
        workspaceName={effectiveWorkspaceName}
        hostLabel={hostLabel}
        onRetry={onRetry}
        onSignOut={() => void endSession()}
        onSwitchWorkspace={servers?.openChooser}
        onWorkOffline={cached === null ? undefined : workOffline}
      />
    );
  }
  if (
    session.isPending ||
    !isAuthenticated ||
    workspaces === undefined ||
    currentUser === undefined ||
    currentUser === null
  ) {
    const status =
      slow && effectiveWorkspaceName !== "" ? (
        <>
          Reaching {effectiveWorkspaceName}
          {hostLabel === undefined || hostLabel === "" ? null : (
            <span className={styles.hostMono}> {hostLabel}</span>
          )}
          …
        </>
      ) : undefined;
    // A session is known (a remembered profile and a stored session): draw the shell's own
    // geometry. Otherwise there may be nothing to show, and a skeleton would promise a workspace.
    return cached !== null && !noStoredSession ? (
      <AppShellSkeleton status={status} />
    ) : (
      <BootSplash status={status} />
    );
  }
  const openWorkspace = (workspaceId: string) => openWorkspaceFor(currentUser._id, workspaceId);
  // A different account on the same gate never renders or queries the previous account's flow.
  const renderFlow = ownerChanged ? ({ kind: "auto" } as const) : flow;
  const renderProgress = ownerChanged
    ? initialOnboardingProgress(activeUserId)
    : onboardingProgress;
  const showsOnboarding =
    renderFlow.kind === "onboarding" || (renderFlow.kind === "auto" && workspaces.length === 0);
  if (showsOnboarding) {
    const hadWorkspaces = renderFlow.kind === "onboarding" ? renderFlow.hadWorkspaces : false;
    return withKeychainBanner(
      <DesktopOnboarding
        sessionName={
          typeof (currentUser as { name?: unknown }).name === "string"
            ? String((currentUser as { name?: string }).name)
            : ""
        }
        email={sessionEmail(session.data)}
        webUrl={web}
        siteUrl={siteUrl}
        hasWorkspaces={hadWorkspaces}
        progress={renderProgress}
        onProgressChange={setOnboardingProgress}
        onSignOut={endSession}
        onBack={hadWorkspaces ? () => setFlow({ kind: "picker" }) : undefined}
        onComplete={({ workspaceId }) => openWorkspace(workspaceId)}
      />,
    );
  }
  const picker = (
    <WorkspacePicker
      workspaces={workspaces}
      webUrl={web}
      serverProfileId={serverProfileId}
      email={sessionEmail(session.data)}
      onSignOut={() => void endSession()}
      onCreate={() => startOnboarding(true)}
      onSelect={openWorkspace}
    />
  );
  return withKeychainBanner(picker);
}
