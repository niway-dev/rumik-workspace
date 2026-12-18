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
  mergeBlocks,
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
  /**
   * True for the rejection `saveBody` raises when the draft overlaps what live editors wrote and
   * the server saved nothing (a live session holds text the stored body does not have yet). The
   * reconcile then asks {@link OfflineMergeDeps.loadLiveBody} for that text, so the overlap opens
   * as a conflict to resolve instead of failing the same way on every reconnect.
   */
  isOverlap?(error: unknown): boolean;
  /**
   * The document the live editing session holds right now, or `null` when there is none. Only
   * called after `isOverlap` answered true.
   */
  loadLiveBody?(docId: string): Promise<{ content: unknown } | null>;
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
      const saved = await saveOrOverlap(deps, draft, theirsRev, draft.draftContent, theirs);
      if (saved === "lost") continue;
      if ("conflict" in saved) return { status: "conflict", conflict: saved.conflict };
      await deps.store.deleteOfflineDraft(docId);
      return { status: "published", mode: "fast-forward", rev: saved.rev };
    }

    const merge = mergeDocuments(draft.baseContent, draft.draftContent, theirs);
    if (merge.status === "clean") {
      const saved = await saveOrOverlap(deps, draft, theirsRev, merge.content, theirs);
      if (saved === "lost") continue;
      if ("conflict" in saved) return { status: "conflict", conflict: saved.conflict };
      await deps.store.deleteOfflineDraft(docId);
      return { status: "published", mode: "merged", rev: saved.rev };
    }
    return { status: "conflict", conflict: conflictOf(draft, theirsRev, theirs, merge.result) };
  }
  // Three lost races in a row: the draft is still there, so the next trigger retries.
  throw new Error("The doc keeps changing; try again in a moment.");
}

/** A change an agent parked for review: the text it was written from and the text it proposes. */
export type DocProposal = {
  docId: string;
  scopeKey: string;
  baseContent: unknown;
  content: unknown;
};

/**
 * Opens a proposal for review as the same three-version merge an offline draft gets after a
 * reconnect. Unlike {@link reconcileOfflineDraft} it never saves anything, even when the merge is
 * clean (a member always looks before a proposal is published), so the result may hold no
 * conflict: the member then only confirms. `theirs` is the server's body right now, and a
 * proposal measured from an older revision is merged against it the same way.
 */
export async function openProposal(
  deps: Pick<OfflineMergeDeps, "loadBody">,
  proposal: DocProposal,
): Promise<OfflineConflict> {
  const remote = await deps.loadBody(proposal.docId);
  const theirs = remote?.content ?? EMPTY_DOC;
  return {
    docId: proposal.docId,
    scopeKey: proposal.scopeKey,
    theirsRev: remote?.rev ?? 0,
    base: proposal.baseContent,
    mine: proposal.content,
    theirs,
    result: mergeBlocks(
      blocksOfDoc(proposal.baseContent),
      blocksOfDoc(proposal.content),
      blocksOfDoc(theirs),
    ),
  };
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

/**
 * {@link saveOrLose}, except that an overlap with a live session becomes a conflict: the draft is
 * merged (three-way) against the session's own document, which the stored body may not have caught
 * up with. Any other failure, or an overlap the session's text does not confirm, is rethrown.
 */
async function saveOrOverlap(
  deps: OfflineMergeDeps,
  draft: OfflineDocDraft,
  baseRev: number,
  content: unknown,
  baseContent: unknown,
): Promise<{ rev: number } | "lost" | { conflict: OfflineConflict }> {
  try {
    return await saveOrLose(deps, draft.docId, baseRev, content, baseContent);
  } catch (error) {
    if (deps.isOverlap?.(error) !== true || deps.loadLiveBody === undefined) throw error;
    const live = await deps.loadLiveBody(draft.docId);
    if (live === null) throw error;
    const merge = mergeDocuments(draft.baseContent, draft.draftContent, live.content);
    if (merge.status !== "conflict") throw error;
    return { conflict: conflictOf(draft, baseRev, live.content, merge.result) };
  }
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
  /** `keepOfflineDraft`: the conflict came from a proposal, so the member's own draft is not its. */
  options: { keepOfflineDraft?: boolean } = {},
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
  if (options.keepOfflineDraft !== true) await deps.store.deleteOfflineDraft(conflict.docId);
  return { status: "published", rev: saved.rev };
}
