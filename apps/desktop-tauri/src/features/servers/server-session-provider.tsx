import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { commands } from "@/bindings";
import {
  completeAuthCallback,
  createPendingOAuthStore,
  parseDeepLink,
  startGoogleSignIn,
  type PendingOAuthStore,
  type SocialSignInClient,
} from "@/lib/deep-link";
import { formatErrorMessage } from "@/lib/auth-session-store";
import { oauthErrorNotice } from "@/lib/oauth-errors";
import { createServerProfile, type ServerProfile } from "@/lib/server-profile";
import type { ServerRegistry } from "@/lib/server-registry";
import type { ServerRuntime, ServerRuntimeManager } from "@/lib/server-runtime";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import styles from "./servers.module.css";
import { BootSplash } from "@/features/boot/boot-splash";
import { AddServerPanel } from "./add-server-panel";
import { HostTrustCard, type JoinRequest, type TrustedServer } from "./host-trust-card";
import { ServerSwitcherDialog } from "./server-switcher";
import {
  ServersContext,
  type GoogleFailure,
  type PendingInvite,
  type ServersApi,
} from "./servers-context";
import { noteActionBus } from "@/features/notes/note-action-bus";
import { useDeepLinks, type DeepLinkSource } from "./use-deep-links";

export interface ServerSessionProviderProps {
  registry: ServerRegistry;
  manager: ServerRuntimeManager;
  /** Renders the signed-in app for the active server. Remounted whenever the server changes. */
  children: (runtime: ServerRuntime) => ReactNode;
  pending?: PendingOAuthStore;
  /** Opens the system browser; defaults to the Rust `open_external_url` command. */
  openExternal?: (url: string) => Promise<void>;
  /** Opens the sign-in loopback listener; defaults to the Rust `oauth_loopback_start` command. */
  startLoopback?: (state: string) => Promise<number>;
  deepLinkSource?: DeepLinkSource;
  fetchImpl?: typeof fetch;
}

const defaultOpenExternal = async (url: string): Promise<void> => {
  await commands.openExternalUrl(url);
};

const defaultStartLoopback = (state: string): Promise<number> => commands.oauthLoopbackStart(state);

/** Records which account last signed in on a server, so the switcher can tell accounts apart. */
function LastEmailRecorder({
  runtime,
  registry,
}: {
  runtime: ServerRuntime;
  registry: ServerRegistry;
}) {
  const session = runtime.auth.authClient.useSession();
  const data: unknown = session.data;
  const email =
    typeof data === "object" && data !== null && "user" in data
      ? ((data as { user?: { email?: unknown } }).user?.email ?? null)
      : null;
  const profileId = runtime.profile.id;
  useEffect(() => {
    if (typeof email !== "string" || email === "") return;
    if (registry.get(profileId)?.lastEmail === email) return;
    registry.update(profileId, { lastEmail: email });
  }, [email, profileId, registry]);
  return null;
}

/**
 * Owns which server the window talks to. It keeps the active server's Convex client, Better Auth
 * client and keychain-backed session store, swaps all three when the member switches (closing the
 * previous Convex client), and routes `rumik://` links: a browser sign-in callback completes a
 * session, an invite opens the Host-Trust gate.
 */
