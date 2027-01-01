import { mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
  RumikApiError,
  RumikClient,
  normalizeBaseUrl,
  type WhoAmI,
  type WorkspaceCandidate,
} from "@rumik/agent-sdk";
import { fileContextStore } from "./cache";
import { readManifest } from "./checkout/manifest";
import {
  cacheDir,
  nonEmpty,
  readConfig,
  resolveSiteUrl,
  saveProfileWorkspace,
  type ConfigFile,
  type Credentials,
  type Profile,
} from "./config";
import { authError, checkoutWorkspaceError, normalizeError } from "./errors";
import { findLink, type FoundLink } from "./link";
import { writePrivateFile } from "./private";
import type { Runtime } from "./runtime";

export type WorkspaceRef = { id: string; slug: string };
export type DestinationSource =
  | { source: "flag"; input: string }
  | { source: "link"; path: string; id: string; slug: string }
  | { source: "checkout"; path: string; id: string };

export type DestinationResolution = {
  creds: Credentials | null;
  error: RumikApiError | null;
  mismatch: RumikApiError | null;
  workspace: WorkspaceRef | null;
};

export type ResolveOptions = {
  mode: "required" | "report";
  offline?: boolean;
  checkoutDir?: string;
};

const NO_CREDENTIALS =
  "No credentials. Set RUMIK_URL and RUMIK_API_KEY, or run `rumik auth login --key <key>` for Rumik Cloud (add --url <url> for another server).";
const IDENTITY_TTL_MS = 60_000;
const PROBE_TIMEOUT_MS = 5_000;

type Entry = { name: string; profile: Profile };
type ProfileHit = { workspace: WorkspaceRef; who: WhoAmI } | { workspace: null; error: unknown };
export type { ProfileHit };

function workspaceOf(profile: Profile): WorkspaceRef | null {
  const id = nonEmpty(profile.workspaceId);
  const slug = nonEmpty(profile.workspace);
  return id === undefined || slug === undefined ? null : { id, slug };
}

function serverKey(url: string): string {
  try {
    return normalizeBaseUrl(resolveSiteUrl(url));
  } catch {
    return url.replace(/\/+$/, "");
  }
}

export function credentialsOf(name: string, profile: Profile): Credentials {
  return {
    url: profile.url,
    apiKey: profile.apiKey,
    profile: name,
    source: { url: "file", apiKey: "file" },
  };
}

function entriesOf(config: ConfigFile | null): Entry[] {
  if (config === null) return [];
  return Object.entries(config.profiles).map(([name, profile]) => ({ name, profile }));
}

