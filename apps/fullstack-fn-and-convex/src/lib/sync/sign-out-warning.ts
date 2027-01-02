import type { ILocalStore } from "@rumik/domain/repositories";

// See docs/features/scoped-sync.md (Decisions: sign-out wipes).
export const UNSYNCED_COPY_WARNING =
  "Changes and drafts that have not synced may be only on this device. They will be lost. Sign out anyway?";

export async function holdsUncountedWork(store: ILocalStore): Promise<boolean> {
  try {
    const [rejected, noteDrafts] = await Promise.all([
      store.listRejected(),
      store.listOfflineNoteDrafts(),
    ]);
    return rejected.length + noteDrafts.length > 0;
  } catch {
    return true;
  }
}
