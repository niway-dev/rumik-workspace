import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { authError, usageError } from "./errors";
import { writePrivateFile } from "./private";
import type { Runtime } from "./runtime";

export type Profile = { url: string; apiKey: string };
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
      if (typeof url === "string" && typeof apiKey === "string") profiles[name] = { url, apiKey };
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

const NO_CREDENTIALS =
  "No credentials. Set RUMIK_URL and RUMIK_API_KEY, or run `rumik auth login --url <url> --key <key>`.";

/**
 * Resolves credentials with an all-or-nothing rule (first match wins, and every source provides
 * both URL and API key):
 * 1. Explicit `--profile <name>`: that stored profile only (ignores the environment).
 * 2. Both `RUMIK_URL` and `RUMIK_API_KEY` set: the environment only (the config file is not read).
 * 3. Exactly one of `RUMIK_URL` or `RUMIK_API_KEY` set: an error (never falls through to a profile).
 * 4. `RUMIK_PROFILE`, else the stored default (or sole) profile.
 */
export function resolveCredentials(rt: Runtime, profileFlag?: string): Credentials {
  const explicitProfile = nonEmpty(profileFlag);
  if (profileFlag !== undefined && explicitProfile === undefined) {
    throw usageError("--profile must not be empty.", { field: "profile" });
  }
  if (explicitProfile !== undefined) {
    const config = readConfig(rt);
    const names = config === null ? [] : Object.keys(config.profiles);
    const profile = config?.profiles[explicitProfile];
    if (profile === undefined) {
      throw authError(
        `No profile "${explicitProfile}" in ${configPath(rt)}. Profiles: ${names.length === 0 ? "none" : names.join(", ")}.`,
      );
    }
    return {
      url: profile.url,
      apiKey: profile.apiKey,
      profile: explicitProfile,
      source: { url: "file", apiKey: "file" },
    };
  }

  const envUrl = nonEmpty(rt.env.RUMIK_URL);
  const envKey = nonEmpty(rt.env.RUMIK_API_KEY);
  if (envUrl !== undefined && envKey !== undefined) {
    return {
      url: envUrl,
      apiKey: envKey,
      profile: null,
      source: { url: "env", apiKey: "env" },
    };
  }
  if (envUrl !== undefined || envKey !== undefined) {
    const [setName, missingName] =
      envUrl === undefined ? ["RUMIK_API_KEY", "RUMIK_URL"] : ["RUMIK_URL", "RUMIK_API_KEY"];
    throw authError(
      `${setName} is set without ${missingName}. Set ${missingName} too, or unset ${setName} to use a stored profile.`,
    );
  }

  const envProfile = nonEmpty(rt.env.RUMIK_PROFILE);
  const config = readConfig(rt);
  if (config === null) {
    if (envProfile !== undefined) {
      throw authError(`No profile "${envProfile}" in ${configPath(rt)}. Profiles: none.`);
    }
    throw authError(NO_CREDENTIALS);
  }
  const names = Object.keys(config.profiles);
  const profileName = envProfile ?? config.default ?? (names.length === 1 ? names[0] : undefined);
  if (profileName === undefined) {
    throw authError(
      names.length === 0
        ? NO_CREDENTIALS
        : `Several profiles exist (${names.join(", ")}) and none is the default. Pass --profile <name>.`,
    );
  }
  const profile = config.profiles[profileName];
  if (profile === undefined) {
    throw authError(
      `No profile "${profileName}" in ${configPath(rt)}. Profiles: ${names.length === 0 ? "none" : names.join(", ")}.`,
    );
  }
  return {
    url: profile.url,
    apiKey: profile.apiKey,
    profile: profileName,
    source: { url: "file", apiKey: "file" },
  };
}

export function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value.trim();
}