export function ServerSessionProvider({
  registry,
  manager,
  children,
  pending: pendingProp,
  openExternal = defaultOpenExternal,
  startLoopback = defaultStartLoopback,
  deepLinkSource,
  fetchImpl,
}: ServerSessionProviderProps) {
  const snapshot = useSyncExternalStore(registry.subscribe, registry.getSnapshot);
  const pending = useMemo(() => pendingProp ?? createPendingOAuthStore(), [pendingProp]);
  const activeServerId = snapshot.activeServerId;

  const [runtime, setRuntime] = useState<ServerRuntime | null>(null);
  const previousServerId = useRef<string | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [joinRequest, setJoinRequest] = useState<JoinRequest | null>(null);
  const [pendingInvite, setPendingInvite] = useState<PendingInvite | null>(null);
  const [signInSignal, setSignInSignal] = useState(0);
  const [googleFailure, setGoogleFailure] = useState<GoogleFailure | null>(null);
  const failureCount = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  // The active server could not be opened: say so with a way out, instead of a splash for good.
  const [openFailure, setOpenFailure] = useState<string | null>(null);
  const [openAttempt, setOpenAttempt] = useState(0);

  // Acquire the active server's runtime; release the previous one only once the new one is ready,
  // so the old Convex client closes exactly once and never under a re-acquire.
  useEffect(() => {
    if (activeServerId === null) {
      setRuntime(null);
      return;
    }
    const profile = registry.get(activeServerId);
    if (profile === null) return;
    let cancelled = false;
    setOpenFailure(null);
    manager.acquire(profile).then(
      (next) => {
        if (cancelled) return;
        setRuntime(next);
        const previous = previousServerId.current;
        previousServerId.current = next.profile.id;
        if (previous !== null && previous !== next.profile.id) void manager.release(previous);
      },
      (error: unknown) => {
        if (!cancelled) setOpenFailure(formatErrorMessage(error));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [activeServerId, manager, registry, openAttempt]);

  const current = runtime !== null && runtime.profile.id === activeServerId ? runtime : null;

  const handleDeepLink = useCallback(
    async (raw: string): Promise<void> => {
      const parsed = parseDeepLink(raw);
      if (!parsed.ok) {
        setNotice(parsed.reason);
        return;
      }
      const { link } = parsed;
      if (link.kind === "join") {
        setJoinRequest({ serverOrigin: link.serverOrigin, inviteToken: link.inviteToken });
        return;
      }

      // A Quick Notes shortcut or link: the signed-in shell acts on it (or holds it until there is one).
      if (link.kind === "notes") {
        noteActionBus.request(link.action);
        return;
      }

      if (link.kind === "auth-error") {
        // Same nonce rule as a session: a failure this window did not start is not shown.
        if (!pending.consume(link.profileId, link.state)) {
          setNotice("That sign-in was not started from this window, so it was ignored.");
          return;
        }
        failureCount.current += 1;
        setGoogleFailure({
          id: failureCount.current,
          profileId: link.profileId,
          ...oauthErrorNotice(link.code),
        });
        // The browser is open on an error page; bring the person to the sign-in screen of that server.
        if (registry.get(link.profileId) !== null) registry.setActive(link.profileId);
        return;
      }

      const profile = registry.get(link.profileId);
      let target: ServerRuntime | null = null;
      try {
        target = profile === null ? null : await manager.acquire(profile);
      } catch (error: unknown) {
        setNotice(`Could not open this server: ${formatErrorMessage(error)}`);
        return;
      }
      const store = target?.auth.sessionStore ?? null;
      const outcome = await completeAuthCallback({
        link,
        profile,
        pending,
        session:
          store === null
            ? null
            : {
                storagePrefix: store.storagePrefix,
                storage: store.storage,
                allowWrites: () => store.allowWrites(),
                flush: () => store.flush(),
              },
        fetchImpl,
        onSessionStored: () => {
          (
            target?.auth.authClient as { updateSession?: () => void } | undefined
          )?.updateSession?.();
        },
      });
      if (outcome.ok) {
        setGoogleFailure(null);
        setSignInSignal((value) => value + 1);
        registry.setActive(link.profileId);
      } else {
        setNotice(outcome.message);
        if (profile !== null && registry.getSnapshot().activeServerId !== profile.id) {
          void manager.release(profile.id);
        }
      }
    },
    [fetchImpl, manager, pending, registry],
  );

  useDeepLinks((url) => void handleDeepLink(url), deepLinkSource);

  const trust = useCallback(
    (server: TrustedServer): void => {
      const known = registry
        .getSnapshot()
        .profiles.find(
          (profile) =>
            profile.convexSiteUrl === server.convexSiteUrl &&
            profile.convexUrl === server.convexUrl,
        );
      let profile: ServerProfile;
      if (known) {
        profile = known;
      } else {
        profile = createServerProfile({
          id: registry.uniqueId(server.label),
          label: server.label,
          kind: "invited",
          convexUrl: server.convexUrl,
          convexSiteUrl: server.convexSiteUrl,
        });
        registry.add(profile);
      }
      setPendingInvite({ profileId: profile.id, token: server.request.inviteToken });
      registry.setActive(profile.id);
      setJoinRequest(null);
      setSwitcherOpen(false);
    },
    [registry],
  );

  const addServer = useCallback(
    (profile: ServerProfile): void => {
      registry.add(profile);
      registry.setActive(profile.id);
      setSwitcherOpen(false);
    },
    [registry],
  );

  const api = useMemo<ServersApi>(
    () => ({
      profiles: snapshot.profiles,
      activeServerId,
      openSwitcher: () => setSwitcherOpen(true),
      startGoogleSignIn: async () => {
        if (current === null) throw new Error("No server is open.");
        return startGoogleSignIn({
          profile: current.profile,
          authClient: current.auth.authClient as unknown as SocialSignInClient,
          pending,
          openExternal,
          startLoopback,
        });
      },
      completeSignInFromLink: async (raw: string) => {
        const parsed = parseDeepLink(raw.trim());
        if (
          parsed.ok &&
          parsed.link.kind !== "auth-callback" &&
          parsed.link.kind !== "auth-error"
        ) {
          setNotice("That is not a sign-in link. Copy the link the browser page shows.");
          return;
        }
        await handleDeepLink(raw.trim());
      },
      signInSignal,
      googleFailure,
      clearGoogleFailure: () => setGoogleFailure(null),
      pendingInvite,
      clearPendingInvite: () => setPendingInvite(null),
      reportError: setNotice,
    }),
    [
      snapshot.profiles,
      activeServerId,
      current,
      pending,
      openExternal,
      startLoopback,
      handleDeepLink,
      signInSignal,
      googleFailure,
      pendingInvite,
    ],
  );

  let body: ReactNode;
  if (activeServerId === null) {
    body = (
      <div className={styles.entry}>
        <AddServerPanel uniqueId={registry.uniqueId} onJoin={setJoinRequest} onAdd={addServer} />
      </div>
    );
  } else if (current === null && openFailure !== null) {
    const failed = registry.get(activeServerId);
    body = (
      <div className={styles.entry}>
        <Card title="Could not open this server">
          <p role="alert">
            {failed === null ? "This server" : failed.label} did not open: {openFailure}
          </p>
          <div className={styles.stack}>
            <Button type="button" onClick={() => setOpenAttempt((attempt) => attempt + 1)}>
              Retry
            </Button>
            <Button type="button" variant="secondary" onClick={() => setSwitcherOpen(true)}>
              Switch server
            </Button>
          </div>
        </Card>
      </div>
    );
  } else if (current === null) {
    body = <BootSplash />;
  } else {
    body = (
      <Fragment key={current.profile.id}>
        {children(current)}
        <LastEmailRecorder runtime={current} registry={registry} />
      </Fragment>
    );
  }

  return (
    <ServersContext.Provider value={api}>
      {body}
      {switcherOpen ? (
        <ServerSwitcherDialog
          profiles={snapshot.profiles}
          activeServerId={activeServerId}
          uniqueId={registry.uniqueId}
          onSwitch={(id) => registry.setActive(id)}
          onRemove={(id) => manager.remove(id)}
          onJoin={(request) => {
            setSwitcherOpen(false);
            setJoinRequest(request);
          }}
          onAdd={addServer}
          onClose={() => setSwitcherOpen(false)}
        />
      ) : null}
      {joinRequest !== null ? (
        <HostTrustCard
          request={joinRequest}
          onTrust={trust}
          onCancel={() => setJoinRequest(null)}
        />
      ) : null}
      {notice !== null ? (
        <div role="alert" className={`${styles.error} ${styles.notice}`}>
          <span>{notice}</span>
          <Button type="button" variant="ghost" onClick={() => setNotice(null)}>
            Dismiss
          </Button>
        </div>
      ) : null}
    </ServersContext.Provider>
  );
}
