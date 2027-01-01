import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { authError, usageError } from "./errors";
import { writePrivateFile } from "./private";
import type { Runtime } from "./runtime";

export type Profile = {
  url: string;
  apiKey: string;
  /** The workspace the key belongs to, once a request or `auth login` has learned it. */
  workspaceId?: string;
  /** The workspace slug, refreshed by `whoami` and `context`. */
  workspace?: string;
};
export type ConfigFile = { default?: string; profiles: Record<string, Profile> };

export type Credentials = {
  url: string;
  apiKey: string;
  /** The profile the values came from, or `null` when both came from the environment. */
  profile: string | null;
  source: { url: "env" | "file"; apiKey: "env" | "file" };
};

export const DEFAULT_PROFILE = "default";

export function configDir(rt: Runtime): string {
  const xdg = rt.env.XDG_CONFIG_HOME;
  return join(xdg !== undefined && xdg !== "" ? xdg : join(rt.homeDir, ".config"), "rumik");
}

export function configPath(rt: Runtime): string {
  return join(configDir(rt), "config.json");
}

export function cacheDir(rt: Runtime): string {
  const xdg = rt.env.XDG_CACHE_HOME;
  return join(xdg !== undefined && xdg !== "" ? xdg : join(rt.homeDir, ".cache"), "rumik");
}

/** `rmk_` plus the first 8 characters: the prefix the web shows; the rest never prints. */
export function keyPrefix(apiKey: string): string {
  return `${apiKey.slice(0, 12)}...`;
}

/** `null` when there is no config file; a refusal when other users can read it. */
export function readConfig(rt: Runtime): ConfigFile | null {
  const path = configPath(rt);
  if (!existsSync(path)) return null;
  if (process.platform !== "win32" && (statSync(path).mode & 0o077) !== 0) {
    throw authError(
      `Refusing to read ${path}: other users can read it, and it holds an API key. Run \`chmod 600 ${path}\` and retry.`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw usageError(
      `${path} is not valid JSON. Fix it or delete it and run \`rumik auth login\` again.`,
    );
  }
  const profiles: Record<string, Profile> = {};
  const raw = (parsed as { profiles?: unknown }).profiles;
  if (typeof raw === "object" && raw !== null) {
    for (const [name, value] of Object.entries(raw)) {
      const url = (value as { url?: unknown }).url;
      const apiKey = (value as { apiKey?: unknown }).apiKey;
      const workspaceId = (value as { workspaceId?: unknown }).workspaceId;
      const workspace = (value as { workspace?: unknown }).workspace;
      if (typeof url === "string" && typeof apiKey === "string") {
        profiles[name] = {
          url,
          apiKey,
          ...(typeof workspaceId === "string" && workspaceId.trim() !== "" ? { workspaceId } : {}),
          ...(typeof workspace === "string" && workspace.trim() !== "" ? { workspace } : {}),
        };
      }
    }
  }
  const def = (parsed as { default?: unknown }).default;
  return typeof def === "string" ? { default: def, profiles } : { profiles };
}

/** Writes the file with mode 0600 (and its folder 0700), through a temporary file, so a crash never leaves half a key. */
export function writeConfig(rt: Runtime, config: ConfigFile): string {
  const path = configPath(rt);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writePrivateFile(path, `${JSON.stringify(config, null, 2)}\n`);
  return path;
}

/** Where a profile identity came from: only the same URL and key may receive the saved workspace. */
export type ProfileRef = { name: string; url: string; apiKey: string };

/**
 * Saves the workspace a profile's key belongs to, reading the config again first and writing only
 * when the profile still holds the same URL and key. A failed write is ignored: it costs a request.
 */
export function saveProfileWorkspace(
  rt: Runtime,
  ref: ProfileRef,
  workspace: { id: string; slug: string },
): void {
  try {
    const config = readConfig(rt);
    const profile = config?.profiles[ref.name];
    if (config === null || profile === undefined) return;
    if (profile.url !== ref.url || profile.apiKey !== ref.apiKey) return;
    if (profile.workspaceId === workspace.id && profile.workspace === workspace.slug) return;
    config.profiles[ref.name] = {
      ...profile,
      workspaceId: workspace.id,
      workspace: workspace.slug,
    };
    writeConfig(rt, config);
  } catch {
    // A config that cannot be written only costs one more request later.
  }
}

/** Saves the identity of the profile the credentials came from, if any. */
export function rememberWorkspace(
  rt: Runtime,
  creds: Credentials,
  workspace: { id: string; slug: string },
): void {
  if (creds.profile === null) return;
  saveProfileWorkspace(
    rt,
    { name: creds.profile, url: creds.url, apiKey: creds.apiKey },
    workspace,
  );
}

export function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value.trim();
}
