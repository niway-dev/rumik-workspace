import { RumikClient, normalizeBaseUrl } from "@rumik/agent-sdk";
import type { Command } from "../ctx";
import {
  DEFAULT_PROFILE,
  configPath,
  keyPrefix,
  readConfig,
  resolveCredentials,
  writeConfig,
  type ConfigFile,
} from "../config";
import { authError, usageError } from "../errors";

const login: Command = {
  path: ["auth", "login"],
  summary: "Store a URL and API key as a profile (verified with agent.whoami first).",
  usage: "auth login --url <url> --key <key> [--profile <name>] [--no-verify]",
  example:
    "rumik auth login --url https://happy-otter-123.convex.site --key rmk_... --profile work",
  options: {
    url: {
      type: "string",
      placeholder: "url",
      description: "The Convex site URL (or set RUMIK_URL). https only, http for localhost.",
    },
    key: {
      type: "string",
      placeholder: "key",
      description: "The agent API key, rmk_ plus 43 characters (or set RUMIK_API_KEY).",
    },
    default: { type: "boolean", description: "Make this profile the default even if another is." },
    "no-verify": { type: "boolean", description: "Store without calling the server." },
  },
  positionals: [],
  async run(ctx) {
    const url = ctx.opts.str("url") ?? ctx.rt.env.RUMIK_URL;
    const apiKey = ctx.opts.str("key") ?? ctx.rt.env.RUMIK_API_KEY;
    if (url === undefined || url.trim() === "" || apiKey === undefined || apiKey.trim() === "") {
      throw usageError(
        `Missing ${url === undefined || url.trim() === "" ? "--url" : "--key"}. Pass --url <url> --key <key> (or set RUMIK_URL and RUMIK_API_KEY). Mint a key in Settings > Agents; the URL is your Convex site, https://<deployment>.convex.site.`,
        { field: url === undefined || url.trim() === "" ? "url" : "key" },
      );
    }
    const normalized = normalizeBaseUrl(url.trim());
    const profileName = ctx.opts.str("profile") ?? ctx.rt.env.RUMIK_PROFILE ?? DEFAULT_PROFILE;
    if (!/^[\w.-]+$/.test(profileName)) {
      throw usageError(
        `Profile name "${profileName}" may hold only letters, digits, "_", "-" and ".".`,
        {
          field: "profile",
        },
      );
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

    const config: ConfigFile = readConfig(ctx.rt) ?? { profiles: {} };
    config.profiles[profileName] = { url: normalized, apiKey: apiKey.trim() };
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

const status: Command = {
  path: ["auth", "status"],
  summary: "Show which URL and key the next command would use (no request is sent).",
  usage: "auth status [--json]",
  example: "rumik auth status --json",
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
      }));
    const creds = resolveCredentials(ctx.rt, ctx.opts.str("profile"));
    const value = {
      configPath: configPath(ctx.rt),
      active: {
        profile: creds.profile,
        url: creds.url,
        keyPrefix: keyPrefix(creds.apiKey),
        source: creds.source,
      },
      profiles,
    };
    const lines = [
      `Active: ${creds.url}, key ${keyPrefix(creds.apiKey)}`,
      `  profile: ${creds.profile ?? "(none, from the environment)"}; url from ${creds.source.url}, key from ${creds.source.apiKey}`,
      `Config file: ${value.configPath}`,
      profiles.length === 0
        ? "Profiles: none"
        : `Profiles: ${profiles.map((p) => `${p.name}${p.default ? " (default)" : ""}`).join(", ")}`,
    ];
    ctx.print(value, lines.join("\n"));
  },
};

const logout: Command = {
  path: ["auth", "logout"],
  summary: "Remove a stored profile (the key is not revoked; do that in Settings > Agents).",
  usage: "auth logout [--profile <name>]",
  example: "rumik auth logout --profile work",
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
