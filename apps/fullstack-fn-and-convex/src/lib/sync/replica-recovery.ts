import type { LockManagerLike } from "@rumik/infra-sync";
import { lockNameOf, userHashOf, workspaceHashOf } from "@rumik/infra-sync/web-sqlite";
import { logWarning } from "@/lib/telemetry";
import {
  openUserFolder,
  removeWithRetry,
  withLock,
  type OpfsDirectoryLike,
} from "./web-sqlite-sign-out";

export type WipeWorkspaceOptions = {
  deploymentUrl: string;
  userId: string;
  workspaceId: string;
  locks: LockManagerLike;
  /** `navigator.storage.getDirectory`, or `null` when this browser has no OPFS. */
  getOpfsRoot: (() => Promise<OpfsDirectoryLike>) | null;
  /** How long to wait for another tab's worker to let go of the workspace lock. Default 10 s. */
  lockTimeoutMs?: number;
};

export type WipeWorkspaceResult = { wiped: boolean; reason?: string };

/**
 * Deletes one workspace's OPFS folder after the member lost access to it (`MEMBER_REVOKED`, or
 * the workspace left `listMyWorkspaces`). The caller closed its own coordinator first; this takes
 * `rumik-sqlite:<userHash>_<wsHash>`, so the previous leader's worker has released its sync
 * handles once the lock is granted, and then removes the folder. A missing folder is success
 * (nothing was ever stored, or another tab already wiped it). Other workspaces and the member's
 * retired marker are untouched: the member is still signed in.
 *
 * Never throws: a lock another tab keeps, or an OPFS refusal, is reported and the folder stays
 * for the next wipe or the sign-out wipe.
 */
export async function wipeWorkspaceReplica(
  options: WipeWorkspaceOptions,
): Promise<WipeWorkspaceResult> {
  if (options.getOpfsRoot === null) return { wiped: true };
  try {
    const [userHash, wsHash] = await Promise.all([
      userHashOf(options.deploymentUrl, options.userId),
      workspaceHashOf(options.workspaceId),
    ]);
    await withLock(options, lockNameOf(userHash, wsHash), async () => {
      const folders = await openUserFolder(options, userHash);
      if (folders === null) return;
      try {
        await removeWithRetry(folders.user, wsHash);
      } catch (error) {
        if (error instanceof Error && error.name === "NotFoundError") return;
        throw error;
      }
    });
    return { wiped: true };
  } catch (error) {
    const reason = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    logWarning("Wiping a revoked workspace replica failed", error);
    return { wiped: false, reason };
  }
}
