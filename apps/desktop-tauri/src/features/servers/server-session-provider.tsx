import {
  Fragment,
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { ConvexHttpClient } from "convex/browser";
import { api } from "@rumik/convex-api/convex/_generated/api";
import {
  createIdentityCache,
  deriveConvexCloudUrl,
  fetchDeploymentIdentity,
  IDENTITY_CACHE_MAX_AGE_MS,
  parseJoinInput,
  resolveDisplayMode,
  type DeploymentIdentity,
  type DeploymentMode,
  type ParsedJoinLink,
} from "@rumik/application/byoc";
import type { InviteAccountInput, InvitePreview } from "@rumik/web-ui";
import { commands } from "@/bindings";
import {
  completeAuthCallback,
  createPendingOAuthStore,
  parseDeepLink,
  startGoogleSignIn,
  type DeepLink,
  type PendingOAuthStore,
  type SocialSignInClient,
} from "@/lib/deep-link";
import { formatErrorMessage } from "@/lib/auth-session-store";
import { signInErrorMessage, signUpErrorMessage, oauthErrorNotice } from "@/lib/oauth-errors";
import {
  createDefaultServerProfile,
  createServerProfile,
  serverHost,
  type ServerKind,
  type ServerProfile,
} from "@/lib/server-profile";
import type { ServerRegistry } from "@/lib/server-registry";
import type { ServerRuntime, ServerRuntimeManager } from "@/lib/server-runtime";
import { Button } from "@/ui/button";
import { Card } from "@/ui/card";
import styles from "./servers.module.css";
import { BootSplash } from "@/features/boot/boot-splash";
import { readLastProfile } from "@/features/account/account-storage";
import { inReplicaOrder } from "@/lib/replica-lifecycle";
import { signOutServerSession } from "@/features/account/account-actions";
import { noteActionBus } from "@/features/notes/note-action-bus";
import { useOpenNoteRequests, type OpenNoteSource } from "@/features/notes/use-open-note-requests";
import {
  INITIAL_PRE_SESSION_STATE,
  initialScreen,
  preSessionReducer,
  preSessionReturnTarget,
  profileDisplayMode,
  signInHasWorkspace,
  TRUSTED_CLOUD_ORIGIN,
  type InviteRequest,
  type PreSessionReturn,
} from "./pre-session-state";
import { PreSessionScreens } from "./pre-session-screens";
import {
  ServersContext,
  type GoogleFailure,
  type GoogleHandoff,
  type PendingInvite,
  type ServersApi,
} from "./servers-context";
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
  openNoteSource?: OpenNoteSource;
  fetchImpl?: typeof fetch;
  /** Returns the invitation preview; tests inject the network boundary here. */
  previewInvitation?: (convexUrl: string, token: string) => Promise<InvitePreview | null>;
  /** Counts unsynced outbox rows of a profile's last workspace; tests inject this boundary. */
  readUnsyncedCount?: (profile: ServerProfile) => Promise<number>;
  trustedCloudOrigin?: string;
}

const defaultOpenExternal = async (url: string): Promise<void> => {
  await commands.openExternalUrl(url);
};

const defaultStartLoopback = (state: string): Promise<number> => commands.oauthLoopbackStart(state);

/**
 * Opens the profile's last replica, counts its outbox and closes it. A read failure counts as one
 * unknown unsynced change so removal still asks before wiping data; the Rust replica holds one
 * open profile at a time, so callers run this one profile after another, never in parallel.
 */
async function defaultReadUnsyncedCount(profile: ServerProfile): Promise<number> {
  const last = readLastProfile(profile.id);
  if (last === null) return 0;
  try {
    return await inReplicaOrder(async () => {
      let key: string | null = null;
      try {
        key = await commands.replicaOpen(profile.convexUrl, last.userId, last.workspaceId);
        const items = await commands.replicaListOutbox(key);
        return items.length;
      } finally {
        if (key !== null) await commands.replicaClose(key).catch(() => undefined);
      }
    });
  } catch (error) {
    console.warn(`[servers] could not count unsynced changes for ${profile.id}`, error);
    return 1;
  }
}

async function defaultPreviewInvitation(
  convexUrl: string,
  token: string,
): Promise<InvitePreview | null> {
  const client = new ConvexHttpClient(convexUrl);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw: unknown = await Promise.race([
      client.query(api.invitations.previewInvitation, { token }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("The workspace did not answer in time.")),
          10_000,
        );
      }),
    ]);
    return normalizeInvitePreview(raw);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function normalizeInvitePreview(raw: unknown): InvitePreview | null {
  if (raw === null || raw === undefined || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (typeof record.workspaceName !== "string" || typeof record.role !== "string") return null;
  const teamNames = Array.isArray(record.teamNames)
    ? record.teamNames.filter((name): name is string => typeof name === "string")
    : [];
  return {
    workspaceName: record.workspaceName,
    role: record.role,
    invitedByName: typeof record.invitedByName === "string" ? record.invitedByName : "",
    emailHint: typeof record.emailHint === "string" ? record.emailHint : "",
    expired: record.expired === true,
    teamNames,
  };
}

function sameOrigin(a: string, b: string): boolean {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return a === b;
  }
}

function profileForOrigin(
  profiles: readonly ServerProfile[],
  origin: string,
): ServerProfile | null {
  return profiles.find((profile) => sameOrigin(profile.convexSiteUrl, origin)) ?? null;
}

function hostOfOrigin(origin: string): string {
  try {
    return new URL(origin).host;
  } catch {
    return origin;
  }
}

