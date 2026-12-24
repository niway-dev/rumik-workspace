import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { DocCollabApi, DocPresence } from "./doc-collab-api";
import { createSocketFreshness, type SocketConnection } from "./socket-freshness";
import {
  attachDocCollab,
  type CollabEditorPort,
  type DivergedLocalEdit,
  type DocCollabSession,
} from "./doc-collab-session";

/** One heartbeat per 30 s keeps a presence session and, on the server, a live OT session open. */
export const DOCS_HEARTBEAT_MS = 30_000;
/** How long leaving an editor waits for its unsent steps before the session is detached anyway. */
export const DOCS_LEAVE_FLUSH_MS = 3_000;

export type UseDocCollabOptions = {
  /** `null` until the doc's calls exist (no doc open). */
  api: DocCollabApi | null;
  /** The editor, once it has loaded the body; `null` before. */
  port: CollabEditorPort | null;
  /** Online, with write access, a doc that is not archived and no merge waiting: only then. */
  enabled: boolean;
  /** `false` for a doc in publish mode: presence only, the editor never attaches. Default `true`. */
  liveEditing?: boolean;
  /** `doc.otSession?.epoch` from the live doc: a live session means attach, whoever started it. */
  otSessionEpoch: number | undefined;
  /**
   * `true` only once `otSessionEpoch` is an answer from the server (the live doc has loaded), so
   * `undefined` means "no live session" and not "not loaded yet". Left out it is `false`, and
   * `canMoveSolo` never opens: the solo gate must not guess.
   */
  otSessionKnown?: boolean;
  /**
   * The host's real Convex client. With it `canMoveSolo` reads the socket at call time and trusts
   * `otSessionEpoch` only after a heartbeat (a server round trip) resolved on the current
   * connection: the browser's and the replica's online flags stay `true` when only the socket
   * drops, and a Convex client keeps its last query results through a reconnect. Left out, the
   * gate is unchanged.
   */
  connection?: SocketConnection;
  /** Text that could not reach the session is kept as an offline draft by the host. */
  onDiverged(edit: DivergedLocalEdit): void;
  onFailure(error: unknown): void;
};

export type DocCollab = {
  /** The body is carried by OT: the editor must not save on blur. */
  active: boolean;
  /** Everyone in the room right now (this tab included). */
  presence: DocPresence | undefined;
  flush(): Promise<"clean" | "saved" | "blocked">;
  hasUnsynced(): boolean;
  /**
   * Stable, fail-closed answer to "may the editor apply a solo-only block move right now?".
   * Reads the latest committed state at call time; call it at every gesture step, not once.
   * `true` only when ALL of these hold: mounted; `enabled` (online, write access, not archived,
   * no merge waiting) with an api and an editor; the server's session knowledge is initialized
   * (`otSessionKnown`) and says there is no live session (`otSessionEpoch === undefined`); the
   * room does not hold two or more sessions; no attach is pending or starting; nothing is
   * attached or leaving (the plugin may still be mounted while unsent steps flush); and no attach
   * or session failure is latched. Presence alone never opens it: it can only close it. With a
   * `connection` it also needs the real socket open and a heartbeat resolved on this very
   * connection, so a session answer cached across a reconnect never opens it.
   */
  canMoveSolo(): boolean;
};

/** Flushes (bounded: an offline tab would wait forever) and then detaches; never rejects. */
function leave(session: DocCollabSession): Promise<void> {
  const bounded = Promise.race([
    session.flush().catch(() => "blocked" as const),
    new Promise<void>((resolve) => setTimeout(resolve, DOCS_LEAVE_FLUSH_MS)),
  ]);
  return bounded.then(() => {
    try {
      session.detach();
    } catch {
      // The editor may be gone already (the view unmounted): nothing left to unregister from.
    }
  });
}

const newSessionId = (): string => {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
};

/**
 * Presence and the solo -> OT handover of one open doc (Layer 7.4, AC13 and AC14).
 *
 * While `enabled` and the editor exists, the tab heartbeats into the doc's presence room every
 * 30 s (an explicit `leave` on the way out). The editor attaches to OT when the server already has
 * a live session or the room holds two or more sessions (two tabs of one member count as two), and
 * stays attached while the tab is open: the heartbeat keeps the server session alive.
 */
