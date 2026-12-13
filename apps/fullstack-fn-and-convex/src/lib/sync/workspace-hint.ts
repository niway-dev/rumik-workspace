import type { MarkerStorageLike } from "./web-sqlite-sign-out";

/**
 * What a reload needs before Convex answers: which workspace a slug names. The warm replica can
 * paint the team's issues from OPFS as soon as the provider knows the workspace id, instead of
 * waiting for `listMyWorkspaces`. It holds ids only, never a role: the hint says "this slug was
 * yours the last time the live query answered", and the live answer replaces it (a removed or
 * revoked workspace disappears from the map on the next answer).
 */
export type WorkspaceHints = Record<string, string>;

const PREFIX = "rumik.wsHint:v1:";

export function workspaceHintKey(deploymentUrl: string, userId: string): string {
  return `${PREFIX}${deploymentUrl}|${userId}`;
}

function read(storage: MarkerStorageLike | null, key: string): WorkspaceHints {
  try {
    const raw = storage?.getItem(key);
    if (raw == null) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const hints: WorkspaceHints = {};
    for (const [slug, id] of Object.entries(parsed)) {
      if (typeof id === "string" && id.length > 0) hints[slug] = id;
    }
    return hints;
  } catch {
    return {};
  }
}

function write(storage: MarkerStorageLike | null, key: string, hints: WorkspaceHints): void {
  try {
    if (Object.keys(hints).length === 0) storage?.removeItem(key);
    else storage?.setItem(key, JSON.stringify(hints));
  } catch {
    // Storage that refuses writes only loses the head start.
  }
}

export function readWorkspaceHint(
  storage: MarkerStorageLike | null,
  deploymentUrl: string,
  userId: string,
  slug: string,
): string | null {
  const id = read(storage, workspaceHintKey(deploymentUrl, userId))[slug];
  return id ?? null;
}

/**
 * Replaces the member's hints with the live `listMyWorkspaces` answer. Returns the workspace ids
 * the previous hints held that the answer no longer lists (removed or revoked while this browser
 * was away), so the caller can delete their OPFS folders.
 */
export function rememberWorkspaces(
  storage: MarkerStorageLike | null,
  deploymentUrl: string,
  userId: string,
  workspaces: readonly { slug: string; workspaceId: string }[],
): string[] {
  const key = workspaceHintKey(deploymentUrl, userId);
  const previous = new Set(Object.values(read(storage, key)));
  const next: WorkspaceHints = {};
  for (const workspace of workspaces) {
    next[workspace.slug] = workspace.workspaceId;
    previous.delete(workspace.workspaceId);
  }
  write(storage, key, next);
  return [...previous];
}

/** One workspace is gone for this member (revoked or removed): its slug no longer paints. */
export function forgetWorkspace(
  storage: MarkerStorageLike | null,
  deploymentUrl: string,
  userId: string,
  workspaceId: string,
): void {
  const key = workspaceHintKey(deploymentUrl, userId);
  const hints = read(storage, key);
  const kept: WorkspaceHints = {};
  for (const [slug, id] of Object.entries(hints)) if (id !== workspaceId) kept[slug] = id;
  write(storage, key, kept);
}

/** Sign-out: nothing of this member stays. */
export function clearWorkspaceHints(
  storage: MarkerStorageLike | null,
  deploymentUrl: string,
  userId: string,
): void {
  write(storage, workspaceHintKey(deploymentUrl, userId), {});
}
