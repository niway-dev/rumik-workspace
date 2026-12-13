import type { LockManagerLike } from "@rumik/infra-sync";
import {
  LEGACY_SIGN_OUT_CHANNEL,
  OPFS_REPLICAS_ROOT,
  authChannelNameOf,
  lockNameOf,
  retiredKeyOf,
  userHashOf,
  type ChannelFactory,
} from "@rumik/infra-sync/web-sqlite";

/** The part of `localStorage` the retired marker uses. */
export type MarkerStorageLike = {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
};

/** The part of an OPFS `FileSystemDirectoryHandle` the wipe uses. */
export type OpfsDirectoryLike = {
  getDirectoryHandle(name: string): Promise<OpfsDirectoryLike>;
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>;
  keys(): AsyncIterable<string>;
};

/** What the signing-out tab's own coordinator offers: stop and let go of its worker. */
export type Retirable = { retire(): Promise<void> };

/** The message both auth channels carry. The legacy channel's listeners read only these fields. */
export type SignOutMessage = {
  type: "sign-out";
  deploymentUrl: string;
  userId: string;
  tabId: string;
};

export function isProfileRetired(storage: MarkerStorageLike | null, userHash: string): boolean {
  try {
    return storage?.getItem(retiredKeyOf(userHash)) != null;
  } catch {
    return false;
  }
}

/** A fresh sign-in for this member lifts the marker. */
export function clearRetiredMarker(storage: MarkerStorageLike | null, userHash: string): void {
  try {
    storage?.removeItem(retiredKeyOf(userHash));
  } catch {
    // Storage that refuses writes cannot hold the marker either.
  }
}

/** Does `data` announce the sign-out of this member of this deployment, from another tab? */
export function isSignOutOf(
  data: unknown,
  profile: { deploymentUrl: string; userId: string },
  ownTabId: string,
): boolean {
  if (typeof data !== "object" || data === null) return false;
  const message = data as Partial<SignOutMessage>;
  return (
    message.deploymentUrl === profile.deploymentUrl &&
    message.userId === profile.userId &&
    message.tabId !== ownTabId
  );
}

export type SignOutWipeOptions = {
  deploymentUrl: string;
  userId: string;
  tabId: string;
  /** The signing-out tab's own coordinator, when it has one: it stops before the wipe. */
  coordinator?: Retirable | null;
  locks: LockManagerLike;
  createChannel: ChannelFactory;
  storage: MarkerStorageLike | null;
  /** `navigator.storage.getDirectory`, or `null` when this browser has no OPFS. */
  getOpfsRoot: (() => Promise<OpfsDirectoryLike>) | null;
  /** The legacy IndexedDB outbox keys and the workspace hints of this member. */
  clearLegacy?: () => Promise<void>;
  /** How long to wait for another tab's worker to let go of a workspace lock. Default 10 s. */
  lockTimeoutMs?: number;
};

export type SignOutWipeResult = {
  userHash: string;
  /** The `wsHash` folders that are gone. */
  wiped: string[];
  /** Folders that stay: another tab never released the lock, or OPFS refused the delete. */
  failed: { wsHash: string; reason: string }[];
};

const DEFAULT_LOCK_TIMEOUT_MS = 10_000;

/**
 * The lock-guarded sign-out wipe (spec 5.3). Run it after the server sign-out succeeded: a
 * failed, offline sign-out wipes nothing.
 *
 * 1. Write the `retired` marker: no tab of this member opens or promotes a replica from now on.
 * 2. Broadcast on `rumik-sqlite-auth:<userHash>` and on the legacy `rumik-outbox-sign-out` channel,
 *    so every tab, new or from before this deploy, stops its engine and lets go of its worker.
 * 3. Retire this tab's own coordinator.
 * 4. For each workspace folder under `/rumik-replicas/<userHash>`: take `rumik-sqlite:<profileKey>`
 *    (the previous worker has closed its sync handles once it is granted) and delete the folder.
 * 5. Delete `/rumik-replicas/<userHash>` itself: `removeVfs` removes only the bottom folder.
 *
 * Other members' folders are never listed, locked or deleted. The marker stays when anything
 * failed, so a later start can run the wipe again.
 */
