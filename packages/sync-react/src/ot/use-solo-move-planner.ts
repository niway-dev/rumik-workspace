import { useMemo, useRef } from "react";
import {
  createSoloBlockMovePlanner,
  type SoloBlockMovePlanner,
  type SoloMoveContext,
} from "./block-move-solo";
import { createSocketFreshness, type SocketConnection } from "./socket-freshness";

/**
 * The solo-only block move planner of one editor, for both apps. Its context is read at every
 * gesture step (menu, action, drop), never once, through the newest render's closure. `null` (no
 * editor yet) and any throw keep the controls off.
 *
 * `connection` is the host's real Convex client. The host's `online` is the browser's flag or the
 * replica's status, and both stay `true` when only the Convex socket drops; the planner reads the
 * socket itself at each gesture and refuses (`offline`) while it is closed. Whether a session
 * answer cached across a reconnect is still fresh is the collab layer's call (`canMoveSolo`
 * with the same `connection`), which the host feeds into `collaboration`.
 */
export function useSoloMovePlanner(
  readContext: () => SoloMoveContext | null,
  connection: SocketConnection,
): SoloBlockMovePlanner {
  const latest = useRef(readContext);
  latest.current = readContext;
  const freshness = useMemo(() => createSocketFreshness(connection), [connection]);
  return useMemo(
    () =>
      createSoloBlockMovePlanner(() => {
        const context = latest.current();
        return context === null
          ? null
          : { ...context, online: context.online && freshness.isConnected() };
      }),
    [freshness],
  );
}
