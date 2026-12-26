import { useEffect, useRef, useSyncExternalStore } from "react";
import type { SyncEngine } from "@rumik/application/sync";

const RETRY_BASE_MS = 1_000;
const RETRY_MAX_MS = 30_000;

/**
 * Keeps queued changes from waiting for a reload.
 *
 * Coming back to a tab checks what is missing: without an identity the session is asked for again,
 * and with one whatever waits is sent. While the tab stays open, a round the server refused as
 * signed out is tried again for as long as this tab does have an identity.
 */
export function useSyncRecovery({
  engine,
  isAuthenticated,
  isLoading,
  restoreIdentity,
}: {
  engine: SyncEngine;
  isAuthenticated: boolean;
  isLoading: boolean;
  restoreIdentity: () => Promise<void>;
}): void {
  const status = useSyncExternalStore(engine.subscribe, engine.getStatus, engine.getStatus);
  const refused =
    isAuthenticated && status.state === "error" && status.errorCode === "UNAUTHENTICATED";
  const attempts = useRef(0);
  useEffect(() => {
    if (status.state === "idle") attempts.current = 0;
  }, [status.state]);

  useEffect(() => {
    if (!refused) return;
    const delay = Math.min(RETRY_BASE_MS * 2 ** attempts.current, RETRY_MAX_MS);
    const timer = setTimeout(() => {
      attempts.current += 1;
      restart(engine);
    }, delay);
    return () => clearTimeout(timer);
  }, [engine, refused]);

  useEffect(() => {
    const onReturn = () => {
      if (document.visibilityState !== "visible" || isLoading) return;
      if (!isAuthenticated) {
        void restoreIdentity();
        return;
      }
      const { state, errorCode, pending } = engine.getStatus();
      if (state === "error" && errorCode === "UNAUTHENTICATED") restart(engine);
      else if (state === "error" || state === "offline" || pending > 0) void engine.syncOnce();
    };
    document.addEventListener("visibilitychange", onReturn);
    window.addEventListener("focus", onReturn);
    return () => {
      document.removeEventListener("visibilitychange", onReturn);
      window.removeEventListener("focus", onReturn);
    };
  }, [engine, isAuthenticated, isLoading, restoreIdentity]);
}

/**
 * The engine stops itself on `UNAUTHENTICATED`, so one more round would not bring it back. In a tab
 * that follows, stopping and starting do nothing and the round is asked of the tab that syncs.
 */
function restart(engine: SyncEngine): void {
  engine.stop();
  engine.start();
  void engine.syncOnce();
}