export async function wipeReplicasOnSignOut(
  options: SignOutWipeOptions,
): Promise<SignOutWipeResult> {
  const userHash = await userHashOf(options.deploymentUrl, options.userId);
  const result: SignOutWipeResult = { userHash, wiped: [], failed: [] };

  try {
    options.storage?.setItem(retiredKeyOf(userHash), String(Date.now()));
  } catch {
    // The broadcast and the wipe below still retire this member's replicas.
  }

  const message: SignOutMessage = {
    type: "sign-out",
    deploymentUrl: options.deploymentUrl,
    userId: options.userId,
    tabId: options.tabId,
  };
  for (const name of [authChannelNameOf(userHash), LEGACY_SIGN_OUT_CHANNEL]) {
    const channel = options.createChannel(name);
    try {
      channel.postMessage(message);
    } finally {
      channel.close();
    }
  }

  await options.coordinator?.retire();

  if (options.getOpfsRoot !== null) {
    await wipeUserFolders(options, userHash, result);
  }
  try {
    await options.clearLegacy?.();
  } catch (error) {
    console.warn("Clearing the legacy outbox failed", error);
  }
  if (result.failed.length === 0) await removeUserFolder(options, userHash, result);
  return result;
}

export async function openUserFolder(
  options: Pick<SignOutWipeOptions, "getOpfsRoot">,
  userHash: string,
): Promise<{ replicas: OpfsDirectoryLike; user: OpfsDirectoryLike } | null> {
  try {
    const root = await options.getOpfsRoot?.();
    if (root === undefined) return null;
    const replicas = await root.getDirectoryHandle(OPFS_REPLICAS_ROOT);
    return { replicas, user: await replicas.getDirectoryHandle(userHash) };
  } catch (error) {
    // No folder of this member: nothing was ever stored for them. Any other error is a failure
    // the caller reports, so the marker stays and the wipe can run again.
    if (error instanceof Error && error.name === "NotFoundError") return null;
    throw error;
  }
}

const REMOVE_ATTEMPTS = 3;

/** A terminated worker's handles can take a moment to close: retry the delete a few times. */
export async function removeWithRetry(directory: OpfsDirectoryLike, name: string): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await directory.removeEntry(name, { recursive: true });
      return;
    } catch (error) {
      const busy = error instanceof Error && error.name === "NoModificationAllowedError";
      if (!busy || attempt >= REMOVE_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * attempt));
    }
  }
}

async function wipeUserFolders(
  options: SignOutWipeOptions,
  userHash: string,
  result: SignOutWipeResult,
): Promise<void> {
  let folders: Awaited<ReturnType<typeof openUserFolder>>;
  try {
    folders = await openUserFolder(options, userHash);
  } catch (error) {
    result.failed.push({ wsHash: "", reason: describe(error) });
    return;
  }
  if (folders === null) return;
  const wsHashes: string[] = [];
  for await (const name of folders.user.keys()) wsHashes.push(name);
  for (const wsHash of wsHashes) {
    try {
      await withLock(options, lockNameOf(userHash, wsHash), () =>
        removeWithRetry(folders.user, wsHash),
      );
      result.wiped.push(wsHash);
    } catch (error) {
      result.failed.push({ wsHash, reason: describe(error) });
    }
  }
}

async function removeUserFolder(
  options: SignOutWipeOptions,
  userHash: string,
  result: SignOutWipeResult,
): Promise<void> {
  try {
    const folders = await openUserFolder(options, userHash);
    if (folders === null) return;
    await removeWithRetry(folders.replicas, userHash);
  } catch (error) {
    result.failed.push({ wsHash: "", reason: describe(error) });
  }
}

export function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

export async function withLock<T>(
  options: { locks: LockManagerLike; lockTimeoutMs?: number },
  name: string,
  run: () => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(),
    options.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS,
  );
  try {
    return await options.locks.request(name, { signal: controller.signal }, async () => {
      // Granted: the timeout must not abort a delete that is under way.
      clearTimeout(timer);
      return run();
    });
  } catch (error) {
    if (error instanceof Error && error.name === "AbortError") {
      throw new Error(`Another tab still holds ${name}`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
