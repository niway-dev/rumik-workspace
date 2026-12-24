import { useEffect, useState } from "react";
import {
  hiddenReminderStorageKey,
  hideUnpublishedReminderForToday,
  isUnpublishedReminderHidden,
  readHiddenUnpublishedReminder,
  syncHiddenUnpublishedReminder,
} from "./unpublished-reminder";

/** "Hide for today" of the unpublished strip: kept per device and per workspace. */
export function useHiddenUnpublishedReminder({
  workspaceId,
  docIds,
  loaded,
  nowMs,
}: {
  workspaceId: string;
  docIds: readonly string[];
  /** The list of docs was read: until then an empty list says nothing. */
  loaded: boolean;
  nowMs: number;
}): { hiddenForToday: boolean; hideForToday(): void } {
  const storage = typeof window === "undefined" ? null : window.localStorage;
  const read = () => ({ workspaceId, state: readHiddenUnpublishedReminder(storage, workspaceId) });
  const [held, setHeld] = useState(read);
  if (held.workspaceId !== workspaceId) setHeld(read());

  useEffect(() => {
    const key = hiddenReminderStorageKey(workspaceId);
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || event.key === key) {
        setHeld({
          workspaceId,
          state: readHiddenUnpublishedReminder(window.localStorage, workspaceId),
        });
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [workspaceId]);

  useEffect(() => {
    if (!loaded || held.state === null) return;
    const next = syncHiddenUnpublishedReminder(
      storage,
      workspaceId,
      held.state,
      docIds,
      new Date(nowMs),
    );
    if (next !== held.state) setHeld({ workspaceId, state: next });
  }, [loaded, docIds, held, nowMs, storage, workspaceId]);

  return {
    hiddenForToday: isUnpublishedReminderHidden(held.state, docIds, new Date(nowMs)),
    hideForToday: () =>
      setHeld({
        workspaceId,
        state: hideUnpublishedReminderForToday(storage, workspaceId, docIds, new Date(nowMs)),
      }),
  };
}
