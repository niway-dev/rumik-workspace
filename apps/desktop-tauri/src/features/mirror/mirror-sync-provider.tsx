import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { syncMirror, type MirrorReport } from "@rumik/application/docs";
import { docKey, type DocRow } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import {
  appendToOpenChangeset,
  readDocsSnapshot,
  serializeOnStore,
  useDocsExplorer,
  useReplicaScopes,
  useSyncEngine,
} from "@rumik/sync-react";
import { commands } from "@/bindings";
import { useOnline } from "@/lib/use-online";
import { useConvexClient, useDesktopProfile } from "@/features/sync/desktop-sync-provider";
import {
  fileEditOp,
  mirrorCodec,
  mirrorFsOf,
  mirrorManifestOf,
  mirrorServerOf,
} from "./mirror-ports";
import { useUiCopy } from "@rumik/web-ui";

/** How often a pass runs while the app is open; a window focus after 30 s also runs one. */
export const MIRROR_INTERVAL_MS = 5 * 60 * 1000;
const FOCUS_THROTTLE_MS = 30 * 1000;

export type MirrorStatus = "loading" | "off" | "idle" | "syncing" | "offline" | "waiting";

export type MirrorController = {
  status: MirrorStatus;
  /** The canonical mirror folder; `null` while the mirror is off. */
  root: string | null;
  report: MirrorReport | null;
  /** The last pass that failed outright (the scan or the manifest could not be read). */
  error: string | null;
  /** Sets (a folder path) or clears (`null`) the mirror folder; rejects with the core's reason. */
  setRoot(root: string | null): Promise<void>;
  syncNow(): Promise<void>;
};

export const MirrorContext = createContext<MirrorController | null>(null);

export function useMirror(): MirrorController {
  const value = useContext(MirrorContext);
  if (value === null) throw new Error("useMirror needs a MirrorSyncProvider");
  return value;
}

const messageOf = (error: unknown, unknown: string): string =>
  typeof error === "string" ? error : error instanceof Error ? error.message : unknown;

/**
 * Keeps the desktop `.md` mirror in step (Layer 7.6): when the replica has every warm scope, then
 * every five minutes and on window focus, one `syncMirror` pass. Mounted once by the shell so the
 * mirror runs whatever tab is open; the Settings card reads it through `useMirror`.
 */