function provenanceTarget(origin: string): string {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return hostOfOrigin(origin);
  }
  if (url.protocol === "https:" && url.port === "" && url.hostname.endsWith(".convex.site")) {
    const slug = url.hostname.slice(0, -".convex.site".length);
    if (slug !== "") return slug;
  }
  return hostOfOrigin(origin);
}

function inviteRequestFromLink(link: ParsedJoinLink): InviteRequest {
  return {
    serverOrigin: link.server.origin,
    host: link.server.host,
    inviteToken: link.token,
    derivedConvexUrl: link.derivedConvexUrl,
    openedFromTarget: provenanceTarget(link.server.origin),
  };
}

function inviteRequestFromDeepLink(link: Extract<DeepLink, { kind: "join" }>): InviteRequest {
  return {
    serverOrigin: link.serverOrigin,
    host: hostOfOrigin(link.serverOrigin),
    inviteToken: link.inviteToken,
    derivedConvexUrl: link.derivedConvexUrl,
    openedFromTarget: provenanceTarget(link.serverOrigin),
  };
}

/** Records which account last signed in on a server, so the chooser can tell accounts apart. */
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
    if (registry.get(profileId) === null) return;
    registry.update(profileId, { lastEmail: email });
  }, [email, profileId, registry]);
  return null;
}

/**
 * Owns which workspace the window talks to. It keeps the active profile's Convex client, Better
 * Auth client and keychain-backed session store, swaps all three when the member switches, runs
 * the pre-session screen state machine (sign-in, chooser, Join, Invite) and its effects, and
 * routes `rumik://` links: a browser callback completes a session, a join link previews an invite
 * without writing until a confirming button is pressed, and notes actions reach the note bus.
 */
