import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, parse } from "node:path";
import type { CommentView, IssueView } from "@rumik/agent-sdk";
import { normalizeBaseUrl } from "@rumik/agent-sdk";
import { readConfig } from "./config";
import type { Ctx } from "./ctx";
import { probeProfile } from "./destination";
import { normalizeError, usageError } from "./errors";
import { assertKey } from "./checkout/paths";
import { isSymlink, writePrivateFile } from "./private";
import { stableStringify } from "./json";
import type { Runtime } from "./runtime";

const WORKSPACE_ID = /^[A-Za-z0-9_-]+$/;

export type SessionOwner = { workspaceId: string; url: string };

/** The issue fields a session watches. Absent ones are `null`, so "cleared" and "never set" compare equal. */
export const TRACKED_FIELDS = [
  "title",
  "statusId",
  "priority",
  "labelIds",
  "assigneeMemberId",
  "projectId",
  "parentIssueId",
  "specDocId",
  "docIds",
  "estimate",
  "startDate",
  "dueDate",
  "archivedAt",
] as const;
export type TrackedField = (typeof TRACKED_FIELDS)[number];
export type Fields = Record<TrackedField, unknown>;

export function trackedFields(issue: IssueView): Fields {
  const out = {} as Fields;
  for (const name of TRACKED_FIELDS) {
    const value = issue[name];
    out[name] =
      name === "labelIds" || name === "docIds"
        ? [...((value as string[] | undefined) ?? [])].sort()
        : (value ?? null);
  }
  return out;
}

export type CommentStamp = {
  id: string;
  authorKind: string;
  authorId: string;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
};

export function commentStamp(comment: CommentView): CommentStamp {
  return {
    id: comment.id,
    authorKind: comment.author.kind,
    authorId: comment.author.id,
    createdAt: comment.createdAt,
    editedAt: comment.editedAt ?? null,
    deletedAt: comment.deletedAt ?? null,
  };
}

/** What `issues diff` and `issues update` compare against: the last state this session saw. */
export type Baseline = {
  /**
   * The revision activity is read from. Absent means `rev`. A write by the CLI moves `rev` but keeps
   * this cursor, so someone else's edit that landed just before a forced write stays attributable.
   */
  activityFrom?: number;
  rev: number;
  bodyRev: number;
  fields: Fields;
  descriptionMd: string | null;
  comments: CommentStamp[];
  at: number;
};

/**
 * The Working Session Snapshot (`.rumik/sessions/<workspace id>/<KEY>.json`, mode 0600). It records
 * the workspace id and server URL it belongs to; a lease token is only sent back to that server.
 * The `start*` members record the issue when the session began and never change; `synced` is the
 * baseline the next `diff` and `update` compare against, which a write of this CLI moves forward so
 * an agent is not shown its own work.
 */
export type Snapshot = {
  version: 1;
  key: string;
  workspaceId: string;
  url: string;
  issueId: string;
  agentId: string | null;
  startedAt: number;
  startRev: number;
  startBodyRev: number;
  startFields: Fields;
  startDescriptionMd: string | null;
  lastCommentId: string | null;
  branchName: string | null;
  leaseToken?: string;
  lease?: { expiresAt: number; runUrl?: string };
  synced: Baseline;
};

type StoredSnapshot = Omit<Snapshot, "workspaceId" | "url"> & {
  workspaceId?: string;
  url?: string;
};

/** The nearest folder up from `cwd` that holds `.rumik/`, else the git root, else `cwd`. */
export function sessionRoot(rt: Runtime): string {
  let dir = rt.cwd;
  let gitRoot: string | undefined;
  for (;;) {
    if (isDir(join(dir, ".rumik"))) return dir;
    if (gitRoot === undefined && existsSync(join(dir, ".git"))) gitRoot = dir;
    const parent = dirname(dir);
    if (parent === dir || dir === parse(dir).root) break;
    dir = parent;
  }
  return gitRoot ?? rt.cwd;
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

export function sessionsDir(rt: Runtime): string {
  return join(sessionRoot(rt), ".rumik", "sessions");
}

export function sessionPath(rt: Runtime, key: string, workspaceId: string): string {
  assertKey(key, "an issue");
  return join(sessionsDir(rt), workspaceId, `${key}.json`);
}

function legacySessionPath(rt: Runtime, key: string): string {
  assertKey(key, "an issue");
  return join(sessionsDir(rt), `${key}.json`);
}

function urlKey(url: string): string {
  try {
    return normalizeBaseUrl(url);
  } catch {
    return url.trim().replace(/\/+$/, "");
  }
}

export function assertWorkspaceId(workspaceId: string): void {
  if (!WORKSPACE_ID.test(workspaceId)) {
    throw usageError(
      `The server returned workspace id "${workspaceId}", which cannot be used as a session folder name. Refusing to touch .rumik/sessions.`,
    );
  }
}

export async function activeSessionOwner(ctx: Ctx): Promise<SessionOwner> {
  const workspace = await ctx.workspace();
  assertWorkspaceId(workspace.id);
  return { workspaceId: workspace.id, url: urlKey(ctx.creds().url) };
}

function parseSnapshot(path: string, key: string): StoredSnapshot {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as StoredSnapshot;
    if (parsed.version !== 1 || parsed.key !== key) throw new Error("shape");
    return parsed;
  } catch {
    throw usageError(
      `${path} is not a valid session snapshot. Delete it and run \`rumik issues start ${key}\` or \`rumik issues get ${key} --track\` again.`,
    );
  }
}

