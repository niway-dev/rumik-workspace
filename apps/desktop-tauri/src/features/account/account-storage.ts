export const LAST_PROFILE_KEY = "rumik.lastProfile";
export const LAST_WORKSPACE_KEY = "rumik.lastWorkspace";

/** What an offline launch needs to open a replica: both ids are written together, online. */
export type CachedProfile = { userId: string; workspaceId: string };

export function readLastProfile(): CachedProfile | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(LAST_PROFILE_KEY) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const { userId, workspaceId } = value as Record<string, unknown>;
    return typeof userId === "string" && typeof workspaceId === "string"
      ? { userId, workspaceId }
      : null;
  } catch {
    return null;
  }
}

export function writeLastProfile(profile: CachedProfile): void {
  localStorage.setItem(LAST_PROFILE_KEY, JSON.stringify(profile));
}

export function clearLastProfile(): void {
  localStorage.removeItem(LAST_PROFILE_KEY);
}

export function clearLastWorkspace(): void {
  localStorage.removeItem(LAST_WORKSPACE_KEY);
}