export function MirrorSyncProvider({ children }: { children: ReactNode }) {
  const unknownError = useUiCopy().feedback.app.unknownError;
  const profile = useDesktopProfile();
  const client = useConvexClient();
  const online = useOnline(client);
  const { engine, store } = useSyncEngine();
  const scopes = useReplicaScopes();
  const explorer = useDocsExplorer();
  const [root, setRootState] = useState<string | null | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<MirrorReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const profileDto = useMemo(
    () => ({
      deploymentUrl: profile.deploymentUrl,
      userId: profile.userId,
      workspaceId: profile.workspaceId,
    }),
    [profile.deploymentUrl, profile.userId, profile.workspaceId],
  );

  useEffect(() => {
    let live = true;
    commands
      .mirrorGetConfig(profileDto)
      .then((config) => live && setRootState(config.root))
      // No native core (a browser preview, a test): the mirror is off.
      .catch(() => live && setRootState(null));
    return () => {
      live = false;
    };
  }, [profileDto]);

  // Everything the pass needs, read at run time so a timer never holds a stale replica.
  const latest = useRef({ online, root, client, engine, store });
  latest.current = { online, root, client, engine, store };
  const inFlight = useRef(false);
  // True from the moment `setRoot` starts until the core has switched folders: no pass may start
  // on the old folder in between (a timer or a focus can fire while `mirrorSetConfig` is awaited).
  const changingRoot = useRef(false);
  const pass = useRef<Promise<void>>(Promise.resolve());
  const lastRun = useRef(0);

  const ready =
    scopes !== undefined &&
    scopes.warm.length > 0 &&
    scopes.warm.every((scope) => scopes.ready.includes(scope)) &&
    explorer.state === "ready";

  const runPass = useCallback(async () => {
    const now = latest.current;
    if (inFlight.current || changingRoot.current) return;
    if (typeof now.root !== "string" || !now.online) return;
    inFlight.current = true;
    setRunning(true);
    try {
      const { client: live, engine: syncEngine, store: replica } = now;
      // The replica is read again here, not taken from a render: a scope that finished
      // bootstrapping a moment ago, or a doc still to hydrate, must not look like a doc that left.
      const [access, cursors, hydrating] = await Promise.all([
        replica.getAccessState(),
        replica.getCursors(),
        replica.listPendingHydration(),
      ]);
      const userScope = access?.scopes.find((scope) => scope.startsWith("user:"));
      if (
        access === null ||
        userScope === undefined ||
        !access.scopes.every((scope) => cursors[scope] !== undefined) ||
        hydrating.some((root) => root.rootKind.startsWith("doc"))
      ) {
        return;
      }
      const snapshot = await readDocsSnapshot(replica);
      if (snapshot.state !== "ready") return;
      const docById = new Map<string, DocRow>(snapshot.docs.map((doc) => [doc.id, doc]));
      const draftNameFor = (docId: string): string => {
        const doc = docById.get(docId);
        if (doc === undefined) return `File edits ${new Date().toLocaleDateString("en-CA")}`;
        const key = docKey(doc.number);
        const title = doc.title.trim();
        // `changesets:createChangeset` caps name at 120 characters.
        return (title === "" ? key : `${key} ${title}`).slice(0, 120);
      };
      const result = await syncMirror(
        {
          fs: mirrorFsOf(profileDto),
          manifest: mirrorManifestOf(profileDto),
          codec: mirrorCodec,
          server: mirrorServerOf(live, profile.workspaceId),
          changeset: {
            appendFileEdit: (input) =>
              serializeOnStore(replica, () =>
                appendToOpenChangeset(
                  {
                    engine: syncEngine,
                    store: replica,
                    workspaceId: profile.workspaceId,
                    userScope,
                  },
                  newLogicalId(),
                  fileEditOp(input),
                  { source: "file", docId: input.docId, name: draftNameFor(input.docId) },
                ),
              ),
          },
          now: () => Date.now(),
          // The access state is the replica's own word on which scopes it still holds: a purge
          // that lands during the pass removes the scope from it.
          isScopeActive: async (scopeKey) =>
            ((await replica.getAccessState())?.scopes ?? []).includes(scopeKey),
        },
        {
          docs: snapshot.docs,
          folders: snapshot.folders.filter((folder) => folder.archivedAt === undefined),
          teamNames: new Map(Object.entries(snapshot.teamNames)),
        },
      );
      setReport(result);
      setError(null);
    } catch (failure) {
      setError(messageOf(failure, unknownError));
    } finally {
      inFlight.current = false;
      lastRun.current = Date.now();
      setRunning(false);
    }
  }, [profile.workspaceId, profileDto, unknownError]);

  const run = useCallback(async () => {
    if (inFlight.current || changingRoot.current) return;
    const done = runPass();
    pass.current = done.catch(() => undefined);
    await done;
  }, [runPass]);

  // A pass when the mirror turns on and the replica is complete, then on a timer and on focus.
  useEffect(() => {
    if (typeof root !== "string" || !ready) return;
    void run();
    const timer = setInterval(() => void run(), MIRROR_INTERVAL_MS);
    const onFocus = () => {
      if (Date.now() - lastRun.current > FOCUS_THROTTLE_MS) void run();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", onFocus);
    };
  }, [root, ready, run]);

  const setRoot = useCallback(
    async (next: string | null) => {
      // Closed first and synchronously, so nothing starts on the old folder from here on; a pass
      // already in flight works on it and is let finish before the folder changes.
      changingRoot.current = true;
      try {
        await pass.current;
        const config = await commands.mirrorSetConfig(profileDto, next);
        setRootState(config.root);
        setReport(null);
        setError(null);
      } finally {
        changingRoot.current = false;
      }
    },
    [profileDto],
  );

  const status: MirrorStatus =
    root === undefined
      ? "loading"
      : root === null
        ? "off"
        : running
          ? "syncing"
          : !online
            ? "offline"
            : !ready
              ? "waiting"
              : "idle";

  const value = useMemo<MirrorController>(
    () => ({ status, root: root ?? null, report, error, setRoot, syncNow: run }),
    [status, root, report, error, setRoot, run],
  );
  return <MirrorContext.Provider value={value}>{children}</MirrorContext.Provider>;
}
