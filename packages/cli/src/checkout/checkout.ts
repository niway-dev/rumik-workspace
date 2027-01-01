import { lstatSync, mkdirSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { RumikApiError, type DocDetail, type RumikClient } from "@rumik/agent-sdk";
import { MIRROR_TOP_DIRS } from "@rumik/domain/docs";
import { checkoutWorkspaceError, usageError } from "../errors";
import { exportText, fileNameFor } from "./docfile";
import {
  emptyManifest,
  basePathOf,
  readManifest,
  withEntry,
  writeManifest,
  type Manifest,
  type ManifestEntry,
} from "./manifest";
import { hashText, readFileSafe, writeFileAtomic } from "./paths";

export type CheckoutAction = "written" | "updated" | "restored" | "unchanged" | "skipped";

export type CheckoutResult = {
  key: string;
  path: string;
  action: CheckoutAction;
  /** Why a document was skipped. */
  reason?: string;
};

export type CheckoutOutcome = {
  dir: string;
  teamKey?: string;
  results: CheckoutResult[];
};

export type Deps = {
  client: RumikClient;
  note(message: string): void;
  workspace(): Promise<{ id: string; slug: string }>;
};

/**
 * Makes sure the manifest names the workspace the checkout belongs to, before any server write or
 * file write. A checkout from an older CLI has no id: its documents prove the server by their id.
 */
export async function ensureCheckoutWorkspace(
  deps: Deps,
  root: string,
  manifest: Manifest,
  options: { save: boolean },
): Promise<Manifest> {
  if (manifest.workspaceId !== undefined) return manifest;
  if (manifest.docs.length === 0) {
    if (!options.save) return manifest;
    const workspace = await deps.workspace();
    const next: Manifest = { ...manifest, workspaceId: workspace.id };
    writeManifest(root, next);
    return next;
  }
  for (const entry of manifest.docs) {
    let detail: DocDetail;
    try {
      detail = await deps.client.docs.get(entry.key);
    } catch (error) {
      if (error instanceof RumikApiError && error.code === "NOT_FOUND") continue;
      throw error;
    }
    if (detail.doc.id !== entry.docId) {
      throw checkoutWorkspaceError(
        `The checkout "${root}" belongs to another workspace: ${entry.key} is ${entry.docId} in the manifest but ${detail.doc.id} on this server. Run \`rumik docs checkout <new folder>\` to make a fresh checkout.`,
      );
    }
    if (!options.save) return manifest;
    const workspace = await deps.workspace();
    const next: Manifest = { ...manifest, workspaceId: workspace.id };
    writeManifest(root, next);
    return next;
  }
  throw checkoutWorkspaceError(
    `None of the checkout's documents exist on this server, so "${root}" cannot be verified or sent here. Run \`rumik docs checkout <new folder>\` to make a fresh checkout.`,
  );
}

const isDir = (path: string): boolean => {
  try {
    return lstatSync(path).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Whether a folder looks like the desktop `.md` mirror (a `workspace`, `teams` or `drafts` folder
 * beside each other). The mirror has no marker file, so this is a heuristic: it errs toward
 * refusing, because a checkout must never write into the mirror the desktop app syncs.
 */
export function looksLikeMirror(dir: string): boolean {
  return MIRROR_TOP_DIRS.filter((name) => isDir(join(dir, name))).length >= 2;
}

/**
 * The absolute checkout folder, created when missing. Refuses a folder that is, or sits inside,
 * the desktop mirror, and a path that is a file.
 */
export function prepareRoot(cwd: string, dir: string, create: boolean): string {
  const wanted = resolve(cwd, dir);
  let stat;
  try {
    stat = lstatSync(wanted);
  } catch (error) {
    if ((error as { code?: string }).code !== "ENOENT") throw error;
    if (!create)
      throw usageError(`${dir} does not exist. Run \`rumik docs checkout ${dir}\` first.`);
    // Checked before anything is created: a new folder must not appear inside the mirror.
    refuseMirror(dir, wanted);
    mkdirSync(wanted, { recursive: true });
    stat = lstatSync(wanted);
  }
  // The folder the owner named may be a link to a folder; it is resolved once, here, and nothing
  // inside it is ever followed.
  const root = stat.isSymbolicLink() ? realpathSync(wanted) : wanted;
  if (!isDir(root)) throw usageError(`${dir} is not a folder.`);
  refuseMirror(dir, root);
  return root;
}

function refuseMirror(dir: string, path: string): void {
  for (let current = path, depth = 0; depth < 8; depth += 1) {
    if (looksLikeMirror(current)) {
      throw usageError(
        `${dir} looks like the desktop app's .md mirror (or sits inside it). A checkout never touches the mirror: choose another folder.`,
      );
    }
    const parent = dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

/** The documents to export: one by key, or every readable one (optionally one team's). */
async function fetchDetails(
  client: RumikClient,
  options: { team?: string; doc?: string },
): Promise<DocDetail[]> {
  if (options.doc !== undefined) return [await client.docs.get(options.doc)];
  const details: DocDetail[] = [];
  let cursor: string | undefined;
  do {
    const page = await client.docs.list({
      ...(options.team === undefined ? {} : { teamKey: options.team }),
      limit: 100,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const doc of page.docs) details.push(await client.docs.get(doc.key));
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return details;
}

function entryOf(detail: DocDetail, path: string, text: string): ManifestEntry {
  const { doc } = detail;
  return {
    docId: doc.id,
    key: doc.key,
    scopeKey: doc.scopeKey,
    ...(doc.teamKey === undefined ? {} : { teamKey: doc.teamKey }),
    path,
    baseBodyRev: detail.bodyRev,
    docRev: doc.rev,
    baseHash: hashText(text),
  };
}

/**
 * Exports readable documents into `root` as `.md` files and records, per file, the document it
 * came from and the exact text it was written as (`.rumik-base/<KEY>.md`). Running it again
 * refreshes the files that were not edited, restores a deleted one, and never overwrites a file
 * with local changes or a file the checkout does not own.
 */
export async function checkoutDocs(
  deps: Deps,
  root: string,
  options: { team?: string; doc?: string },
): Promise<CheckoutOutcome> {
  let manifest: Manifest = readManifest(root) ?? emptyManifest();
  manifest = await ensureCheckoutWorkspace(deps, root, manifest, { save: true });
  if (options.team !== undefined) manifest = { ...manifest, teamKey: options.team.toUpperCase() };
  const details = await fetchDetails(deps.client, options);
  const results: CheckoutResult[] = [];

  for (const detail of details) {
    const { doc } = detail;
    const text = exportText(detail);
    const existing = manifest.docs.find((entry) => entry.key === doc.key);
    const path = existing?.path ?? fileNameFor(doc);
    const record = (action: CheckoutAction, reason?: string) =>
      results.push({ key: doc.key, path, action, ...(reason === undefined ? {} : { reason }) });

    const current = readFileSafe(root, path);
    if (existing === undefined && current.kind !== "missing") {
      record("skipped", "a file with this name already exists and is not a checked-out document");
      continue;
    }
    if (current.kind === "symlink" || current.kind === "notFile" || current.kind === "tooLarge") {
      record("skipped", `${path} is not a plain file the checkout can replace (${current.kind})`);
      continue;
    }
    let action: CheckoutAction = "written";
    if (existing !== undefined && current.kind === "text") {
      if (hashText(current.text) !== existing.baseHash) {
        record("skipped", "it has local changes; push or discard them first");
        continue;
      }
      const same =
        hashText(text) === existing.baseHash &&
        detail.bodyRev === existing.baseBodyRev &&
        (existing.docRev === undefined || doc.rev === existing.docRev);
      if (same) {
        manifest = withEntry(manifest, { ...existing, docRev: doc.rev });
        record("unchanged");
        continue;
      }
      action = "updated";
    } else if (existing !== undefined) {
      action = "restored";
    }
    writeFileAtomic(root, basePathOf(doc.key), text);
    writeFileAtomic(root, path, text);
    manifest = withEntry(manifest, entryOf(detail, path, text));
    writeManifest(root, manifest);
    record(action);
  }
  writeManifest(root, manifest);
  return {
    dir: root,
    ...(manifest.teamKey === undefined ? {} : { teamKey: manifest.teamKey }),
    results,
  };
}
