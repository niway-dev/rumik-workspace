import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DocCollabApi, DocPresence } from "./doc-collab-api";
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
  /** `doc.otSession?.epoch` from the live doc: a live session means attach, whoever started it. */
  otSessionEpoch: number | undefined;
  /** Text that could not be merged into the session is kept as an offline draft by the host. */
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
  const { api, port, enabled, otSessionEpoch } = options;
  const callbacks = useRef(options);
  callbacks.current = options;
  const [presence, setPresence] = useState<DocPresence | undefined>(undefined);
  const [active, setActive] = useState(false);
  const session = useRef<DocCollabSession | null>(null);
  /** The previous editor's leave: a new attach waits for it, so two collab plugins never overlap. */
  const leaving = useRef<Promise<void>>(Promise.resolve());
  const sessionId = useMemo(newSessionId, []);
  const running = enabled && api !== null && port !== null;

  // Presence: heartbeat and the room list.
  useEffect(() => {
    if (!running || api === null) return;
    let stopped = false;
    let token: string | undefined;
    const beat = () => {
      api.heartbeat(sessionId).then(
        (result) => {
          if (stopped) void api.leave(result.sessionToken).catch(() => {});
          else token = result.sessionToken;
        },
        () => {},
      );
    };
    beat();
    const timer = setInterval(beat, DOCS_HEARTBEAT_MS);
    const stopWatching = api.watchPresence(setPresence);
    return () => {
      stopped = true;
      clearInterval(timer);
      stopWatching();
      if (token !== undefined) void api.leave(token).catch(() => {});
      setPresence(undefined);
    };
  }, [running, api, sessionId]);

  // OT: attach when the server has a live session or a second editor is here.
  const wantsOt = running && (otSessionEpoch !== undefined || (presence?.sessions ?? 0) >= 2);
  useEffect(() => {
    if (!wantsOt || api === null || port === null) return;
    let cancelled = false;
    let attached: DocCollabSession | null = null;
    void leaving.current
      .then(() =>
        cancelled
          ? null
          : attachDocCollab({
              api,
              port,
              onDiverged: (edit) => callbacks.current.onDiverged(edit),
              onFailure: (error) => callbacks.current.onFailure(error),
              onChange: () => port.notifyChanged(),
            }),
      )
      .then(
        (result) => {
          if (result === null) return;
          if (cancelled) {
            leaving.current = leave(result);
            return;
          }
          attached = result;
          session.current = result;
          setActive(true);
        },
        (error: unknown) => {
          if (!cancelled) callbacks.current.onFailure(error);
        },
      );
    return () => {
      cancelled = true;
      const current = attached;
      attached = null;
      if (current === null) return;
      // The collab plugin stays mounted until `leave` detaches it, which may wait for the unsent
      // steps: `active` (and the session `flush`/`hasUnsynced` read) stay true meanwhile, so a solo
      // save cannot run beside a mounted plugin. A newer attach starts after this one is done.
      leaving.current = leave(current).then(() => {
        if (session.current !== current) return;
        session.current = null;
        setActive(false);
      });
    };
  }, [wantsOt, api, port]);

  const flush = useCallback(async () => {
    const current = session.current;
    return current === null ? "clean" : await current.flush();
  }, []);
  const hasUnsynced = useCallback(() => session.current?.hasUnsynced() ?? false, []);
  return { active, presence, flush, hasUnsynced };
}
