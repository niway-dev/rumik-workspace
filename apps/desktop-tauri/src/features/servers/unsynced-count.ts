import { commands } from "@/bindings";
import { readLastProfile } from "@/features/account/account-storage";
import { inReplicaOrder } from "@/lib/replica-lifecycle";
import type { ServerProfile } from "@/lib/server-profile";

/**
 * Opens the profile's last replica, counts its outbox and doc drafts and closes it. A read failure
 * counts as one unknown unsynced change so removal still asks before wiping data; the Rust replica
 * holds one open profile at a time, so callers run this one profile after another, never in parallel.
 */
export async function readUnsyncedCountOf(profile: ServerProfile): Promise<number> {
  const last = readLastProfile(profile.id);
  if (last === null) return 0;
  try {
    return await inReplicaOrder(async () => {
      let key: string | null = null;
      try {
        key = await commands.replicaOpen(profile.convexUrl, last.userId, last.workspaceId);
        const items = await commands.replicaListOutbox(key);
        // A doc draft that was never published or copied exists nowhere else.
        const drafts = await commands.replicaListOfflineDrafts(key, null);
        return items.length + drafts.length;
      } finally {
        if (key !== null) await commands.replicaClose(key).catch(() => undefined);
      }
    });
  } catch (error) {
    console.warn(`[servers] could not count unsynced changes for ${profile.id}`, error);
    return 1;
  }
}
