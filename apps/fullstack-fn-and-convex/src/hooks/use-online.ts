import { useIsSyncOffline } from "@rumik/sync-react";
import { useSyncExternalStore } from "react";

const subscribe = (notify: () => void) => {
  window.addEventListener("online", notify);
  window.addEventListener("offline", notify);
  return () => {
    window.removeEventListener("online", notify);
    window.removeEventListener("offline", notify);
  };
};

/** Whether the browser reports a network connection (it can still be wrong behind a captive portal). */
export const useOnline = () =>
  useSyncExternalStore(
    subscribe,
    () => navigator.onLine,
    () => true,
  );

/**
 * Whether an image can be uploaded or fetched now: the browser reports a network and the sync
 * engine is not offline. Either one alone misses a connected network with no server behind it.
 */
export function useCanReachServer(): boolean {
  const online = useOnline();
  const offline = useIsSyncOffline();
  return online && !offline;
}