function ownerMismatch(stored: StoredSnapshot, owner: SessionOwner): boolean {
  if (stored.workspaceId === undefined || stored.url === undefined) return true;
  return stored.workspaceId !== owner.workspaceId || urlKey(stored.url) !== urlKey(owner.url);
}

function identityKey(url: string, workspaceId: string): string {
  return `${urlKey(url)}\n${workspaceId}`;
}

// See docs/features/cli.md (old session snapshots).
async function legacyReadable(ctx: Ctx, owner: SessionOwner): Promise<boolean> {
  let config;
  try {
    config = readConfig(ctx.rt);
  } catch {
    return false;
  }
  const entries = Object.entries(config?.profiles ?? {});
  const resolved = await Promise.all(
    entries.map(async ([name, profile]) => {
      if (profile.workspaceId !== undefined) return identityKey(profile.url, profile.workspaceId);
      const hit = await probeProfile(ctx.rt, profile);
      if (hit.workspace === null) return `unanswered:${name}`;
      return identityKey(profile.url, hit.workspace.id);
    }),
  );
  const identities = new Set<string>([identityKey(owner.url, owner.workspaceId)]);
  for (const identity of resolved) identities.add(identity);
  return identities.size === 1;
}

type LegacyConfirmation = { ok: true } | { ok: false; detail: string };

async function confirmLegacy(
  ctx: Ctx,
  key: string,
  stored: StoredSnapshot,
): Promise<LegacyConfirmation> {
  const issueId =
    typeof stored.issueId === "string" && stored.issueId.trim() !== "" ? stored.issueId : undefined;
  if (issueId === undefined) {
    return { ok: false, detail: "the snapshot has no issue id" };
  }
  try {
    const read = await ctx.client().issues.get(key);
    if (read.issue.id === issueId) return { ok: true };
    return {
      ok: false,
      detail: `the issue on this server is "${read.issue.id}", not "${issueId}"`,
    };
  } catch (error) {
    return {
      ok: false,
      detail: `the server could not confirm it: ${normalizeError(error).message}`,
    };
  }
}

function legacyBelongsTo(stored: StoredSnapshot, owner: SessionOwner): boolean {
  return (
    (stored.workspaceId === undefined || stored.workspaceId === owner.workspaceId) &&
    (stored.url === undefined || urlKey(stored.url) === urlKey(owner.url))
  );
}

function parseStoredOrNull(path: string, key: string): StoredSnapshot | null {
  try {
    return parseSnapshot(path, key);
  } catch {
    return null;
  }
}

export async function readSnapshot(ctx: Ctx, key: string): Promise<Snapshot | null> {
  const dir = sessionsDir(ctx.rt);
  if (!existsSync(dir)) return null;
  const owner = await activeSessionOwner(ctx);

  const path = sessionPath(ctx.rt, key, owner.workspaceId);
  if (existsSync(path)) {
    const stored = parseSnapshot(path, key);
    if (ownerMismatch(stored, owner)) {
      ctx.note(
        `Ignoring session snapshot ${path}: it belongs to another workspace or server (${stored.workspaceId ?? "unknown"} at ${stored.url ?? "unknown"}).`,
      );
      return null;
    }
    return stored as Snapshot;
  }

  const legacy = legacySessionPath(ctx.rt, key);
  if (!existsSync(legacy)) return null;
  if (!(await legacyReadable(ctx, owner))) {
    ctx.note(
      `Ignoring old session snapshot ${legacy}: this machine has keys for more than one workspace. Run \`rumik issues start ${key}\` to create one for this workspace.`,
    );
    return null;
  }
  const stored = parseSnapshot(legacy, key);
  if (!legacyBelongsTo(stored, owner)) {
    ctx.note(
      `Ignoring old session snapshot ${legacy}: it belongs to another workspace or server. Run \`rumik issues start ${key}\` to create one for this workspace.`,
    );
    return null;
  }
  const confirmed = await confirmLegacy(ctx, key, stored);
  if (!confirmed.ok) {
    ctx.note(
      `Ignoring old session snapshot ${legacy}: ${confirmed.detail}. Run \`rumik issues start ${key}\` to create one for this workspace.`,
    );
    return null;
  }
  return { ...stored, workspaceId: owner.workspaceId, url: owner.url };
}

