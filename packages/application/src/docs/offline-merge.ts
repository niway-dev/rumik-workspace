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
   * The server's body at `bodyRev` (current or kept revision), or `null` when pruned or
   * unavailable. Used when a changeset op has `baseRev` without an inline `baseContentJson`.
   */
  loadBodyAt?(docId: string, bodyRev: number): Promise<RemoteBody>;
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

/** A change parked in a changeset: the text it was written from (if known) and the text it proposes. */
export type DocProposal = {
  docId: string;
  scopeKey: string;
  /** The body revision the op was written from; `null` when unknown (`unknownBase`). */
  baseRev?: number | null;
  baseContent: unknown;
  content: unknown;
};

export type PublishDraftOutcome =
  | { status: "published"; rev: number }
  | { status: "conflict"; conflict: OfflineConflict };

/**
 * Resolves the merge base of a changeset op without ever guessing: inline `baseContent` first,
 * then the server's body at `baseRev` (current or kept revision), or the empty doc for an
 * `unknownBase` op only while the server still has no body. `null` when no base is known.
 */
async function resolveProposalBase(
  deps: Pick<OfflineMergeDeps, "loadBodyAt">,
  proposal: DocProposal,
  remote: RemoteBody,
  live: { content: unknown } | null,
): Promise<unknown | null> {
  if (proposal.baseContent !== null && proposal.baseContent !== undefined) {
    return proposal.baseContent;
  }
  if (typeof proposal.baseRev === "number") {
    if (remote !== null && remote.rev === proposal.baseRev) return remote.content;
    if (deps.loadBodyAt !== undefined) {
      const stored = await deps.loadBodyAt(proposal.docId, proposal.baseRev);
      if (stored !== null) return stored.content;
    }
    return null;
  }
  // `unknownBase` (e.g. a mirror edit of a body-less doc): empty only while the server still has no body.
  return remote === null && live === null ? EMPTY_DOC : null;
}

/**
 * Three-way merge when `base` is known; when `base` is unknown (`null`), identical documents merge
 * cleanly and any difference becomes a choice instead of guessing a base.
 */
function mergeProposalBlocks(base: unknown | null, mine: unknown, theirs: unknown): MergeResult {
  const mineBlocks = blocksOfDoc(mine);
  const theirsBlocks = blocksOfDoc(theirs);
  if (base !== null) return mergeBlocks(blocksOfDoc(base), mineBlocks, theirsBlocks);
  if (sameBlocks(mine, theirs)) {
    return {
      hunks: theirsBlocks.length === 0 ? [] : [{ kind: "stable", blocks: [...theirsBlocks] }],
      conflictCount: 0,
    };
  }
  return {
    hunks: [
      {
        kind: "conflict",
        id: 0,
        reason: "insert-insert",
        base: [],
        mine: mineBlocks,
        theirs: theirsBlocks,
      },
    ],
    conflictCount: 1,
  };
}

/**
 * Opens a proposal or own draft for review as the same three-version merge an offline draft gets
 * after a reconnect. Unlike {@link reconcileOfflineDraft} it never saves anything, even when the
 * merge is clean, so the result may hold no conflict: the member then only confirms. `theirs` is
 * the live OT document when a session is active, else the server's stored body.
 */
export async function openProposal(
  deps: Pick<OfflineMergeDeps, "loadBody" | "loadBodyAt" | "loadLiveBody">,
  proposal: DocProposal,
): Promise<OfflineConflict> {
  const [remote, live] = await Promise.all([
    deps.loadBody(proposal.docId),
    deps.loadLiveBody?.(proposal.docId) ?? Promise.resolve(null),
  ]);
  const theirs = live?.content ?? remote?.content ?? EMPTY_DOC;
  const base = await resolveProposalBase(deps, proposal, remote, live);
  return {
    docId: proposal.docId,
    scopeKey: proposal.scopeKey,
    theirsRev: remote?.rev ?? 0,
    base,
    mine: proposal.content,
    theirs,
    result: mergeProposalBlocks(base, proposal.content, theirs),
  };
}

