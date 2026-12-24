export type UnpublishedReminderOrigin = "file" | "app" | "offline" | "agent";
export type UnpublishedReminderState = "ready" | "syncing" | "noAccess";

export type UnpublishedReminderItem = {
  docId: string;
  title: string;
  origin: UnpublishedReminderOrigin;
  origins: readonly UnpublishedReminderOrigin[];
  originLabel: string;
  savedAt: number;
  state: UnpublishedReminderState;
  canOpen: boolean;
  discardConfirmMessage: string;
  discardConfirmLabel: string;
};

export type HiddenUnpublishedReminder = {
  day: string;
  docIds: string[];
};

const STORAGE_PREFIX = "rumik.unpublished-reminder.hidden.";

export function localDayKey(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function hiddenReminderStorageKey(workspaceId: string): string {
  return `${STORAGE_PREFIX}${workspaceId}`;
}

export function readHiddenUnpublishedReminder(
  storage: Pick<Storage, "getItem"> | null | undefined,
  workspaceId: string,
): HiddenUnpublishedReminder | null {
  if (storage === null || storage === undefined || workspaceId === "") return null;
  try {
    const raw = storage.getItem(hiddenReminderStorageKey(workspaceId));
    if (raw === null) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null) return null;
    const { day, docIds } = parsed as { day?: unknown; docIds?: unknown };
    if (typeof day !== "string" || !Array.isArray(docIds)) return null;
    if (!docIds.every((id) => typeof id === "string")) return null;
    return { day, docIds };
  } catch {
    return null;
  }
}

export function hideUnpublishedReminderForToday(
  storage: Pick<Storage, "setItem"> | null | undefined,
  workspaceId: string,
  docIds: readonly string[],
  now: Date,
): HiddenUnpublishedReminder {
  const state: HiddenUnpublishedReminder = {
    day: localDayKey(now),
    docIds: [...new Set(docIds)],
  };
  if (storage !== null && storage !== undefined && workspaceId !== "") {
    try {
      storage.setItem(hiddenReminderStorageKey(workspaceId), JSON.stringify(state));
    } catch {
      // Ignore storage quota / private mode failures.
    }
  }
  return state;
}

export function clearHiddenUnpublishedReminder(
  storage: Pick<Storage, "removeItem"> | null | undefined,
  workspaceId: string,
): void {
  if (storage === null || storage === undefined || workspaceId === "") return;
  try {
    storage.removeItem(hiddenReminderStorageKey(workspaceId));
  } catch {
    // Ignore storage failures.
  }
}

export function isUnpublishedReminderHidden(
  state: HiddenUnpublishedReminder | null,
  currentDocIds: readonly string[],
  now: Date,
): boolean {
  if (state === null || currentDocIds.length === 0) return false;
  if (state.day !== localDayKey(now)) return false;
  const hiddenSet = new Set(state.docIds);
  for (const docId of currentDocIds) {
    if (!hiddenSet.has(docId)) return false;
  }
  return true;
}

export function shouldShowUnpublishedStrip(input: {
  items: readonly Pick<UnpublishedReminderItem, "docId">[];
  onHome: boolean;
  inMergeScreen: boolean;
  inOnboarding: boolean;
  activeDocId: string | null;
  hiddenForToday: boolean;
}): boolean {
  if (input.items.length === 0) return false;
  if (input.onHome || input.inMergeScreen || input.inOnboarding || input.hiddenForToday) {
    return false;
  }
  if (
    input.activeDocId !== null &&
    input.items.length === 1 &&
    input.items[0]?.docId === input.activeDocId
  ) {
    return false;
  }
  return true;
}

export function stripVisibleItems(
  items: readonly UnpublishedReminderItem[],
  activeDocId: string | null,
): { list: readonly UnpublishedReminderItem[]; excludingOpenDoc: boolean } {
  if (activeDocId === null) return { list: items, excludingOpenDoc: false };
  const hasActive = items.some((item) => item.docId === activeDocId);
  if (!hasActive) return { list: items, excludingOpenDoc: false };
  return {
    list: items.filter((item) => item.docId !== activeDocId),
    excludingOpenDoc: true,
  };
}
