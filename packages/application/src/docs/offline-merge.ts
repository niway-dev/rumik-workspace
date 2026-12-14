// Reconnect of a doc that was edited offline (Layer 7.3, Decision 10 of the Docs bank).
//
// The body a member edits offline is a draft next to the replica (`offline_doc_drafts`): the body
// they started from (`base`) and the one they wrote (`mine`). On reconnect the server's body
// (`theirs`) is fetched and one of three things happens:
//
//   - nobody else saved since `base`: the draft is saved as it is (fast path);
//   - the two edits touch different blocks: the merge is clean and is saved;
//   - they collide: nothing is saved, the three versions go to the Offline Conflict view and the
//     member decides block by block. Only a resolved view is ever published.
//
// A save is always conditional on the revision it was computed from, so a teammate who saves in
// between makes the save fail with CONFLICT and the whole reconcile starts again.
import type { ILocalStore, OfflineDocDraft } from "@rumik/domain/repositories";
import {
  blocksOfDoc,
  canonicalBlock,
  docOfBlocks,
  mergeDocuments,
  resolveMerge,
  type Block,
  type MergeResult,
} from "@rumik/domain/docs";

/** The server's body of a doc, or `null` when it has none yet. */
export type RemoteBody = { rev: number; content: unknown } | null;

export type OfflineMergeDeps = {
  store: Pick<ILocalStore, "getOfflineDraft" | "deleteOfflineDraft">;
  /** The server's current body. Rejects when offline. */
  loadBody(docId: string): Promise<RemoteBody>;
  /**
   * Saves `content` over revision `baseRev`; rejects with a conflict when the body moved.
   * `baseContent` is the text `content` was merged against (the body at `baseRev`), for a server
   * that merges instead of saving and no longer keeps that revision.
   */
  saveBody(input: {
    docId: string;
    baseRev: number;
    content: unknown;
    baseContent?: unknown;
  }): Promise<{ rev: number }>;
  /**
   * True for the rejection `saveBody` raises when `baseRev` is no longer the current one: a lost
   * race, worth another attempt. An overlap with live editors is not one, and must return false.
   */
  isConflict(error: unknown): boolean;
};

/** Three versions of a doc and the blocks the merge could not decide. */
export type OfflineConflict = {
  docId: string;
  scopeKey: string;
  /** The revision of `theirs`: the one a resolved merge is saved over. */
  theirsRev: number;
  base: unknown;
  mine: unknown;
  theirs: unknown;
  result: MergeResult;
};

export type OfflineReconcile =
  | { status: "none" }
  | { status: "published"; mode: "fast-forward" | "merged"; rev: number }
  | { status: "conflict"; conflict: OfflineConflict };

/** How many times a lost race is retried before the reconcile gives up until the next trigger. */
const MAX_ATTEMPTS = 3;

/** An empty document: what a doc with no body yet is. */
const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

function sameBlocks(a: unknown, b: unknown): boolean {
  const left = blocksOfDoc(a).map(canonicalBlock);
  const right = blocksOfDoc(b).map(canonicalBlock);
  return left.length === right.length && left.every((block, index) => block === right[index]);
}

/**
 * Reconciles the offline draft of `docId` with the server's body. It never throws for a lost
 * race more than {@link MAX_ATTEMPTS} times, when the server cannot be reached, or when it refuses
 * for another reason; the draft stays untouched, so the call can simply be repeated on the next
 * reconnect.
 */
export async function reconcileOfflineDraft(
  deps: OfflineMergeDeps,
  docId: string,
): Promise<OfflineReconcile> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const draft = await deps.store.getOfflineDraft(docId);
    if (draft === null) return { status: "none" };
    // Typed over and back to the starting text: there is nothing to publish.
    if (sameBlocks(draft.baseContent, draft.draftContent)) {
      await deps.store.deleteOfflineDraft(docId);
      return { status: "none" };
    }
    const remote = await deps.loadBody(docId);
    const theirsRev = remote?.rev ?? 0;
    const theirs = remote?.content ?? EMPTY_DOC;

    if (theirsRev === draft.baseBodyRev) {
      const saved = await saveOrLose(deps, docId, theirsRev, draft.draftContent, theirs);
      if (saved === "lost") continue;
      await deps.store.deleteOfflineDraft(docId);
      return { status: "published", mode: "fast-forward", rev: saved.rev };
    }

    const merge = mergeDocuments(draft.baseContent, draft.draftContent, theirs);
    if (merge.status === "clean") {
      const saved = await saveOrLose(deps, docId, theirsRev, merge.content, theirs);
      if (saved === "lost") continue;
      await deps.store.deleteOfflineDraft(docId);
      return { status: "published", mode: "merged", rev: saved.rev };
    }
    return { status: "conflict", conflict: conflictOf(draft, theirsRev, theirs, merge.result) };
  }
  // Three lost races in a row: the draft is still there, so the next trigger retries.
  throw new Error("The doc keeps changing; try again in a moment.");
}

function conflictOf(
  draft: OfflineDocDraft,
  theirsRev: number,
  theirs: unknown,
  result: MergeResult,
): OfflineConflict {
  return {
    docId: draft.docId,
    scopeKey: draft.scopeKey,
    theirsRev,
    base: draft.baseContent,
    mine: draft.draftContent,
    theirs,
    result,
  };
}

async function saveOrLose(
  deps: OfflineMergeDeps,
  docId: string,
  baseRev: number,
  content: unknown,
  baseContent: unknown,
): Promise<{ rev: number } | "lost"> {
  try {
    return await deps.saveBody({ docId, baseRev, content, baseContent });
  } catch (error) {
    if (deps.isConflict(error)) return "lost";
    throw error;
  }
}

export type PublishResolved =
  | { status: "published"; rev: number }
  /** A teammate saved while the member was resolving: reconcile again for the new conflicts. */
  | { status: "stale" };

/**
 * Saves the member's resolution of an {@link OfflineConflict}. `resolutions` has one entry per
 * conflict (the blocks the member kept, edited or accepted). Called only from an explicit
 * `Accept Merge & Publish`; a missing resolution is a bug of the caller and throws.
 */
export async function publishResolvedMerge(
  deps: OfflineMergeDeps,
  conflict: OfflineConflict,
  resolutions: Readonly<Record<number, Block[]>>,
): Promise<PublishResolved> {
  const outcome = resolveMerge(conflict.result, resolutions);
  if (outcome.status === "unresolved") {
    throw new Error(`Conflicts without a resolution: ${outcome.unresolved.join(", ")}`);
  }
  const saved = await saveOrLose(
    deps,
    conflict.docId,
    conflict.theirsRev,
    docOfBlocks(outcome.blocks),
    conflict.theirs,
  );
  if (saved === "lost") return { status: "stale" };
  await deps.store.deleteOfflineDraft(conflict.docId);
  return { status: "published", rev: saved.rev };
}