function candidatesOf(entries: readonly Entry[]): WorkspaceCandidate[] {
  const seen = new Set<string>();
  const out: WorkspaceCandidate[] = [];
  for (const entry of entries) {
    const workspace = workspaceOf(entry.profile);
    if (workspace === null) continue;
    const key = `${serverKey(entry.profile.url)}\n${workspace.id}\n${workspace.slug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ workspace: workspace.slug });
  }
  return out;
}

function withCandidates(
  error: RumikApiError,
  candidates: readonly WorkspaceCandidate[],
): RumikApiError {
  if (candidates.length === 0) return error;
  return new RumikApiError({
    code: error.code,
    message: error.message,
    status: 0,
    ...(error.reason === undefined ? {} : { reason: error.reason }),
    candidates,
  });
}

function destinationError(
  reason: string,
  message: string,
  candidates?: readonly WorkspaceCandidate[],
): RumikApiError {
  return new RumikApiError({
    code: "VALIDATION",
    status: 0,
    reason,
    message,
    ...(candidates === undefined || candidates.length === 0 ? {} : { candidates }),
  });
}

function mismatchWorkspaceError(
  dest: DestinationSource,
  workspace: WorkspaceRef,
  source: "profile" | "environment" = "profile",
): RumikApiError {
  const envNote =
    source === "environment" && dest.source !== "checkout"
      ? " Unset RUMIK_URL and RUMIK_API_KEY to use a stored profile."
      : "";
  if (dest.source === "link") {
    return new RumikApiError({
      code: "FORBIDDEN",
      status: 0,
      reason: "link_workspace",
      message: `${dest.path} links this repository to workspace "${dest.slug}", but the key belongs to workspace "${workspace.slug}".${envNote}`,
    });
  }
  if (dest.source === "checkout") {
    return checkoutWorkspaceError(
      `The checkout "${dest.path}" belongs to workspace "${dest.id}", but the key belongs to workspace "${workspace.slug}".`,
    );
  }
  return new RumikApiError({
    code: "FORBIDDEN",
    status: 0,
    reason: "key_workspace",
    message: `The key belongs to workspace "${workspace.slug}", not "${dest.input}".${envNote}`,
  });
}

function matchesDest(dest: DestinationSource, workspace: WorkspaceRef): boolean {
  if (dest.source === "link" || dest.source === "checkout") return workspace.id === dest.id;
  return workspace.id === dest.input || workspace.slug === dest.input;
}

function destinationWorkspace(dest: DestinationSource, workspace: WorkspaceRef): WorkspaceRef {
  if (dest.source === "link") return { id: dest.id, slug: workspace.slug };
  return { id: workspace.id, slug: workspace.slug };
}

function destinationName(dest: DestinationSource): string {
  if (dest.source === "link") return `workspace "${dest.slug}"`;
  if (dest.source === "checkout") return `workspace "${dest.id}"`;
  return `"${dest.input}"`;
}

function resultError(error: RumikApiError): DestinationResolution {
  return { creds: null, error, mismatch: null, workspace: null };
}

function resultOk(
  creds: Credentials,
  workspace: WorkspaceRef | null = null,
): DestinationResolution {
  return { creds, error: null, mismatch: null, workspace };
}

function resultMismatch(
  mismatch: RumikApiError,
  creds: Credentials,
  workspace: WorkspaceRef | null,
): DestinationResolution {
  return { creds, error: null, mismatch, workspace };
}

function readConfigOrError(rt: Runtime): { config: ConfigFile | null } | { error: RumikApiError } {
  try {
    return { config: readConfig(rt) };
  } catch (error) {
    return { error: normalizeError(error) };
  }
}

function fallbackEntry(config: ConfigFile | null): Entry | null {
  if (config === null) return null;
  const names = Object.keys(config.profiles);
  if (names.length === 0) return null;
  if (config.default !== undefined) {
    const profile = config.profiles[config.default];
    if (profile !== undefined) return { name: config.default, profile };
  }
  if (names.length === 1 && names[0] !== undefined) {
    return { name: names[0], profile: config.profiles[names[0]]! };
  }
  return null;
}

function failureOrFallback(
  config: ConfigFile | null,
  error: RumikApiError,
  mode: ResolveOptions["mode"],
): DestinationResolution {
  if (mode === "required") return resultError(error);
  const fallback = fallbackEntry(config);
  if (fallback === null) return resultError(error);
  return resultMismatch(
    error,
    credentialsOf(fallback.name, fallback.profile),
    workspaceOf(fallback.profile),
  );
}

async function hitProfile(rt: Runtime, profile: Profile): Promise<ProfileHit> {
  try {
    const client = new RumikClient({
      baseUrl: profile.url,
      apiKey: profile.apiKey,
      client: "cli",
      retry: { maxRetries: 0 },
      timeoutMs: PROBE_TIMEOUT_MS,
      ...(rt.fetch === undefined ? {} : { fetch: rt.fetch }),
    });
    const who: WhoAmI = await client.whoami();
    return { workspace: { id: who.workspace.id, slug: who.workspace.slug }, who };
  } catch (error) {
    return { workspace: null, error };
  }
}

async function askProfile(rt: Runtime, entry: Entry): Promise<ProfileHit> {
  const hit = await hitProfile(rt, entry.profile);
  if (hit.workspace !== null) {
    saveProfileWorkspace(
      rt,
      { name: entry.name, url: entry.profile.url, apiKey: entry.profile.apiKey },
      hit.workspace,
    );
    entry.profile.workspaceId = hit.workspace.id;
    entry.profile.workspace = hit.workspace.slug;
  }
  return hit;
}

export async function probeProfile(rt: Runtime, profile: Profile): Promise<ProfileHit> {
  return await hitProfile(rt, profile);
}

type UnverifiedAsk = {
  unanswered: Array<{ name: string; error: unknown }>;
  hits: Map<string, ProfileHit>;
};

async function askUnverified(rt: Runtime, entries: readonly Entry[]): Promise<UnverifiedAsk> {
  const unverified = entries.filter((entry) => workspaceOf(entry.profile) === null);
  const hits = new Map<string, ProfileHit>();
  const unanswered: Array<{ name: string; error: unknown }> = [];
  if (unverified.length === 0) return { unanswered, hits };
  const results = await Promise.all(
    unverified.map(async (entry) => ({ entry, hit: await askProfile(rt, entry) })),
  );
  for (const { entry, hit } of results) {
    hits.set(entry.name, hit);
    if (hit.workspace === null) unanswered.push({ name: entry.name, error: hit.error });
  }
  return { unanswered, hits };
}

async function teamCandidates(
  rt: Runtime,
  entries: readonly Entry[],
  team: string,
  knownHits: ReadonlyMap<string, ProfileHit>,
): Promise<WorkspaceCandidate[]> {
  const wanted = team.trim().toUpperCase();
  const hits = await Promise.all(
    entries.map(async (entry) => {
      const known = knownHits.get(entry.name);
      return { entry, hit: known ?? (await hitProfile(rt, entry.profile)) };
    }),
  );
  const candidates: WorkspaceCandidate[] = [];
  const seen = new Set<string>();
  for (const { entry, hit } of hits) {
    if (hit.workspace === null) continue;
    if (!hit.who.teams.some((row) => row.key.toUpperCase() === wanted)) continue;
    const key = `${serverKey(entry.profile.url)}\n${hit.workspace.id}\n${hit.workspace.slug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({
      workspace: hit.workspace.slug,
      teams: hit.who.teams.map((row) => row.key),
    });
  }
  return candidates;
}

function unansweredNote(names: readonly { name: string }[]): string {
  if (names.length === 0) return "";
  return ` Profile(s) ${names.map((row) => `"${row.name}"`).join(", ")} did not answer.`;
}

// See docs/features/cli.md (team_elsewhere).
export async function findTeamElsewhere(
  rt: Runtime,
  activeProfile: string | null,
  team: string,
): Promise<RumikApiError | null> {
  const wanted = team.trim().toUpperCase();
  if (wanted === "") return null;
  const read = readConfigOrError(rt);
  if ("error" in read) return null;
  const entries = entriesOf(read.config).filter((entry) => entry.name !== activeProfile);
  if (entries.length === 0) return null;
  const hits = await Promise.all(
    entries.map(async (entry) => ({ entry, hit: await askProfile(rt, entry) })),
  );
  const candidates: WorkspaceCandidate[] = [];
  const seen = new Set<string>();
  for (const { entry, hit } of hits) {
    if (hit.workspace === null) continue;
    const match = hit.who.teams.find((row) => row.key.toUpperCase() === wanted);
    if (match === undefined) continue;
    const key = `${serverKey(entry.profile.url)}\n${hit.workspace.id}\n${hit.workspace.slug}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({ workspace: hit.workspace.slug, teams: [match.key] });
  }
  if (candidates.length === 0) return null;
  const list = candidates.map((candidate) => `"${candidate.workspace}"`).join(", ");
  return new RumikApiError({
    code: "VALIDATION",
    status: 0,
    reason: "team_elsewhere",
    message: `Team "${team.trim()}" is not in this workspace. It is in workspace ${list}.`,
    candidates,
  });
}

function identityCachePath(rt: Runtime, creds: Pick<Credentials, "url" | "apiKey">): string {
  const { path } = fileContextStore(rt, creds);
  return join(dirname(path), basename(path).replace(/^context-/, "identity-"));
}

function readIdentityCache(
  rt: Runtime,
  creds: Pick<Credentials, "url" | "apiKey">,
): WorkspaceRef | null {
  try {
    const parsed = JSON.parse(readFileSync(identityCachePath(rt, creds), "utf8")) as {
      fetchedAt?: unknown;
      workspace?: { id?: unknown; slug?: unknown };
    };
    if (typeof parsed.fetchedAt !== "number" || rt.now() - parsed.fetchedAt >= IDENTITY_TTL_MS) {
      return null;
    }
    const id = parsed.workspace?.id;
    const slug = parsed.workspace?.slug;
    if (typeof id !== "string" || typeof slug !== "string") return null;
    return { id, slug };
  } catch {
    return null;
  }
}

function writeIdentityCache(
  rt: Runtime,
  creds: Pick<Credentials, "url" | "apiKey">,
  workspace: WorkspaceRef,
): void {
  try {
    mkdirSync(cacheDir(rt), { recursive: true, mode: 0o700 });
    writePrivateFile(
      identityCachePath(rt, creds),
      JSON.stringify({ fetchedAt: rt.now(), workspace }),
    );
  } catch {
    // See docs/features/cli.md (identity cache).
  }
}

/** See docs/features/cli.md (identity cache). */
async function envIdentity(
  rt: Runtime,
  creds: Credentials,
): Promise<{ workspace: WorkspaceRef } | { workspace: null; error: unknown }> {
  try {
    const store = fileContextStore(rt, creds);
    const cached = await store.get();
    if (cached !== null && rt.now() - cached.fetchedAt < IDENTITY_TTL_MS) {
      return {
        workspace: { id: cached.whoami.workspace.id, slug: cached.whoami.workspace.slug },
      };
    }
  } catch {
    // See docs/features/cli.md (identity cache).
  }
  const cachedWorkspace = readIdentityCache(rt, creds);
  if (cachedWorkspace !== null) return { workspace: cachedWorkspace };
  try {
    const client = new RumikClient({
      baseUrl: creds.url,
      apiKey: creds.apiKey,
      client: "cli",
      now: rt.now,
      ...(rt.fetch === undefined ? {} : { fetch: rt.fetch }),
      ...(rt.retry === undefined ? {} : { retry: rt.retry }),
      ...(rt.sleep === undefined ? {} : { sleep: rt.sleep }),
    });
    const who = await client.whoami();
    const workspace = { id: who.workspace.id, slug: who.workspace.slug };
    if (who.scopes.includes("read")) writeIdentityCache(rt, creds, workspace);
    return { workspace };
  } catch (error) {
    return { workspace: null, error };
  }
}

function noProfileError(
  dest: Extract<DestinationSource, { source: "link" }>,
  unanswered: readonly { name: string }[],
  entries: readonly Entry[],
): RumikApiError {
  const candidates = candidatesOf(entries);
  return withCandidates(
    new RumikApiError({
      code: "FORBIDDEN",
      status: 0,
      reason: "no_profile_for_link",
      message: `${dest.path} links this repository to workspace "${dest.slug}", and no stored profile belongs to it. Run \`rumik auth login --url <url> --key <key>\` with a key of that workspace; a person must mint the key in Settings > Agents.${unansweredNote(unanswered)}`,
    }),
    candidates,
  );
}

