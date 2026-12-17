import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { authError, usageError } from "./errors";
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
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  chmodSync(temp, 0o600);
  renameSync(temp, path);
  return path;
}

const NO_CREDENTIALS =
  "No credentials. Set RUMIK_URL and RUMIK_API_KEY, or run `rumik auth login --url <url> --key <key>`.";

/**
 * Environment over file, `--profile` over the file's default. When `RUMIK_URL` and `RUMIK_API_KEY`
 * are both set (and no profile is named) the file is not even read, so CI and agents never touch disk.
 */
export function resolveCredentials(rt: Runtime, profileFlag?: string): Credentials {
  const envUrl = nonEmpty(rt.env.RUMIK_URL);
  const envKey = nonEmpty(rt.env.RUMIK_API_KEY);
  const named = nonEmpty(profileFlag) ?? nonEmpty(rt.env.RUMIK_PROFILE);
  if (envUrl !== undefined && envKey !== undefined) {
    return {
      url: envUrl,
      apiKey: envKey,
      profile: null,
      source: { url: "env", apiKey: "env" },
    };
  }
  const config = readConfig(rt);
  if (config === null) {
    if (envUrl !== undefined || envKey !== undefined) {
      throw authError(
        `${envUrl === undefined ? "RUMIK_URL" : "RUMIK_API_KEY"} is missing; set both, or run \`rumik auth login\` to store a profile.`,
      );
    }
    throw authError(NO_CREDENTIALS);
  }
  const names = Object.keys(config.profiles);
  const profileName = named ?? config.default ?? (names.length === 1 ? names[0] : undefined);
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
  const url = envUrl ?? profile.url;
  const apiKey = envKey ?? profile.apiKey;
  return {
    url,
    apiKey,
    profile: profileName,
    source: {
      url: envUrl === undefined ? "file" : "env",
      apiKey: envKey === undefined ? "file" : "env",
    },
  };
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : value.trim();
}