export function useDocCollab(options: UseDocCollabOptions): DocCollab {
  const { api, port, enabled, otSessionEpoch, connection } = options;
  const callbacks = useRef(options);
  callbacks.current = options;
  const { otSessionKnown = false, liveEditing = true } = options;
  const [presence, setPresence] = useState<DocPresence | undefined>(undefined);
  const [active, setActive] = useState(false);
  const session = useRef<DocCollabSession | null>(null);
  /** The previous editor's leave: a new attach waits for it, so two collab plugins never overlap. */
  const leaving = useRef<Promise<void>>(Promise.resolve());
  const sessionId = useMemo(newSessionId, []);
  const running = enabled && api !== null && port !== null;
  // The solo gate's lifecycle facts, read by `canMoveSolo` at call time (refs, never state).
  /** Attach effects that started and have not settled (including a result that arrives late). */
  const pendingAttaches = useRef(0);
  /** `leave`s in flight: the collab plugin may still be mounted. */
  const pendingLeaves = useRef(0);
  /** An attach or a live session failed: the server may have entered OT, so solo stays closed. */
  const failed = useRef(false);
  const mounted = useRef(false);
  const freshness = useMemo(
    () => (connection === undefined ? null : createSocketFreshness(connection)),
    [connection],
  );
  const startLeave = useCallback((current: DocCollabSession, then?: () => void): Promise<void> => {
    pendingLeaves.current += 1;
    return leave(current)
      .then(then)
      .finally(() => {
        pendingLeaves.current -= 1;
      });
  }, []);

  // Presence: heartbeat and the room list.
  useEffect(() => {
    if (!running || api === null) return;
    let stopped = false;
    let token: string | undefined;
    // Every beat that resolved before the cleanup keeps its own timer, so all of them are cleared.
    const confirmTimers = new Set<ReturnType<typeof setTimeout>>();
    const beat = () => {
      const mark = freshness?.mark() ?? 0;
      api.heartbeat(sessionId).then(
        (result) => {
          if (stopped) void api.leave(result.sessionToken).catch(() => {});
          else {
            token = result.sessionToken;
            // One macrotask later: a host that delivers query results through a scheduler
            // (react-query) has rendered the answer this round trip vouches for by then.
            if (freshness !== null) {
              const timer = setTimeout(() => {
                confirmTimers.delete(timer);
                freshness.confirm(mark);
              }, 0);
              confirmTimers.add(timer);
            }
          }
        },
        () => {},
      );
    };
    beat();
    const timer = setInterval(beat, DOCS_HEARTBEAT_MS);
    // A new connection must not wait up to 30 s for its confirming round trip.
    let beatenOn = freshness?.mark();
    const stopConnection =
      freshness === null
        ? undefined
        : connection?.subscribeToConnectionState?.((state) => {
            if (!state.isWebSocketConnected || state.connectionCount === beatenOn) return;
            beatenOn = state.connectionCount;
            beat();
          });
    // A failed presence query costs the "Editing now" list, not the session, so it is not an
    // `onFailure` (hosts say "Live collaboration stopped"). The watch stays and may answer again.
    let presenceLogged = false;
    const stopWatching = api.watchPresence(setPresence, (error) => {
      if (presenceLogged) return;
      presenceLogged = true;
      console.warn("The presence of this doc could not be read", error);
    });
    return () => {
      stopped = true;
      clearInterval(timer);
      for (const pending of confirmTimers) clearTimeout(pending);
      confirmTimers.clear();
      stopConnection?.();
      stopWatching();
      if (token !== undefined) void api.leave(token).catch(() => {});
      setPresence(undefined);
    };
  }, [running, api, sessionId, freshness, connection]);

  // OT: attach when the server has a live session or a second editor is here.
  const shared = otSessionEpoch !== undefined || (presence?.sessions ?? 0) >= 2;
  const wantsOt = running && liveEditing && shared;
  // What `canMoveSolo` reads, committed with the render it describes (a discarded render must not
  // open the gate).
  const gate = useRef({ closed: true });
  useLayoutEffect(() => {
    gate.current.closed =
      !running || !otSessionKnown || (liveEditing && shared) || wantsOt || active;
  }, [running, otSessionKnown, liveEditing, shared, wantsOt, active]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // A new doc or editor starts from a clean failure latch.
  useEffect(() => {
    failed.current = false;
  }, [api, port]);
  useEffect(() => {
    if (!wantsOt || api === null || port === null) return;
    let cancelled = false;
    let attached: DocCollabSession | null = null;
    pendingAttaches.current += 1;
    void leaving.current
      .then(() =>
        cancelled
          ? null
          : attachDocCollab({
              api,
              port,
              onDiverged: (edit) => callbacks.current.onDiverged(edit),
              onFailure: (error) => {
                failed.current = true;
                callbacks.current.onFailure(error);
              },
              onChange: () => port.notifyChanged(),
            }),
      )
      .then(
        (result) => {
          if (result === null) return;
          if (cancelled) {
            leaving.current = startLeave(result);
            return;
          }
          attached = result;
          session.current = result;
          // The handshake worked: an earlier transient failure no longer says anything about now.
          failed.current = false;
          setActive(true);
        },
        (error: unknown) => {
          failed.current = true;
          if (!cancelled) callbacks.current.onFailure(error);
        },
      )
      .finally(() => {
        // After the leave above has registered itself: no instant where nothing is pending.
        pendingAttaches.current -= 1;
      });
    return () => {
      cancelled = true;
      const current = attached;
      attached = null;
      if (current === null) return;
      // The collab plugin stays mounted until `leave` detaches it, which may wait for the unsent
      // steps: `active` (and the session `flush`/`hasUnsynced` read) stay true meanwhile, so a solo
      // save cannot run beside a mounted plugin. A newer attach starts after this one is done.
      leaving.current = startLeave(current, () => {
        if (session.current !== current) return;
        session.current = null;
        setActive(false);
      });
    };
  }, [wantsOt, api, port, startLeave]);

  // `wantsOt` stays true across a new epoch, so the attached session is told about it: when the
  // epoch changes, and once it attaches (the doc may have moved on while it was being entered).
  useEffect(() => {
    session.current?.observeEpoch(otSessionEpoch);
  }, [otSessionEpoch, active]);

  const flush = useCallback(async () => {
    const current = session.current;
    return current === null ? "clean" : await current.flush();
  }, []);
  const hasUnsynced = useCallback(() => session.current?.hasUnsynced() ?? false, []);
  const canMoveSolo = useCallback(
    () =>
      mounted.current &&
      (freshness === null || freshness.isFresh()) &&
      !gate.current.closed &&
      !failed.current &&
      pendingAttaches.current === 0 &&
      pendingLeaves.current === 0 &&
      session.current === null,
    [freshness],
  );
  return { active, presence, flush, hasUnsynced, canMoveSolo };
}