function noProfileForCheckoutError(
  dest: Extract<DestinationSource, { source: "checkout" }>,
  unanswered: readonly { name: string }[],
  entries: readonly Entry[],
): RumikApiError {
  return withCandidates(
    new RumikApiError({
      code: "FORBIDDEN",
      status: 0,
      reason: "no_profile_for_link",
      message: `The checkout "${dest.path}" belongs to workspace "${dest.id}", and no stored profile belongs to that workspace. Run \`rumik auth login --url <url> --key <key>\` with a key of workspace "${dest.id}"; a person must mint the key in Settings > Agents.${unansweredNote(unanswered)}`,
    }),
    candidatesOf(entries),
  );
}

function unknownWorkspaceError(
  dest: Extract<DestinationSource, { source: "flag" }>,
  unanswered: readonly { name: string }[],
  entries: readonly Entry[],
): RumikApiError {
  const candidates = candidatesOf(entries);
  const known =
    candidates.length === 0
      ? ""
      : ` Known workspaces: ${candidates.map((candidate) => candidate.workspace).join(", ")}.`;
  return destinationError(
    "unknown_workspace",
    `No stored profile matches workspace "${dest.input}".${known}${unansweredNote(unanswered)}`,
    candidates,
  );
}

function ambiguousError(
  message: string,
  matches: readonly Entry[],
  entries: readonly Entry[],
): RumikApiError {
  const matching = candidatesOf(matches);
  return destinationError(
    "ambiguous_workspace",
    message,
    matching.length > 0 ? matching : candidatesOf(entries),
  );
}

