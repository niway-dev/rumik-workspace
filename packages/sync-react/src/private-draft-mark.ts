import type { ServerDraftRef } from "@rumik/application/docs";

export type Meta = { held: boolean; ref: ServerDraftRef | null };

const ownerPrefix = (owner: string) => `rumik:privateDraft:${owner}:`;
export const metaKey = (owner: string, workspaceId: string, docId: string) =>
  `${ownerPrefix(owner)}${workspaceId}:${docId}`;

/** Kept beside the device copy: which server draft its text comes from, and whether it stays private. */
export function readMeta(key: string): Meta | null {
  try {
    const stored = localStorage.getItem(key);
    return stored === null ? null : (JSON.parse(stored) as Meta);
  } catch {
    return null;
  }
}

export function writeMeta(key: string, meta: Meta | null): void {
  try {
    if (meta === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(meta));
  } catch {
    // Storage refused: the next copy makes a second draft instead of overwriting one.
  }
}

/** The device copy of this doc, if there is one, was typed in publish mode. */
export function hasPrivateText(owner: string, workspaceId: string, docId: string): boolean {
  return readMeta(metaKey(owner, workspaceId, docId)) !== null;
}

export function forgetPrivateText(owner: string, workspaceId: string, docId: string): void {
  writeMeta(metaKey(owner, workspaceId, docId), null);
}

/** Sign-out emptied the replica of `owner`: a mark left behind would describe a later draft. */
export function forgetAllPrivateText(owner: string): void {
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(ownerPrefix(owner))) localStorage.removeItem(key);
    }
  } catch {
    // Storage refused: there is nothing to read back either.
  }
}
