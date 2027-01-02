import { RumikClient, normalizeBaseUrl } from "@rumik/agent-sdk";
import { RUMIK_CLOUD_SITE_URL } from "@rumik/domain/deployment";
import type { Command } from "../ctx";
import {
  DEFAULT_PROFILE,
  configPath,
  formatWorkspaces,
  keyPrefix,
  listWorkspaces,
  nonEmpty,
  readConfig,
  resolveSiteUrl,
  writeConfig,
  type ConfigFile,
  type Profile,
} from "../config";
import { probeProfile } from "../destination";
import { authError, usageError } from "../errors";
import { describeError } from "../nextStep";

const PROFILE_NAME = /^[\w.-]+$/;

function assertProfileName(name: string): void {
  if (!PROFILE_NAME.test(name)) {
    throw usageError(`Profile name "${name}" may hold only letters, digits, "_", "-" and ".".`, {
      field: "profile",
    });
  }
}

function serverKey(url: string): string {
  try {
    return normalizeBaseUrl(resolveSiteUrl(url));
  } catch {
    return url.replace(/\/+$/, "");
  }
}

const login: Command = {
  path: ["auth", "login"],
  summary: "Store a URL and API key as a profile (verified with agent.whoami first).",
  usage: "auth login --key <key> [--url <url>] [--profile <name>] [--no-verify]",
  example: "rumik auth login --key rmk_...",
  destination: "local",
  options: {
    url: {
      type: "string",
      placeholder: "url",
      description:
        "Override Rumik Cloud with your Convex site URL (requires --key). HTTPS only, HTTP for localhost.",
    },
    key: {
      type: "string",
      placeholder: "key",
      description:
        "The agent API key, rmk_ plus 43 characters (defaults to Rumik Cloud; or set both RUMIK_URL and RUMIK_API_KEY).",
    },
    default: { type: "boolean", description: "Make this profile the default even if another is." },
    "no-verify": { type: "boolean", description: "Store without calling the server." },
  },
  positionals: [],
  async run(ctx) {
    const hasFlagUrl = ctx.opts.has("url");
    const hasFlagKey = ctx.opts.has("key");
    const flagUrl = hasFlagUrl ? nonEmpty(ctx.opts.str("url")) : RUMIK_CLOUD_SITE_URL;
    const flagKey = nonEmpty(ctx.opts.str("key"));
    let url: string;
    let apiKey: string;
    if (hasFlagUrl || hasFlagKey) {
      if (flagUrl === undefined || flagKey === undefined) {
        const missing = flagUrl === undefined ? "url" : "key";
        throw usageError(`Missing --${missing}. Provide a non-empty --${missing} value.`, {
          field: missing,
        });
      }
      url = flagUrl;
      apiKey = flagKey;
    } else {
      const envUrl = nonEmpty(ctx.rt.env.RUMIK_URL);
      const envKey = nonEmpty(ctx.rt.env.RUMIK_API_KEY);
      if (envUrl !== undefined && envKey !== undefined) {
        url = envUrl;
        apiKey = envKey;
      } else if (envUrl !== undefined || envKey !== undefined) {
        const [setName, missingName, field] =
          envUrl === undefined
            ? ["RUMIK_API_KEY", "RUMIK_URL", "url"]
            : ["RUMIK_URL", "RUMIK_API_KEY", "key"];
        throw usageError(
          `${setName} is set without ${missingName}. Set ${missingName} too, or unset ${setName} and pass --key <key> for Cloud (add --url <url> for another server).`,
          { field },
        );
      } else {
        throw usageError(
          "Missing --key. Mint a key in Settings > Agents. Pass --key <key> for Rumik Cloud, add --url <url> for another server, or set both RUMIK_URL and RUMIK_API_KEY.",
          { field: "key" },
        );
      }
    }
    const normalized = normalizeBaseUrl(resolveSiteUrl(url));
    const explicitName = ctx.opts.str("profile");
    const envName = nonEmpty(ctx.rt.env.RUMIK_PROFILE);
    const intendedName = explicitName ?? envName ?? DEFAULT_PROFILE;
    if (explicitName !== undefined) assertProfileName(explicitName);
    else if (envName !== undefined) assertProfileName(envName);
    if (hasFlagKey && !hasFlagUrl) {
      const envUrl = nonEmpty(ctx.rt.env.RUMIK_URL);
      const storedUrl = readConfig(ctx.rt)?.profiles[intendedName]?.url;
      const cloud = normalizeBaseUrl(RUMIK_CLOUD_SITE_URL);
      if (
        [envUrl, storedUrl].some((site) => site && normalizeBaseUrl(resolveSiteUrl(site)) !== cloud)
      ) {
        throw usageError(
          "RUMIK_URL or this profile points to another server. Pass --url <url> (or --url cloud) with --key to confirm the destination.",
          { field: "url" },
        );
      }
    }
    const client = new RumikClient({
      baseUrl: normalized,
      apiKey: apiKey.trim(),
      client: "cli",
      ...(ctx.rt.fetch === undefined ? {} : { fetch: ctx.rt.fetch }),
      ...(ctx.rt.retry === undefined ? {} : { retry: ctx.rt.retry }),
      ...(ctx.rt.sleep === undefined ? {} : { sleep: ctx.rt.sleep }),
    });
    let identity: Awaited<ReturnType<RumikClient["whoami"]>> | undefined;
    if (!ctx.opts.bool("no-verify")) identity = await client.whoami();

    const learned: Array<{
      name: string;
      url: string;
      apiKey: string;
      workspace: { id: string; slug: string };
    }> = [];
    const probes = new Map<string, Awaited<ReturnType<typeof probeProfile>>>();
    const sameWorkspace = async (name: string, profile: Profile): Promise<boolean> => {
      let id = nonEmpty(profile.workspaceId);
      if (id === undefined) {
        const probeKey = `${name}\n${profile.url}\n${profile.apiKey}`;
        let hit = probes.get(probeKey);
        if (hit === undefined) {
          hit = await probeProfile(ctx.rt, profile);
          probes.set(probeKey, hit);
          if (hit.workspace !== null) {
            learned.push({
              name,
              url: profile.url,
              apiKey: profile.apiKey,
              workspace: hit.workspace,
            });
          }
        }
        if (hit.workspace === null) return false;
        id = hit.workspace.id;
      }
      return (
        identity !== undefined &&
        id === identity.workspace.id &&
        serverKey(profile.url) === normalized
      );
    };
    const chooseProfileName = async (current: ConfigFile): Promise<string> => {
      if (explicitName !== undefined) return explicitName;
      if (identity === undefined) {
        const candidate = envName ?? DEFAULT_PROFILE;
        assertProfileName(candidate);
        if (current.profiles[candidate] !== undefined) {
          throw usageError(
            `Profile "${candidate}" already exists. Pass --profile <name> to replace it.`,
            { field: "profile" },
          );
        }
        return candidate;
      }
      if (envName !== undefined) {
        assertProfileName(envName);
        const existing = current.profiles[envName];
        if (existing !== undefined && !(await sameWorkspace(envName, existing))) {
          throw usageError(
            `Profile "${envName}" holds another workspace. Pass --profile <name> to replace it, or unset RUMIK_PROFILE.`,
            { field: "profile" },
          );
        }
        return envName;
      }
      const existingDefault = current.profiles[DEFAULT_PROFILE];
      if (
        existingDefault === undefined ||
        (await sameWorkspace(DEFAULT_PROFILE, existingDefault))
      ) {
        return DEFAULT_PROFILE;
      }
      const slug = identity.workspace.slug;
      if (!PROFILE_NAME.test(slug)) {
        throw usageError(
          `Workspace slug "${slug}" is not a valid profile name. Pass --profile <name>.`,
          { field: "profile" },
        );
      }
      const existingSlug = current.profiles[slug];
      if (existingSlug !== undefined && !(await sameWorkspace(slug, existingSlug))) {
        throw usageError(
          `Profile "${slug}" holds another workspace. Pass --profile <name> to choose a profile name.`,
          { field: "profile" },
        );
      }
      return slug;
    };

    let config: ConfigFile;
    let profileName: string;
    for (;;) {
      config = readConfig(ctx.rt) ?? { profiles: {} };
      const before = probes.size;
      profileName = await chooseProfileName(config);
      if (probes.size === before) break;
    }
    for (const item of learned) {
      const current = config.profiles[item.name];
      if (
        current !== undefined &&
        current.url === item.url &&
        current.apiKey === item.apiKey &&
        nonEmpty(current.workspaceId) === undefined
      ) {
        config.profiles[item.name] = {
          ...current,
          workspaceId: item.workspace.id,
          workspace: item.workspace.slug,
        };
      }
    }
    config.profiles[profileName] = {
      url: normalized,
      apiKey: apiKey.trim(),
      ...(identity === undefined
        ? {}
        : { workspaceId: identity.workspace.id, workspace: identity.workspace.slug }),
    };
    if (ctx.opts.bool("default") || config.default === undefined) config.default = profileName;
    const path = writeConfig(ctx.rt, config);

    const value = {
      profile: profileName,
      default: config.default === profileName,
      configPath: path,
      url: normalized,
      keyPrefix: keyPrefix(apiKey.trim()),
      verified: identity !== undefined,
      ...(identity === undefined
        ? {}
        : {
            agent: identity.agent.name,
            workspace: identity.workspace.slug,
            scopes: identity.scopes,
          }),
    };
    ctx.print(
      value,
      [
        `Saved profile "${profileName}"${value.default ? " (default)" : ""} to ${path} (mode 0600).`,
        identity === undefined
          ? "Not verified (--no-verify). Run `rumik doctor` to check it."
          : `Verified: agent "${identity.agent.name}" in workspace ${identity.workspace.slug}, scopes ${identity.scopes.join(", ")}.`,
        "Next: `rumik doctor`, then `rumik guide`.",
      ].join("\n"),
    );
  },
};