async function resolveStoredForDestination(
  rt: Runtime,
  config: ConfigFile | null,
  dest: DestinationSource,
  mode: ResolveOptions["mode"],
  offline: boolean,
): Promise<DestinationResolution> {
  const entries = entriesOf(config);
  let matches = entries.filter((entry) => {
    const workspace = workspaceOf(entry.profile);
    return workspace !== null && matchesDest(dest, workspace);
  });
  let unanswered: Array<{ name: string; error: unknown }> = [];
  if (matches.length === 0 && !offline) {
    ({ unanswered } = await askUnverified(rt, entries));
    matches = entries.filter((entry) => {
      const workspace = workspaceOf(entry.profile);
      return workspace !== null && matchesDest(dest, workspace);
    });
  }
  if (matches.length === 0) {
    const error =
      dest.source === "link"
        ? noProfileError(dest, unanswered, entries)
        : dest.source === "checkout"
          ? noProfileForCheckoutError(dest, unanswered, entries)
          : unknownWorkspaceError(dest, unanswered, entries);
    return failureOrFallback(config, error, mode);
  }

  const servers = new Set(matches.map((entry) => serverKey(entry.profile.url)));
  const workspaces = new Set(matches.map((entry) => workspaceOf(entry.profile)!.id));
  if (servers.size > 1 || workspaces.size > 1) {
    const labels = candidatesOf(matches).map((candidate) => candidate.workspace);
    return failureOrFallback(
      config,
      ambiguousError(
        `Several profiles on different servers match ${destinationName(dest)} (${labels.join(", ")}); pass --profile <name> to choose one.`,
        matches,
        entries,
      ),
      mode,
    );
  }

  let chosen: Entry | undefined;
  if (matches.length === 1) {
    chosen = matches[0];
  } else {
    const envProfile = nonEmpty(rt.env.RUMIK_PROFILE);
    chosen = matches.find((entry) => entry.name === envProfile);
    if (chosen === undefined && config?.default !== undefined) {
      chosen = matches.find((entry) => entry.name === config.default);
    }
  }
  if (chosen === undefined) {
    const workspace = workspaceOf(matches[0]!.profile)!;
    return failureOrFallback(
      config,
      ambiguousError(
        `Several profiles belong to workspace "${workspace.slug}" on this server; pass --profile <name> to choose one.`,
        matches,
        entries,
      ),
      mode,
    );
  }
  const workspace = workspaceOf(chosen.profile)!;
  return resultOk(
    credentialsOf(chosen.name, chosen.profile),
    destinationWorkspace(dest, workspace),
  );
}

