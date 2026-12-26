import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useIsSyncOffline, useSyncPendingCount } from "./hooks";

/** The slice of a board card the move guard reads. */
export type MoveGuardItem = { draft?: boolean; unsynced?: boolean };

/** The copy a refused move shows; both apps and the announcements use the same words. */
export const MOVE_REFUSALS = {
  readOnly: "You can only view this team, so you can't move its issues.",
  draftCreate: "This card is only in your private draft. Publish the draft to move it.",
  syncing: "This issue is still syncing. Try again shortly.",
} as const;

/** The words of a refusal; the default is English, an app passes its language's. */
export type MoveRefusals = Record<keyof typeof MOVE_REFUSALS, string>;

/**
 * Why a board card cannot be moved right now, or `null`. A read-only member moves nothing; a card
 * created in the current draft has no row to patch; in Draft mode a card the server has not
 * numbered yet has no revision to draft an update against (the same `DraftEditError` text).
 */
export function boardMoveBlock(
  state: { canWrite: boolean; draftMode: boolean },
  item: MoveGuardItem,
  refusals: MoveRefusals = MOVE_REFUSALS,
): string | null {
  if (!state.canWrite) return refusals.readOnly;
  if (item.draft) return refusals.draftCreate;
  if (state.draftMode && item.unsynced) return refusals.syncing;
  return null;
}

/**
 * Which cards show `queued`: the ones moved while the outbox could not send. The set empties when
 * the outbox drains (a pending count that goes from some to none), so a card never keeps the badge
 * after the write has gone out.
 */
export function useQueuedMoves(): { queuedIds: ReadonlySet<string>; markQueued(id: string): void } {
  const offline = useIsSyncOffline();
  const pending = useSyncPendingCount();
  const [queuedIds, setQueued] = useState<ReadonlySet<string>>(new Set());
  const previous = useRef(pending);
  useEffect(() => {
    if (previous.current > 0 && pending === 0) setQueued(new Set());
    previous.current = pending;
  }, [pending]);
  const markQueued = useCallback(
    (id: string) => {
      if (offline) setQueued((current) => new Set(current).add(id));
    },
    [offline],
  );
  return useMemo(() => ({ queuedIds, markQueued }), [queuedIds, markQueued]);
}