const DESTINATION_REASONS = new Set([
  "destination_required",
  "unknown_workspace",
  "ambiguous_workspace",
  "link_workspace",
  "key_workspace",
  "no_profile_for_link",
]);

const status: Command = {
  path: ["auth", "status"],
  summary: "Show which URL and key the next command would use (no request is sent).",
  usage: "auth status [--json]",
  example: "rumik auth status --json",
  destination: "report",
  destinationOffline: true,
  options: {},
  positionals: [],
  async run(ctx) {
    const config = readConfig(ctx.rt);
    const profiles = Object.entries(config?.profiles ?? {})
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, profile]) => ({
        name,
        default: config?.default === name,
        url: profile.url,
        keyPrefix: keyPrefix(profile.apiKey),
        workspace: profile.workspace ?? "unknown",
      }));
    const workspaces = listWorkspaces(ctx.rt);
    const resolution = ctx.resolution;
    const creds = resolution?.creds ?? null;
    if (creds === null) {
      const error = resolution?.error ?? null;
      if (
        error !== null &&
        error.reason !== undefined &&
        DESTINATION_REASONS.has(error.reason) &&
        profiles.length > 0
      ) {
        const text = [
          `Active: none (${error.message})`,
          "guide: rumik guide errors",
          `Config file: ${configPath(ctx.rt)}`,
          `Profiles: ${profiles.map((p) => `${p.name}${p.default ? " (default)" : ""} [${p.workspace}]`).join(", ")}`,
          `Workspaces: ${formatWorkspaces(workspaces)}`,
        ];
        ctx.print(
          {
            configPath: configPath(ctx.rt),
            active: null,
            reason: error.reason,
            message: error.message,
            guide: "errors",
            ...(error.candidates === undefined ? {} : { candidates: error.candidates }),
            profiles,
            workspaces,
          },
          text.join("\n"),
        );
        return;
      }
      if (error !== null) throw error;
      void ctx.creds();
      return;
    }
    const activeWorkspace = resolution?.workspace?.slug ?? "unknown";
    const mismatch = resolution?.mismatch ?? null;
    const value = {
      configPath: configPath(ctx.rt),
      active: {
        profile: creds.profile,
        url: creds.url,
        keyPrefix: keyPrefix(creds.apiKey),
        source: creds.source,
        workspace: activeWorkspace,
      },
      profiles,
      workspaces,
      ...(mismatch === null ? {} : { mismatch: describeError(mismatch, { path: [] }) }),
    };
    const lines = [
      `Active: ${creds.url}, key ${keyPrefix(creds.apiKey)}`,
      `  profile: ${creds.profile ?? "(none, from the environment)"}; url from ${creds.source.url}, key from ${creds.source.apiKey}`,
      `  workspace: ${activeWorkspace}`,
      ...(mismatch === null ? [] : [`  mismatch: ${mismatch.message}`]),
      `Config file: ${value.configPath}`,
      profiles.length === 0
        ? "Profiles: none"
        : `Profiles: ${profiles.map((p) => `${p.name}${p.default ? " (default)" : ""} [${p.workspace}]`).join(", ")}`,
      `Workspaces: ${formatWorkspaces(workspaces)}`,
    ];
    ctx.print(value, lines.join("\n"));
  },
};

const logout: Command = {
  path: ["auth", "logout"],
  summary: "Remove a stored profile (the key is not revoked; do that in Settings > Agents).",
  usage: "auth logout [--profile <name>]",
  example: "rumik auth logout --profile work",
  destination: "local",
  options: {},
  positionals: [],
  async run(ctx) {
    const config = readConfig(ctx.rt);
    const name = ctx.opts.str("profile") ?? config?.default ?? DEFAULT_PROFILE;
    if (config === null || config.profiles[name] === undefined) {
      throw authError(
        `No profile "${name}" to remove. Profiles: ${config === null || Object.keys(config.profiles).length === 0 ? "none" : Object.keys(config.profiles).join(", ")}.`,
      );
    }
    delete config.profiles[name];
    if (config.default === name) {
      const rest = Object.keys(config.profiles);
      if (rest.length === 1 && rest[0] !== undefined) config.default = rest[0];
      else delete config.default;
    }
    writeConfig(ctx.rt, config);
    ctx.print(
      { removed: name, remaining: Object.keys(config.profiles).sort() },
      `Removed profile "${name}". The key still works until you revoke it in Settings > Agents.`,
    );
  },
};

export const authCommands: Command[] = [login, status, logout];