/** Refuses a symbolic link in place of the session folders: the snapshot holds a lease token. */
export function assertSessionDirSafe(rt: Runtime, workspaceId: string): void {
  assertWorkspaceId(workspaceId);
  const root = sessionRoot(rt);
  const folders = [
    join(root, ".rumik"),
    join(root, ".rumik", "sessions"),
    join(root, ".rumik", "sessions", workspaceId),
  ];
  for (const folder of folders) {
    if (isSymlink(folder)) {
      throw usageError(
        `${folder} is a symbolic link; session snapshots hold a lease token, so the CLI will not write through it. Remove the link and retry.`,
      );
    }
  }
}

function storedAt(path: string, key: string): StoredSnapshot | null {
  try {
    if (isSymlink(path) || !lstatSync(path).isFile()) return null;
    return parseSnapshot(path, key);
  } catch {
    return null;
  }
}

export function assertSessionFileWritable(rt: Runtime, key: string, owner: SessionOwner): void {
  const path = sessionPath(rt, key, owner.workspaceId);
  const existing = storedAt(path, key);
  if (existing !== null && ownerMismatch(existing, owner)) {
    throw usageError(
      `${path} already holds a session snapshot for workspace "${existing.workspaceId ?? "unknown"}" at ${existing.url ?? "unknown"}; it is in the way. Move or delete it, or use another workspace.`,
    );
  }
}

/** Writes the snapshot with mode 0600 (it holds the lease token and issue text). */
export async function writeSnapshot(ctx: Ctx, snapshot: Snapshot): Promise<string> {
  assertWorkspaceId(snapshot.workspaceId);
  assertSessionDirSafe(ctx.rt, snapshot.workspaceId);
  assertSessionFileWritable(ctx.rt, snapshot.key, snapshot);
  const path = sessionPath(ctx.rt, snapshot.key, snapshot.workspaceId);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const ignore = join(sessionRoot(ctx.rt), ".rumik", ".gitignore");
  if (!existsSync(ignore)) writePrivateFile(ignore, "*\n");
  writePrivateFile(path, `${JSON.stringify(sorted(snapshot), null, 2)}\n`);
  const legacy = legacySessionPath(ctx.rt, snapshot.key);
  if (existsSync(legacy) && (await legacyReadable(ctx, snapshot))) {
    const stored = parseStoredOrNull(legacy, snapshot.key);
    const confirmed =
      stored !== null && legacyBelongsTo(stored, snapshot)
        ? await confirmLegacy(ctx, snapshot.key, stored)
        : { ok: false as const, detail: "not a valid session snapshot for this workspace" };
    if (confirmed.ok) rmSync(legacy, { force: true });
    else ctx.note(`Leaving old session snapshot ${legacy}: ${confirmed.detail}.`);
  }
  return path;
}

export async function deleteSnapshot(ctx: Ctx, key: string): Promise<boolean> {
  const dir = sessionsDir(ctx.rt);
  if (!existsSync(dir)) return false;
  const owner = await activeSessionOwner(ctx);
  let removed = false;
  const path = sessionPath(ctx.rt, key, owner.workspaceId);
  if (existsSync(path)) {
    let stored: StoredSnapshot | null = null;
    try {
      stored = parseSnapshot(path, key);
    } catch {
      stored = null;
    }
    if (stored !== null && ownerMismatch(stored, owner)) {
      ctx.note(
        `Leaving session snapshot ${path} alone: it belongs to another workspace or server (${stored.workspaceId ?? "unknown"} at ${stored.url ?? "unknown"}).`,
      );
    } else {
      rmSync(path);
      removed = true;
    }
  }
  const legacy = legacySessionPath(ctx.rt, key);
  if (existsSync(legacy) && (await legacyReadable(ctx, owner))) {
    const stored = parseStoredOrNull(legacy, key);
    const confirmed =
      stored !== null && legacyBelongsTo(stored, owner)
        ? await confirmLegacy(ctx, key, stored)
        : { ok: false as const, detail: "not a valid session snapshot for this workspace" };
    if (confirmed.ok) {
      rmSync(legacy, { force: true });
      removed = true;
    } else {
      ctx.note(`Leaving old session snapshot ${legacy}: ${confirmed.detail}.`);
    }
  }
  return removed;
}

function sorted(value: unknown): unknown {
  return JSON.parse(stableStringify(value));
}

/** The snapshot of `key`, or a usage error saying how to make one. */
export async function requireSnapshot(ctx: Ctx, key: string): Promise<Snapshot> {
  const snapshot = await readSnapshot(ctx, key);
  if (snapshot === null) {
    const looked = existsSync(sessionsDir(ctx.rt))
      ? sessionPath(ctx.rt, key, (await activeSessionOwner(ctx)).workspaceId)
      : join(".rumik", "sessions", "<workspace id>", `${key}.json`);
    throw usageError(
      `No session snapshot for ${key} (looked in ${looked}). Run \`rumik issues start ${key}\` to claim it, or \`rumik issues get ${key} --track\` to only watch it.`,
      { field: "key", reason: "no_snapshot" },
    );
  }
  return snapshot;
}
