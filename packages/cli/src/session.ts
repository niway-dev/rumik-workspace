import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { dirname, join, parse } from "node:path";
import type { CommentView, IssueView } from "@rumik/agent-sdk";
import { usageError } from "./errors";
import { isSymlink, writePrivateFile } from "./private";
import { stableStringify } from "./json";
import type { Runtime } from "./runtime";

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
      name === "labelIds" ? [...((value as string[] | undefined) ?? [])].sort() : (value ?? null);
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
 * The Working Session Snapshot (`.rumik/sessions/<KEY>.json`, mode 0600). The `start*` members record
 * the issue when the session began and never change; `synced` is the baseline the next `diff` and
 * `update` compare against, which a write of this CLI moves forward so an agent is not shown its own work.
 */
export type Snapshot = {
  version: 1;
  key: string;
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

export function sessionPath(rt: Runtime, key: string): string {
  return join(sessionRoot(rt), ".rumik", "sessions", `${key}.json`);
}

export function readSnapshot(rt: Runtime, key: string): Snapshot | null {
  const path = sessionPath(rt, key);
  if (!existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as Snapshot;
    if (parsed.version !== 1 || parsed.key !== key) throw new Error("shape");
    return parsed;
  } catch {
    throw usageError(
      `${path} is not a valid session snapshot. Delete it and run \`rumik issues start ${key}\` or \`rumik issues get ${key} --track\` again.`,
    );
  }
}

/** Writes the snapshot with mode 0600 (it holds the lease token and issue text). */
/** Refuses a symbolic link in place of the session folders: the snapshot holds a lease token. */
export function assertSessionDirSafe(rt: Runtime, key: string): void {
  const dir = dirname(sessionPath(rt, key));
  for (const folder of [dirname(dir), dir]) {
    if (isSymlink(folder)) {
      throw usageError(
        `${folder} is a symbolic link; session snapshots hold a lease token, so the CLI will not write through it. Remove the link and retry.`,
      );
    }
  }
}

export function writeSnapshot(rt: Runtime, snapshot: Snapshot): string {
  assertSessionDirSafe(rt, snapshot.key);
  const path = sessionPath(rt, snapshot.key);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const ignore = join(dirname(dirname(path)), ".gitignore");
  if (!existsSync(ignore)) writePrivateFile(ignore, "*\n");
  writePrivateFile(path, `${JSON.stringify(sorted(snapshot), null, 2)}\n`);
  return path;
}

export function deleteSnapshot(rt: Runtime, key: string): boolean {
  const path = sessionPath(rt, key);
  if (!existsSync(path)) return false;
  rmSync(path);
  return true;
}

function sorted(value: unknown): unknown {
  return JSON.parse(stableStringify(value));
}

/** The snapshot of `key`, or a usage error saying how to make one. */
export function requireSnapshot(rt: Runtime, key: string): Snapshot {
  const snapshot = readSnapshot(rt, key);
  if (snapshot === null) {
    throw usageError(
      `No session snapshot for ${key} (looked in ${sessionPath(rt, key)}). Run \`rumik issues start ${key}\` to claim it, or \`rumik issues get ${key} --track\` to only watch it.`,
      { field: "key", reason: "no_snapshot" },
    );
  }
  return snapshot;
}