async function resolveStoredNoDestination(
  rt: Runtime,
  config: ConfigFile | null,
  mode: ResolveOptions["mode"],
  offline: boolean,
  team: string | undefined,
): Promise<DestinationResolution> {
  const entries = entriesOf(config);
  if (entries.length === 0) return resultError(authError(NO_CREDENTIALS));
  const envProfile = nonEmpty(rt.env.RUMIK_PROFILE);
  if (envProfile !== undefined) {
    const profile = config?.profiles[envProfile];
    if (profile === undefined) {
      const names = entries.map((entry) => entry.name);
      return resultError(
        authError(
          `No profile "${envProfile}" in config. Profiles: ${names.length === 0 ? "none" : names.join(", ")}.`,
        ),
      );
    }
    return resultOk(credentialsOf(envProfile, profile), workspaceOf(profile));
  }
  if (entries.length === 1) {
    const only = entries[0]!;
    return resultOk(credentialsOf(only.name, only.profile), workspaceOf(only.profile));
  }

  let unanswered: Array<{ name: string; error: unknown }> = [];
  let knownHits = new Map<string, ProfileHit>();
  if (!offline) ({ unanswered, hits: knownHits } = await askUnverified(rt, entries));
  const verified = entries.flatMap((entry) => {
    const workspace = workspaceOf(entry.profile);
    return workspace === null ? [] : [{ entry, workspace }];
  });
  if (verified.length === entries.length) {
    const servers = new Set(verified.map(({ entry }) => serverKey(entry.profile.url)));
    const ids = new Set(verified.map(({ workspace }) => workspace.id));
    if (servers.size === 1 && ids.size === 1) {
      const def =
        config?.default === undefined
          ? undefined
          : verified.find(({ entry }) => entry.name === config.default);
      if (def !== undefined) {
        return resultOk(credentialsOf(def.entry.name, def.entry.profile), def.workspace);
      }
      const first = verified[0]!.workspace;
      return resultError(
        destinationError(
          "ambiguous_workspace",
          `Several profiles belong to workspace "${first.slug}" on this server; pass --profile <name> to choose one.`,
          [{ workspace: first.slug }],
        ),
      );
    }
  }

  const count =
    new Set(
      verified.map(({ entry, workspace }) => `${serverKey(entry.profile.url)}\n${workspace.id}`),
    ).size +
    (entries.length - verified.length);
  const total = Math.max(count, 2);
  const candidates =
    team !== undefined && !offline
      ? await teamCandidates(rt, entries, team, knownHits)
      : candidatesOf(entries.filter((entry) => workspaceOf(entry.profile) !== null));
  const error = destinationError(
    "destination_required",
    `This machine has keys for ${total} workspaces and this folder is not linked to one.${unansweredNote(unanswered)}`,
    candidates,
  );
  return failureOrFallback(config, error, mode);
}

