import { DEFAULT_SERVER_PROFILE_ID } from "@/lib/server-profile";

export const LAST_PROFILE_KEY = "rumik.lastProfile";
export const LAST_WORKSPACE_KEY = "rumik.lastWorkspace";

/** What an offline launch needs to open a replica: both ids are written together, online. */
export type CachedProfile = { userId: string; workspaceId: string };

/**
 * Storage key for the last signed-in profile of a server. The default server keeps the legacy
 * unsuffixed key so existing single-server installs keep working unchanged.
 */
export function lastProfileKey(serverProfileId: string = DEFAULT_SERVER_PROFILE_ID): string {
  return serverProfileId === DEFAULT_SERVER_PROFILE_ID
    ? LAST_PROFILE_KEY
    : `${LAST_PROFILE_KEY}:${serverProfileId}`;
}

/** Storage key for the remembered workspace of a server profile. */
export function lastWorkspaceKey(serverProfileId: string = DEFAULT_SERVER_PROFILE_ID): string {
  return serverProfileId === DEFAULT_SERVER_PROFILE_ID
    ? LAST_WORKSPACE_KEY
    : `${LAST_WORKSPACE_KEY}:${serverProfileId}`;
}

export function readLastProfile(
  serverProfileId: string = DEFAULT_SERVER_PROFILE_ID,
): CachedProfile | null {
  try {
    const value: unknown = JSON.parse(
      localStorage.getItem(lastProfileKey(serverProfileId)) ?? "null",
    );
    if (typeof value !== "object" || value === null) return null;
    const { userId, workspaceId } = value as Record<string, unknown>;
    return typeof userId === "string" && typeof workspaceId === "string"
      ? { userId, workspaceId }
      : null;
  } catch {
    return null;
  }
}

export function writeLastProfile(
  profile: CachedProfile,
  serverProfileId: string = DEFAULT_SERVER_PROFILE_ID,
): void {
  localStorage.setItem(lastProfileKey(serverProfileId), JSON.stringify(profile));
}

export function clearLastProfile(serverProfileId: string = DEFAULT_SERVER_PROFILE_ID): void {
  localStorage.removeItem(lastProfileKey(serverProfileId));
}

export function readLastWorkspace(
  serverProfileId: string = DEFAULT_SERVER_PROFILE_ID,
): string | null {
  return localStorage.getItem(lastWorkspaceKey(serverProfileId));
}

export function writeLastWorkspace(
  workspaceId: string,
  serverProfileId: string = DEFAULT_SERVER_PROFILE_ID,
): void {
  localStorage.setItem(lastWorkspaceKey(serverProfileId), workspaceId);
}

export function clearLastWorkspace(serverProfileId: string = DEFAULT_SERVER_PROFILE_ID): void {
  localStorage.removeItem(lastWorkspaceKey(serverProfileId));
}