async function saveProposalOrOverlap(
  deps: Omit<OfflineMergeDeps, "store">,
  proposal: DocProposal,
  base: unknown | null,
  baseRev: number,
  content: unknown,
  baseContent: unknown,
): Promise<{ rev: number } | "lost" | { conflict: OfflineConflict }> {
  try {
    return await saveOrLose(deps, proposal.docId, baseRev, content, baseContent);
  } catch (error) {
    if (deps.isOverlap?.(error) !== true || deps.loadLiveBody === undefined) throw error;
    const live = await deps.loadLiveBody(proposal.docId);
    if (live === null) throw error;
    const result = mergeProposalBlocks(base, proposal.content, live.content);
    if (result.conflictCount === 0) throw error;
    return {
      conflict: {
        docId: proposal.docId,
        scopeKey: proposal.scopeKey,
        theirsRev: baseRev,
        base,
        mine: proposal.content,
        theirs: live.content,
        result,
      },
    };
  }
}

/**
 * Publishes an own doc draft: merges against the live body and saves when nothing overlaps,
 * otherwise returns the conflict for review without saving. If the server already holds the exact
 * merged text (e.g. retrying after a failed discard), saves nothing and returns the current rev.
 */
export async function publishDraftProposal(
  deps: Omit<OfflineMergeDeps, "store">,
  proposal: DocProposal,
): Promise<PublishDraftOutcome> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const remote = await deps.loadBody(proposal.docId);
    const theirsRev = remote?.rev ?? 0;
    const theirs = remote?.content ?? EMPTY_DOC;
    const base = await resolveProposalBase(deps, proposal, remote, null);
    const result = mergeProposalBlocks(base, proposal.content, theirs);

    if (result.conflictCount > 0) {
      const live = (await deps.loadLiveBody?.(proposal.docId)) ?? null;
      const target = live?.content ?? theirs;
      const finalBase =
        live === null ? base : await resolveProposalBase(deps, proposal, remote, live);
      const finalResult =
        live === null ? result : mergeProposalBlocks(finalBase, proposal.content, target);
      if (finalResult.conflictCount > 0) {
        return {
          status: "conflict",
          conflict: {
            docId: proposal.docId,
            scopeKey: proposal.scopeKey,
            theirsRev,
            base: finalBase,
            mine: proposal.content,
            theirs: target,
            result: finalResult,
          },
        };
      }
      const resolvedLive = resolveMerge(finalResult, {});
      const mergedLive = docOfBlocks(resolvedLive.status === "resolved" ? resolvedLive.blocks : []);
      if (sameBlocks(mergedLive, target)) return { status: "published", rev: theirsRev };
      const savedLive = await saveProposalOrOverlap(
        deps,
        proposal,
        finalBase,
        theirsRev,
        mergedLive,
        target,
      );
      if (savedLive === "lost") continue;
      if ("conflict" in savedLive) return { status: "conflict", conflict: savedLive.conflict };
      return { status: "published", rev: savedLive.rev };
    }

    const resolved = resolveMerge(result, {});
    const merged = docOfBlocks(resolved.status === "resolved" ? resolved.blocks : []);
    if (sameBlocks(merged, theirs)) {
      // Check for a live OT session that has moved past the stored body before skipping the write.
      const live = (await deps.loadLiveBody?.(proposal.docId)) ?? null;
      if (live === null || sameBlocks(merged, live.content)) {
        return { status: "published", rev: theirsRev };
      }
      const liveBase = await resolveProposalBase(deps, proposal, remote, live);
      const liveResult = mergeProposalBlocks(liveBase, proposal.content, live.content);
      if (liveResult.conflictCount > 0) {
        return {
          status: "conflict",
          conflict: {
            docId: proposal.docId,
            scopeKey: proposal.scopeKey,
            theirsRev,
            base: liveBase,
            mine: proposal.content,
            theirs: live.content,
            result: liveResult,
          },
        };
      }
      const resolvedLive = resolveMerge(liveResult, {});
      const mergedLive = docOfBlocks(resolvedLive.status === "resolved" ? resolvedLive.blocks : []);
      const savedLive = await saveProposalOrOverlap(
        deps,
        proposal,
        liveBase,
        theirsRev,
        mergedLive,
        live.content,
      );
      if (savedLive === "lost") continue;
      if ("conflict" in savedLive) return { status: "conflict", conflict: savedLive.conflict };
      return { status: "published", rev: savedLive.rev };
    }

    const saved = await saveProposalOrOverlap(deps, proposal, base, theirsRev, merged, theirs);
    if (saved === "lost") continue;
    if ("conflict" in saved) return { status: "conflict", conflict: saved.conflict };
    return { status: "published", rev: saved.rev };
  }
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
  deps: Pick<OfflineMergeDeps, "saveBody" | "isConflict">,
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