export function ServerSessionProvider({
  registry,
  manager,
  children,
  pending: pendingProp,
  openExternal = defaultOpenExternal,
  startLoopback = defaultStartLoopback,
  deepLinkSource,
  openNoteSource,
  fetchImpl,
  previewInvitation,
  readUnsyncedCount,
  trustedCloudOrigin = TRUSTED_CLOUD_ORIGIN,
}: ServerSessionProviderProps) {
  const snapshot = useSyncExternalStore(registry.subscribe, registry.getSnapshot);
  const pending = useMemo(() => pendingProp ?? createPendingOAuthStore(), [pendingProp]);
  const identityCache = useMemo(() => createIdentityCache(localStorage), []);
  const preview = previewInvitation ?? defaultPreviewInvitation;
  const countUnsynced = readUnsyncedCount ?? defaultReadUnsyncedCount;
  const activeServerId = snapshot.activeServerId;
  const activeProfile = snapshot.profiles.find((profile) => profile.id === activeServerId) ?? null;

  const [runtime, setRuntime] = useState<ServerRuntime | null>(null);
  const previousServerId = useRef<string | null>(null);
  const [preSession, dispatch] = useReducer(preSessionReducer, INITIAL_PRE_SESSION_STATE);
  const preSessionRef = useRef(preSession);
  preSessionRef.current = preSession;
  const [bootstrapped, setBootstrapped] = useState(false);
  const [sessions, setSessions] = useState<Record<string, boolean>>({});
  const refreshSessionStatus = useCallback(
    (profileId: string): void => {
      void manager
        .hasStoredSession(profileId)
        .then((has) =>
          setSessions((previous) =>
            previous[profileId] === has ? previous : { ...previous, [profileId]: has },
          ),
        )
        .catch(() => undefined);
    },
    [manager],
  );
  const [unsyncedCounts, setUnsyncedCounts] = useState<Record<string, number>>({});
  const [pendingInvite, setPendingInvite] = useState<PendingInvite | null>(null);
  const [signInSignal, setSignInSignal] = useState(0);
  const [googleFailure, setGoogleFailure] = useState<GoogleFailure | null>(null);
  const [googleHandoff, setGoogleHandoff] = useState<GoogleHandoff | null>(null);
  const failureCount = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  // The active server could not be opened: say so with a way out, instead of a splash for good.
  const [openFailure, setOpenFailure] = useState<string | null>(null);
  const [openAttempt, setOpenAttempt] = useState(0);
  const requestSeq = useRef(0);
  const inviteReturnProfileRef = useRef<string | null>(null);

  // A staged invite belongs to one profile; switching to another profile drops it.
  useEffect(() => {
    if (pendingInvite !== null && pendingInvite.profileId !== activeServerId) {
      setPendingInvite(null);
    }
  }, [activeServerId, pendingInvite]);

  // With no stored workspace there is no sign-in to show; offer Join instead of a splash.
  useEffect(() => {
    if (bootstrapped && activeServerId === null && preSession.screen === "signin") {
      dispatch({
        type: "showJoin",
        returnTo: { screen: "signin", hasWorkspace: false },
      });
    }
  }, [activeServerId, bootstrapped, preSession.screen]);

  // Pick the launch screen once from the stored profiles and their hydrated keychain status.
  useEffect(() => {
    let cancelled = false;
    const profiles = registry.getSnapshot().profiles;
    if (profiles.length === 0) {
      dispatch({
        type: "showJoin",
        returnTo: { screen: "signin", hasWorkspace: false },
      });
      setBootstrapped(true);
      return;
    }
    void Promise.all(
      profiles.map(async (profile) => {
        const has = await manager.hasStoredSession(profile.id).catch(() => false);
        return [profile.id, has] as const;
      }),
    ).then((entries) => {
      if (cancelled) return;
      const status = Object.fromEntries(entries);
      setSessions(status);
      const screen = initialScreen(profiles, (id) => status[id] === true);
      const alreadyNavigated =
        preSessionRef.current.screen === "invite" ||
        preSessionRef.current.screen === "join" ||
        preSessionRef.current.screen === "choose";
      if (!alreadyNavigated) {
        if (screen === "choose") {
          dispatch({ type: "showChoose" });
        } else {
          const activeId = registry.getSnapshot().activeServerId;
          const active = activeId === null ? null : registry.get(activeId);
          dispatch({
            type: "showSignin",
            hasWorkspace: signInHasWorkspace(active, profiles.length),
          });
        }
      }
      setBootstrapped(true);
    });
    return () => {
      cancelled = true;
    };
  }, [manager, registry]);

  // Acquire the active server's runtime; release the previous one only once the new one is ready,
  // so the old Convex client closes exactly once and never under a re-acquire.
  useEffect(() => {
    if (activeServerId === null) {
      previousServerId.current = null;
      setRuntime(null);
      return;
    }
    const profile = registry.get(activeServerId);
    if (profile === null) return;
    let cancelled = false;
    setOpenFailure(null);
    manager.acquire(profile).then(
      (next) => {
        if (cancelled) {
          if (registry.getSnapshot().activeServerId !== next.profile.id) {
            void manager.release(next.profile.id);
          }
          return;
        }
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

  const identityRefreshing = useRef(new Set<string>());
  const activeProfileId = activeProfile?.id ?? null;
  const activeProfileOrigin = activeProfile?.convexSiteUrl ?? "";
  const activeProfileFetchedAt = activeProfile?.identityFetchedAt;
  // Refresh the active workspace's `rumik.json` in the background when missing or stale. Only
  // identity fields re-run this effect: lastEmail or cachedWorkspaces changes must not cancel it.
  useEffect(() => {
    if (activeProfileId === null || activeProfileOrigin === "" || preSession.screen !== "signin") {
      return;
    }
    const origin = activeProfileOrigin;
    const fetchedAtBefore = activeProfileFetchedAt;
    const now = Date.now();
    const stale =
      fetchedAtBefore === undefined || now - fetchedAtBefore > IDENTITY_CACHE_MAX_AGE_MS;
    if (!stale) return;
    const refreshKey = `${activeProfileId}:${fetchedAtBefore ?? "never"}`;
    if (identityRefreshing.current.has(refreshKey)) return;
    identityRefreshing.current.add(refreshKey);
    let cancelled = false;
    void fetchDeploymentIdentity(origin, { fetchImpl })
      .then((result) => {
        if (cancelled) return;
        const apply = (identity: DeploymentIdentity, fetchedAt: number): void => {
          const mode = resolveDisplayMode(identity, origin, [trustedCloudOrigin]);
          if (registry.get(activeProfileId) === null) return;
          registry.update(activeProfileId, {
            label: identity.name,
            mode,
            logoUrl: identity.logoUrl,
            authMethods: identity.authMethods,
            signup: identity.signup,
            webUrl: identity.webUrl ?? null,
            identityFetchedAt: fetchedAt,
          });
        };
        if (result.ok) {
          identityCache.write(origin, result.identity, result.fetchedAt);
          apply(result.identity, result.fetchedAt);
        } else if (fetchedAtBefore === undefined) {
          const cached = identityCache.read(origin);
          if (cached !== null) apply(cached.identity, cached.fetchedAt);
        }
      })
      .catch((error) => {
        console.warn(`[servers] could not refresh the identity of ${activeProfileId}`, error);
      });
    return () => {
      cancelled = true;
      identityRefreshing.current.delete(refreshKey);
    };
  }, [
    activeProfileFetchedAt,
    activeProfileId,
    activeProfileOrigin,
    fetchImpl,
    identityCache,
    preSession.screen,
    registry,
    trustedCloudOrigin,
  ]);

  // When the app opens the chooser, hydrate session status and count unsynced changes one profile
  // at a time: the Rust replica keeps only one profile open.
  useEffect(() => {
    if (preSession.screen !== "choose") return;
    let cancelled = false;
    const profiles = registry.getSnapshot().profiles;
    void (async () => {
      const nextSessions: Record<string, boolean> = {};
      const nextUnsynced: Record<string, number> = {};
      for (const profile of profiles) {
        const has = await manager.hasStoredSession(profile.id).catch(() => false);
        if (cancelled) return;
        let unsynced = 1;
        try {
          unsynced = await countUnsynced(profile);
        } catch (error) {
          console.warn(`[servers] could not count unsynced changes for ${profile.id}`, error);
        }
        if (cancelled) return;
        nextSessions[profile.id] = has;
        nextUnsynced[profile.id] = unsynced;
      }
      setSessions((previous) => ({ ...previous, ...nextSessions }));
      setUnsyncedCounts(nextUnsynced);
    })();
    return () => {
      cancelled = true;
    };
  }, [countUnsynced, manager, preSession.screen, registry, snapshot.profiles]);

  const current = runtime !== null && runtime.profile.id === activeServerId ? runtime : null;
  const currentView = useMemo<ServerRuntime | null>(
    () =>
      current === null
        ? null
        : activeProfile === null
          ? current
          : { ...current, profile: activeProfile },
    [activeProfile, current],
  );

  const startGoogleFor = useCallback(
    async (profile: ServerProfile, targetRuntime: ServerRuntime): Promise<string> => {
      setGoogleFailure(null);
      setGoogleHandoff(null);
      try {
        const url = await startGoogleSignIn({
          profile,
          authClient: targetRuntime.auth.authClient as unknown as SocialSignInClient,
          pending,
          openExternal,
          startLoopback,
        });
        setGoogleHandoff({ profileId: profile.id, authUrl: url, browserOpened: true });
        return url;
      } catch (error) {
        setGoogleHandoff(null);
        throw error;
      }
    },
    [openExternal, pending, startLoopback],
  );

  const saveAndActivate = useCallback(
    (input: {
      readonly existing: ServerProfile | null;
      readonly identity: DeploymentIdentity;
      readonly deploymentOrigin: string;
      readonly host: string;
      readonly derivedConvexUrl: string | null;
      readonly kind: ServerKind;
      readonly displayMode: DeploymentMode;
      readonly fetchedAt?: number;
    }): ServerProfile => {
      const convexUrl =
        input.identity.convexUrl ??
        input.derivedConvexUrl ??
        deriveConvexCloudUrl(input.deploymentOrigin) ??
        input.existing?.convexUrl;
      if (convexUrl === undefined || convexUrl === "") {
        throw new Error("This workspace did not publish its Convex address.");
      }
      const fetchedAt = input.fetchedAt ?? Date.now();
      const shared = {
        label: input.identity.name,
        mode: input.displayMode,
        logoUrl: input.identity.logoUrl,
        authMethods: input.identity.authMethods,
        signup: input.identity.signup,
        identityFetchedAt: fetchedAt,
      } as const;
      let profile: ServerProfile;
      if (input.existing !== null) {
        registry.update(input.existing.id, {
          ...shared,
          webUrl: input.identity.webUrl ?? null,
        });
        const updated = registry.get(input.existing.id);
        if (updated === null) throw new Error("This workspace is no longer on this device.");
        profile = updated;
      } else {
        profile = createServerProfile({
          id: registry.uniqueId(input.identity.name),
          kind: input.kind,
          convexUrl,
          convexSiteUrl: input.deploymentOrigin,
          ...shared,
          ...(input.identity.webUrl ? { webUrl: input.identity.webUrl } : {}),
        });
        registry.add(profile);
      }
      registry.setActive(profile.id);
      identityCache.write(input.deploymentOrigin, input.identity, fetchedAt);
      return profile;
    },
    [identityCache, registry],
  );

  const invitePreview = useCallback(
    async (request: InviteRequest, identity: DeploymentIdentity): Promise<InvitePreview | null> => {
      const convexUrl =
        identity.convexUrl ??
        request.derivedConvexUrl ??
        deriveConvexCloudUrl(request.serverOrigin);
      if (convexUrl === null) throw new Error("This workspace did not publish its Convex address.");
      return preview(convexUrl, request.inviteToken);
    },
    [preview],
  );

  const startInvite = useCallback(
    async (request: InviteRequest, returnTo: PreSessionReturn): Promise<void> => {
      const seq = ++requestSeq.current;
      // Keep the workspace that was active before the Invite screen opened: a second link while
      // that screen is still open must not replace the Back target with the invited workspace.
      if (preSessionRef.current.screen !== "invite") {
        inviteReturnProfileRef.current = registry.getSnapshot().activeServerId;
      }
      setPendingInvite(null);
      setGoogleHandoff(null);
      setGoogleFailure(null);
      const existing = profileForOrigin(registry.getSnapshot().profiles, request.serverOrigin);
      dispatch({
        type: "inviteStarted",
        request,
        returnTo,
        targetProfileId: existing?.id ?? null,
      });
      const result = await fetchDeploymentIdentity(request.serverOrigin, { fetchImpl });
      if (seq !== requestSeq.current || preSessionRef.current.screen !== "invite") return;
      if (!result.ok) {
        dispatch({ type: "inviteUnreachable" });
        return;
      }
      const displayMode = resolveDisplayMode(result.identity, request.serverOrigin, [
        trustedCloudOrigin,
      ]);
      dispatch({
        type: "inviteIdentityLoaded",
        identity: result.identity,
        displayMode,
      });
      try {
        const loadedPreview = await invitePreview(request, result.identity);
        if (seq !== requestSeq.current || preSessionRef.current.screen !== "invite") return;
        dispatch({ type: "invitePreviewLoaded", preview: loadedPreview });
      } catch {
        if (seq !== requestSeq.current || preSessionRef.current.screen !== "invite") return;
        dispatch({ type: "inviteUnreachable" });
      }
    },
    [fetchImpl, invitePreview, registry, trustedCloudOrigin],
  );

  const findJoin = useCallback(
    async (raw: string): Promise<void> => {
      const seq = ++requestSeq.current;
      dispatch({ type: "joinProbe" });
      let parsed;
      try {
        parsed = parseJoinInput(raw);
      } catch {
        dispatch({ type: "joinNotFound" });
        return;
      }
      if (parsed.kind === "invite") {
        const link = parsed.link;
        const result = await fetchDeploymentIdentity(link.server.origin, { fetchImpl });
        if (seq !== requestSeq.current || preSessionRef.current.screen !== "join") return;
        if (!result.ok) {
          dispatch({ type: "joinNotFound" });
          return;
        }
        const request = inviteRequestFromLink(link);
        let loadedPreview: InvitePreview | null;
        try {
          loadedPreview = await invitePreview(request, result.identity);
        } catch {
          if (seq === requestSeq.current && preSessionRef.current.screen === "join") {
            dispatch({ type: "joinNotFound" });
          }
          return;
        }
        if (seq !== requestSeq.current || preSessionRef.current.screen !== "join") return;
        inviteReturnProfileRef.current = registry.getSnapshot().activeServerId;
        const displayMode = resolveDisplayMode(result.identity, link.server.origin, [
          trustedCloudOrigin,
        ]);
        const currentState = preSessionRef.current;
        const returnTo =
          currentState.screen === "join"
            ? currentState.returnTo
            : preSessionReturnTarget(currentState);
        const existing = profileForOrigin(registry.getSnapshot().profiles, link.server.origin);
        dispatch({
          type: "inviteStarted",
          request,
          returnTo,
          targetProfileId: existing?.id ?? null,
        });
        dispatch({
          type: "inviteIdentityLoaded",
          identity: result.identity,
          displayMode,
        });
        dispatch({ type: "invitePreviewLoaded", preview: loadedPreview });
        return;
      }
      const origin = parsed.server.origin;
      const result = await fetchDeploymentIdentity(origin, { fetchImpl });
      if (seq !== requestSeq.current || preSessionRef.current.screen !== "join") return;
      if (!result.ok) {
        dispatch({ type: "joinNotFound" });
        return;
      }
      const displayMode = resolveDisplayMode(result.identity, origin, [trustedCloudOrigin]);
      dispatch({
        type: "joinFound",
        result: {
          identity: result.identity,
          deploymentOrigin: origin,
          displayMode,
          host: parsed.server.host,
        },
      });
    },
    [fetchImpl, invitePreview, registry, trustedCloudOrigin],
  );

  const continueJoin = useCallback((): void => {
    requestSeq.current += 1;
    inviteReturnProfileRef.current = null;
    const currentState = preSessionRef.current;
    if (currentState.screen !== "join" || currentState.lookup.status !== "found") return;
    const found = currentState.lookup;
    const existing = profileForOrigin(registry.getSnapshot().profiles, found.deploymentOrigin);
    try {
      const profile = saveAndActivate({
        existing,
        identity: found.identity,
        deploymentOrigin: found.deploymentOrigin,
        host: found.host,
        derivedConvexUrl: deriveConvexCloudUrl(found.deploymentOrigin),
        kind: found.displayMode === "cloud" ? "trial" : "self-hosted",
        displayMode: found.displayMode,
      });
      setSessions((previous) => ({
        ...previous,
        [profile.id]: previous[profile.id] ?? false,
      }));
      dispatch({ type: "showSignin", hasWorkspace: true });
    } catch {
      dispatch({ type: "joinNotFound" });
    }
  }, [registry, saveAndActivate]);

  const ensureInviteProfile = useCallback(
    async (
      seq: number,
    ): Promise<{
      profile: ServerProfile;
      runtime: ServerRuntime;
    } | null> => {
      const currentState = preSessionRef.current;
      if (
        currentState.screen !== "invite" ||
        currentState.invite.phase !== "ready" ||
        currentState.invite.identity === null
      ) {
        return null;
      }
      const { request, identity, displayMode } = currentState.invite;
      const existing = profileForOrigin(registry.getSnapshot().profiles, request.serverOrigin);
      try {
        const profile = saveAndActivate({
          existing,
          identity,
          deploymentOrigin: request.serverOrigin,
          host: request.host,
          derivedConvexUrl: request.derivedConvexUrl,
          kind: "invited",
          displayMode,
        });
        if (profile.id !== currentState.invite.targetProfileId) {
          dispatch({ type: "inviteTargetProfile", profileId: profile.id });
        }
        setSessions((previous) => ({
          ...previous,
          [profile.id]: previous[profile.id] ?? false,
        }));
        const targetRuntime = await manager.acquire(profile);
        if (seq !== requestSeq.current) return null;
        return { profile, runtime: targetRuntime };
      } catch (error) {
        if (seq === requestSeq.current) {
          dispatch({ type: "inviteError", message: formatErrorMessage(error) });
        }
        return null;
      }
    },
    [manager, registry, saveAndActivate],
  );

  const inviteCreateAccount = useCallback(
    async (input: InviteAccountInput): Promise<void> => {
      const seq = ++requestSeq.current;
      dispatch({ type: "inviteBusy", busy: true });
      dispatch({ type: "inviteError", message: null });
      dispatch({ type: "inviteNotice", message: null });
      try {
        const currentState = preSessionRef.current;
        if (currentState.screen !== "invite") return;
        const token = currentState.invite.request.inviteToken;
        const target = await ensureInviteProfile(seq);
        if (target === null || seq !== requestSeq.current) return;
        const { profile, runtime: targetRuntime } = target;
        registry.update(profile.id, { lastEmail: input.email });
        const client = targetRuntime.auth.authClient as unknown as {
          signUp: {
            email(input: {
              name: string;
              email: string;
              password: string;
              callbackURL?: string;
            }): Promise<{
              data: unknown;
              error: { code?: string; status?: number; message?: string } | null;
            }>;
          };
        };
        targetRuntime.auth.allowWrites();
        const result = await client.signUp.email({
          name: input.name,
          email: input.email,
          password: input.password,
          callbackURL: "/",
        });
        if (seq !== requestSeq.current) return;
        if (result.error) {
          setPendingInvite(null);
          dispatch({ type: "inviteError", message: signUpErrorMessage(result.error) });
          return;
        }
        setPendingInvite({ profileId: profile.id, token });
        await targetRuntime.auth.sessionStore.flush();
        if (seq !== requestSeq.current) return;
        if (targetRuntime.auth.sessionStore.hasSession()) {
          setSessions((previous) => ({ ...previous, [profile.id]: true }));
          inviteReturnProfileRef.current = null;
          setGoogleHandoff(null);
          dispatch({ type: "showSignin", hasWorkspace: true });
        } else {
          dispatch({
            type: "inviteNotice",
            message: "Account created. Check your email for a verification link, then sign in.",
          });
        }
      } catch (error) {
        if (seq !== requestSeq.current) return;
        setPendingInvite(null);
        dispatch({
          type: "inviteError",
          message: signInErrorMessage({ message: formatErrorMessage(error) }),
        });
      } finally {
        if (seq === requestSeq.current) dispatch({ type: "inviteBusy", busy: false });
      }
    },
    [ensureInviteProfile, registry],
  );

  const inviteGoogleSignIn = useCallback(async (): Promise<void> => {
    const seq = ++requestSeq.current;
    dispatch({ type: "inviteBusy", busy: true });
    dispatch({ type: "inviteError", message: null });
    dispatch({ type: "inviteNotice", message: null });
    try {
      const currentState = preSessionRef.current;
      if (currentState.screen !== "invite") return;
      const token = currentState.invite.request.inviteToken;
      const target = await ensureInviteProfile(seq);
      if (target === null || seq !== requestSeq.current) return;
      await startGoogleFor(target.profile, target.runtime);
      if (seq !== requestSeq.current) {
        setGoogleHandoff((current) => (current?.profileId === target.profile.id ? null : current));
        return;
      }
      setPendingInvite({ profileId: target.profile.id, token });
    } catch (error) {
      if (seq !== requestSeq.current) return;
      setPendingInvite(null);
      dispatch({
        type: "inviteError",
        message: signInErrorMessage({ message: formatErrorMessage(error) }),
      });
    } finally {
      if (seq === requestSeq.current) dispatch({ type: "inviteBusy", busy: false });
    }
  }, [ensureInviteProfile, startGoogleFor]);

  const inviteSignIn = useCallback((): void => {
    const currentState = preSessionRef.current;
    if (
      currentState.screen !== "invite" ||
      currentState.invite.phase !== "ready" ||
      currentState.invite.identity === null
    ) {
      return;
    }
    const { request, identity, displayMode } = currentState.invite;
    const existing = profileForOrigin(registry.getSnapshot().profiles, request.serverOrigin);
    try {
      const profile = saveAndActivate({
        existing,
        identity,
        deploymentOrigin: request.serverOrigin,
        host: request.host,
        derivedConvexUrl: request.derivedConvexUrl,
        kind: "invited",
        displayMode,
      });
      inviteReturnProfileRef.current = null;
      setPendingInvite({ profileId: profile.id, token: request.inviteToken });
      setSessions((previous) => ({
        ...previous,
        [profile.id]: previous[profile.id] ?? false,
      }));
      dispatch({ type: "showSignin", hasWorkspace: true });
    } catch (error) {
      setPendingInvite(null);
      dispatch({ type: "inviteError", message: formatErrorMessage(error) });
    }
  }, [registry, saveAndActivate]);

  const inviteAccept = useCallback(async (): Promise<void> => {
    dispatch({ type: "inviteBusy", busy: true });
    dispatch({ type: "inviteError", message: null });
    try {
      const currentState = preSessionRef.current;
      if (
        currentState.screen !== "invite" ||
        currentState.invite.phase !== "ready" ||
        currentState.invite.identity === null
      ) {
        return;
      }
      const { request, identity, displayMode } = currentState.invite;
      const existing = profileForOrigin(registry.getSnapshot().profiles, request.serverOrigin);
      if (existing === null) {
        throw new Error("This workspace is not on this device anymore.");
      }
      const profile = saveAndActivate({
        existing,
        identity,
        deploymentOrigin: request.serverOrigin,
        host: request.host,
        derivedConvexUrl: request.derivedConvexUrl,
        kind: existing.kind,
        displayMode,
      });
      inviteReturnProfileRef.current = null;
      setPendingInvite({ profileId: profile.id, token: request.inviteToken });
      dispatch({ type: "showSignin", hasWorkspace: true });
    } catch (error) {
      setPendingInvite(null);
      dispatch({ type: "inviteError", message: formatErrorMessage(error) });
    } finally {
      dispatch({ type: "inviteBusy", busy: false });
    }
  }, [registry, saveAndActivate]);

  const inviteSignOutAndSwitch = useCallback(async (): Promise<void> => {
    const seq = ++requestSeq.current;
    dispatch({ type: "inviteBusy", busy: true });
    dispatch({ type: "inviteError", message: null });
    try {
      const currentState = preSessionRef.current;
      if (currentState.screen !== "invite") return;
      const target = profileForOrigin(
        registry.getSnapshot().profiles,
        currentState.invite.request.serverOrigin,
      );
      if (target === null) {
        setPendingInvite(null);
        dispatch({ type: "inviteSignedInEmail", email: null });
        return;
      }
      const targetRuntime = await manager.acquire(target);
      if (seq !== requestSeq.current) {
        if (registry.getSnapshot().activeServerId !== target.id) void manager.release(target.id);
        return;
      }
      try {
        const result = await signOutServerSession({
          signOut: () =>
            (targetRuntime.auth.authClient as unknown as { signOut(): Promise<unknown> }).signOut(),
          clearSession: () => targetRuntime.auth.clearSession(),
        });
        if (seq !== requestSeq.current) return;
        setPendingInvite(null);
        setSessions((previous) => ({ ...previous, [target.id]: false }));
        setGoogleFailure(null);
        if (result.clearSessionError !== null) {
          dispatch({
            type: "inviteError",
            message: `Failed to clear this workspace's saved session from the OS keychain (${formatErrorMessage(result.clearSessionError)}).`,
          });
        } else {
          dispatch({ type: "inviteError", message: null });
        }
        dispatch({ type: "inviteSignedInEmail", email: null });
      } finally {
        if (registry.getSnapshot().activeServerId !== target.id) {
          void manager.release(target.id);
        }
      }
    } catch (error) {
      if (seq !== requestSeq.current) return;
      setPendingInvite(null);
      dispatch({ type: "inviteError", message: formatErrorMessage(error) });
    } finally {
      if (seq === requestSeq.current) dispatch({ type: "inviteBusy", busy: false });
    }
  }, [manager, registry]);

  const handleDeepLink = useCallback(
    async (raw: string): Promise<void> => {
      const parsed = parseDeepLink(raw);
      if (!parsed.ok) {
        setNotice(parsed.reason);
        return;
      }
      const { link } = parsed;
      if (link.kind === "join") {
        const returnTo = preSessionReturnTarget(preSessionRef.current);
        await startInvite(inviteRequestFromDeepLink(link), returnTo);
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
        setGoogleHandoff(null);
        setPendingInvite(null);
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
        setNotice(`Could not open this workspace: ${formatErrorMessage(error)}`);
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
        inviteReturnProfileRef.current = null;
        setGoogleFailure(null);
        setGoogleHandoff(null);
        setSignInSignal((value) => value + 1);
        registry.setActive(link.profileId);
        setSessions((previous) => ({ ...previous, [link.profileId]: true }));
        if (preSessionRef.current.screen !== "signin") {
          dispatch({ type: "showSignin", hasWorkspace: true });
        }
      } else {
        setPendingInvite(null);
        setNotice(outcome.message);
        if (profile !== null && registry.getSnapshot().activeServerId !== profile.id) {
          void manager.release(profile.id);
        }
      }
    },
    [fetchImpl, manager, pending, registry, startInvite],
  );

  useDeepLinks((url) => void handleDeepLink(url), deepLinkSource);
  useOpenNoteRequests(openNoteSource);

  // Show "Signed in as {email}" on the Invite screen when the target deployment has a session.
  const inviteScreen = preSession.screen === "invite" ? preSession.invite : null;
  const inviteTarget = inviteScreen?.phase === "ready" ? inviteScreen.request.serverOrigin : null;
  const inviteTargetProfile =
    inviteTarget === null ? null : profileForOrigin(snapshot.profiles, inviteTarget);
  useEffect(() => {
    if (inviteTarget === null) return;
    let cancelled = false;
    const target = profileForOrigin(registry.getSnapshot().profiles, inviteTarget);
    if (target === null) {
      dispatch({ type: "inviteSignedInEmail", email: null });
      return;
    }
    void (async () => {
      const has = await manager.hasStoredSession(target.id).catch(() => false);
      if (cancelled) return;
      if (!has) {
        dispatch({ type: "inviteSignedInEmail", email: null });
        return;
      }
      // Local state only: inviting another deployment must not open its client or send its session
      // over the network before the member presses a confirming button (AC9).
      dispatch({ type: "inviteSignedInEmail", email: target.lastEmail ?? "your account" });
    })();
    return () => {
      cancelled = true;
    };
  }, [inviteTarget, inviteTargetProfile?.id, inviteTargetProfile?.lastEmail, manager, registry]);

  const ensureCloudProfile = useCallback((): ServerProfile | null => {
    const existing = profileForOrigin(registry.getSnapshot().profiles, trustedCloudOrigin);
    if (existing !== null) {
      registry.setActive(existing.id);
      return existing;
    }
    const seed = createDefaultServerProfile();
    if (seed.convexUrl === "" || seed.convexSiteUrl === "") return null;
    try {
      return saveAndActivate({
        existing: null,
        identity: {
          name: seed.label,
          logoUrl: null,
          mode: "cloud",
          authMethods: ["password"],
          signup: "open",
          convexUrl: seed.convexUrl,
          ...(seed.webUrl ? { webUrl: seed.webUrl } : {}),
        },
        deploymentOrigin: seed.convexSiteUrl,
        host: serverHost(seed),
        derivedConvexUrl: deriveConvexCloudUrl(seed.convexSiteUrl),
        kind: "trial",
        displayMode: resolveDisplayMode({ mode: "cloud" }, seed.convexSiteUrl, [
          trustedCloudOrigin,
        ]),
      });
    } catch {
      return null;
    }
  }, [registry, saveAndActivate, trustedCloudOrigin]);

  const goToCloud = useCallback(() => {
    inviteReturnProfileRef.current = null;
    setPendingInvite(null);
    setGoogleHandoff(null);
    if (ensureCloudProfile() === null) {
      dispatch({
        type: "showJoin",
        returnTo: { screen: "signin", hasWorkspace: false },
      });
      return;
    }
    dispatch({ type: "showSignin", hasWorkspace: false });
  }, [ensureCloudProfile]);

  const api = useMemo<ServersApi>(
    () => ({
      profiles: snapshot.profiles,
      activeServerId,
      trustedCloudOrigin,
      preSession,
      sessionStatus: sessions,
      unsyncedCounts,
      openChooser: () => {
        requestSeq.current += 1;
        inviteReturnProfileRef.current = null;
        setPendingInvite(null);
        setGoogleHandoff(null);
        dispatch({ type: "showChoose" });
      },
      openJoin: () => {
        requestSeq.current += 1;
        inviteReturnProfileRef.current = null;
        setPendingInvite(null);
        setGoogleHandoff(null);
        dispatch({
          type: "showJoin",
          returnTo: preSessionReturnTarget(preSessionRef.current),
        });
      },
      backToPrevious: () => {
        requestSeq.current += 1;
        if (preSessionRef.current.screen === "invite") {
          const returnProfileId = inviteReturnProfileRef.current;
          inviteReturnProfileRef.current = null;
          if (
            returnProfileId !== null &&
            returnProfileId !== registry.getSnapshot().activeServerId &&
            registry.get(returnProfileId) !== null
          ) {
            registry.setActive(returnProfileId);
          }
        }
        setPendingInvite(null);
        setGoogleHandoff(null);
        dispatch({ type: "back" });
      },
      findJoin,
      continueJoin,
      selectProfile: (id) => {
        const profile = registry.get(id);
        if (profile === null) return;
        const previousId = registry.getSnapshot().activeServerId;
        requestSeq.current += 1;
        inviteReturnProfileRef.current = null;
        setPendingInvite(null);
        setGoogleHandoff(null);
        registry.setActive(id);
        dispatch({ type: "showSignin", hasWorkspace: true });
        if (previousId !== null && previousId !== id) refreshSessionStatus(previousId);
        refreshSessionStatus(id);
      },
      copyWorkspaceAddress: async (id) => {
        const profile = registry.get(id);
        if (profile === null) return;
        try {
          await navigator.clipboard.writeText(profile.convexSiteUrl);
        } catch (error) {
          console.warn("[servers] clipboard is unavailable", error);
        }
      },
      removeProfile: async (id) => {
        try {
          await manager.remove(id);
          setPendingInvite((current) => (current?.profileId === id ? null : current));
          setSessions((previous) => {
            const next = { ...previous };
            delete next[id];
            return next;
          });
          setUnsyncedCounts((previous) => {
            const next = { ...previous };
            delete next[id];
            return next;
          });
          if (registry.getSnapshot().profiles.length === 0) {
            dispatch({
              type: "showJoin",
              returnTo: { screen: "signin", hasWorkspace: false },
            });
          }
        } catch (error) {
          setNotice(`Could not remove this workspace: ${formatErrorMessage(error)}`);
        }
      },
      recordWorkspaces: (profileId, workspaces) => {
        const profile = registry.get(profileId);
        if (profile === null) return;
        const previous = profile.cachedWorkspaces ?? [];
        const same =
          previous.length === workspaces.length &&
          previous.every(
            (entry, index) =>
              entry.workspaceId === workspaces[index]?.workspaceId &&
              entry.name === workspaces[index]?.name &&
              entry.slug === workspaces[index]?.slug,
          );
        if (same) return;
        registry.update(profileId, {
          cachedWorkspaces: workspaces.map((workspace) => ({
            workspaceId: workspace.workspaceId,
            name: workspace.name,
            slug: workspace.slug,
          })),
        });
      },
      refreshSessionStatus,
      createCloudWorkspace: goToCloud,
      goToRumik: goToCloud,
      inviteCreateAccount,
      inviteGoogleSignIn,
      inviteSignIn,
      inviteAccept,
      inviteSignOutAndSwitch,
      startGoogleSignIn: async () => {
        if (currentView === null) throw new Error("No workspace is open.");
        return startGoogleFor(currentView.profile, currentView);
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
      googleHandoff,
      googleFailure,
      clearGoogleFailure: () => setGoogleFailure(null),
      pendingInvite,
      clearPendingInvite: () => setPendingInvite(null),
      reportError: setNotice,
    }),
    [
      activeServerId,
      continueJoin,
      currentView,
      findJoin,
      goToCloud,
      googleFailure,
      googleHandoff,
      handleDeepLink,
      inviteAccept,
      inviteCreateAccount,
      inviteGoogleSignIn,
      inviteSignIn,
      inviteSignOutAndSwitch,
      manager,
      preSession,
      pendingInvite,
      refreshSessionStatus,
      registry,
      sessions,
      signInSignal,
      snapshot.profiles,
      startGoogleFor,
      trustedCloudOrigin,
      unsyncedCounts,
    ],
  );

  const failedMode =
    activeProfile === null ? null : profileDisplayMode(activeProfile, trustedCloudOrigin);
  const failedHostLabel =
    activeProfile === null
      ? ""
      : failedMode === "cloud"
        ? "Hosted by Rumik"
        : serverHost(activeProfile);
  const showsPreSession =
    preSession.screen === "choose" ||
    preSession.screen === "join" ||
    preSession.screen === "invite" ||
    (activeServerId === null && preSession.screen === "signin" && snapshot.profiles.length === 0);

  let body: ReactNode;
  if (!bootstrapped) {
    body = <BootSplash />;
  } else if (currentView === null && openFailure !== null) {
    body = showsPreSession ? (
      <PreSessionScreens />
    ) : (
      <div className={styles.entry}>
        <Card title={`Can't reach ${activeProfile?.label ?? "this workspace"}`}>
          {failedHostLabel === "" ? null : <p className={styles.hostMono}>{failedHostLabel}</p>}
          <p role="alert">
            {activeProfile === null ? "This workspace" : activeProfile.label} did not open:{" "}
            {openFailure}
          </p>
          <div className={styles.stack}>
            <Button type="button" onClick={() => setOpenAttempt((attempt) => attempt + 1)}>
              Try again
            </Button>
            <Button
              type="button"
              variant="secondary"
              onClick={() => dispatch({ type: "showChoose" })}
            >
              Switch workspace
            </Button>
          </div>
        </Card>
      </div>
    );
  } else if (currentView === null) {
    body = showsPreSession ? <PreSessionScreens /> : <BootSplash />;
  } else {
    body = (
      <Fragment key={currentView.profile.id}>
        {children(currentView)}
        {preSession.screen === "signin" ? (
          <LastEmailRecorder runtime={currentView} registry={registry} />
        ) : null}
      </Fragment>
    );
  }

  return (
    <ServersContext.Provider value={api}>
      {body}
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