function findCheckoutWorkspace(
  rt: Runtime,
  dir: string,
): Extract<DestinationSource, { source: "checkout" }> | null {
  const root = resolve(rt.cwd, dir);
  try {
    if (!statSync(root).isDirectory()) return null;
  } catch {
    return null;
  }
  const manifest = readManifest(root);
  const id = nonEmpty(manifest?.workspaceId);
  return id === undefined ? null : { source: "checkout", path: dir, id };
}

async function resolveDestinationFor(
  rt: Runtime,
  opts: { has(name: string): boolean; str(name: string): string | undefined },
  options: ResolveOptions,
  checkout: Extract<DestinationSource, { source: "checkout" }> | null,
): Promise<DestinationResolution> {
  const wantedWorkspace = nonEmpty(opts.str("workspace"));
  const explicitProfile = nonEmpty(opts.str("profile"));
  const team = nonEmpty(opts.str("team"));

  const mode = options.mode;
  const offline = options.offline === true;

  let dest: DestinationSource | null = null;
  if (wantedWorkspace !== undefined) {
    dest = { source: "flag", input: wantedWorkspace };
  } else {
    let link: FoundLink | null = null;
    try {
      link = findLink(rt);
    } catch (error) {
      if (mode === "required") return resultError(normalizeError(error));
    }
    if (link !== null) {
      if (checkout !== null && checkout.id !== link.link.workspaceId) {
        return resultError(
          checkoutWorkspaceError(
            `The checkout "${checkout.path}" belongs to workspace "${checkout.id}", but ${link.path} links this repository to workspace "${link.link.workspace}". Pass --workspace <slug> of the checkout's workspace to use it here.`,
          ),
        );
      }
      dest = {
        source: "link",
        path: link.path,
        id: link.link.workspaceId,
        slug: link.link.workspace,
      };
    } else if (checkout !== null) {
      dest = checkout;
    }
  }

  if (explicitProfile !== undefined) {
    const read = readConfigOrError(rt);
    if ("error" in read) return resultError(read.error);
    const config = read.config;
    const profile = config?.profiles[explicitProfile];
    const names = config === null ? [] : Object.keys(config.profiles);
    if (profile === undefined) {
      return resultError(
        authError(
          `No profile "${explicitProfile}" in config. Profiles: ${names.length === 0 ? "none" : names.join(", ")}.`,
        ),
      );
    }
    const creds = credentialsOf(explicitProfile, profile);
    let workspace = workspaceOf(profile);
    if (dest !== null) {
      if (workspace === null) {
        if (offline) return resultOk(creds, null);
        const hit = await askProfile(rt, { name: explicitProfile, profile });
        if (hit.workspace === null) {
          const error = new RumikApiError({
            code: "FORBIDDEN",
            status: 0,
            reason:
              dest.source === "link"
                ? "link_workspace"
                : dest.source === "checkout"
                  ? "checkout_workspace"
                  : "key_workspace",
            message: `Could not check profile "${explicitProfile}" against ${destinationName(dest)}: ${normalizeError(hit.error).message}`,
          });
          return mode === "required" ? resultError(error) : resultMismatch(error, creds, null);
        }
        workspace = hit.workspace;
      }
      if (workspace !== null) {
        if (matchesDest(dest, workspace)) {
          return resultOk(creds, destinationWorkspace(dest, workspace));
        }
        const error = mismatchWorkspaceError(dest, workspace);
        return mode === "required" ? resultError(error) : resultMismatch(error, creds, workspace);
      }
    }
    return resultOk(creds, workspace);
  }

  const rawEnvUrl = nonEmpty(rt.env.RUMIK_URL);
  const envUrl = rawEnvUrl === undefined ? undefined : resolveSiteUrl(rawEnvUrl);
  const envKey = nonEmpty(rt.env.RUMIK_API_KEY);
  if (envUrl !== undefined && envKey !== undefined) {
    const creds: Credentials = {
      url: envUrl,
      apiKey: envKey,
      profile: null,
      source: { url: "env", apiKey: "env" },
    };
    if (dest !== null && !offline) {
      const identity = await envIdentity(rt, creds);
      if (identity.workspace === null) return resultError(normalizeError(identity.error));
      const workspace = identity.workspace;
      if (matchesDest(dest, workspace)) {
        return resultOk(creds, destinationWorkspace(dest, workspace));
      }
      const error = mismatchWorkspaceError(dest, workspace, "environment");
      return mode === "required" ? resultError(error) : resultMismatch(error, creds, workspace);
    }
    return resultOk(creds, null);
  }
  if (envUrl !== undefined || envKey !== undefined) {
    const [setName, missingName] =
      envUrl === undefined ? ["RUMIK_API_KEY", "RUMIK_URL"] : ["RUMIK_URL", "RUMIK_API_KEY"];
    return resultError(
      authError(
        `${setName} is set without ${missingName}. Set ${missingName} too, or unset ${setName} to use a stored profile.`,
      ),
    );
  }

  const read = readConfigOrError(rt);
  if ("error" in read) return resultError(read.error);
  const config = read.config;
  if (dest !== null) return resolveStoredForDestination(rt, config, dest, mode, offline);
  return resolveStoredNoDestination(rt, config, mode, offline, team);
}

/** Decides the destination and the key for one command, in the order of docs/specs/2027-01-01-cli-destination-design.md. */
export async function resolveDestination(
  rt: Runtime,
  opts: { has(name: string): boolean; str(name: string): string | undefined },
  options: ResolveOptions,
): Promise<DestinationResolution> {
  const checkout =
    options.checkoutDir === undefined ? null : findCheckoutWorkspace(rt, options.checkoutDir);
  const resolution = await resolveDestinationFor(rt, opts, options, checkout);
  if (
    checkout !== null &&
    resolution.workspace !== null &&
    resolution.workspace.id !== checkout.id
  ) {
    return resultError(
      checkoutWorkspaceError(
        `The checkout "${checkout.path}" belongs to workspace "${checkout.id}", but this run targets workspace "${resolution.workspace.slug}" (${resolution.workspace.id}). Run the command on the checkout's workspace, or check out this workspace into a new folder.`,
      ),
    );
  }
  return resolution;
}
