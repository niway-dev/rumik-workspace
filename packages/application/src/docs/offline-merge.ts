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
  /**
   * Runs a short read and write of the draft with no editor save in between. Without it a save that
   * lands between the two is lost.
   */
  serializeDrafts?<T>(task: () => Promise<T>): Promise<T>;
  /** The server's current body. Rejects when offline. */
  loadBody(docId: string): Promise<RemoteBody>;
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
    /** A person pressed Publish. Without it a doc in publish mode refuses the save. */
    publish?: true;
  }): Promise<{ rev: number }>;
  /**
   * True for the rejection `saveBody` raises when `baseRev` is no longer the current one: a lost
   * race, worth another attempt. An overlap with live editors is not one, and must return false.
   */
  isConflict(error: unknown): boolean;
  /**
   * True for the rejection `saveBody` raises when the doc only changes by publishing and the save
   * did not say `publish`: the draft stays where it is.
   */
  isHeld?(error: unknown): boolean;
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
  /** The doc only changes by publishing: nothing was saved and the draft is still there. */
  | { status: "held" }
  | { status: "published"; mode: "fast-forward" | "merged"; rev: number }
  | { status: "conflict"; conflict: OfflineConflict };

/** How many times a lost race is retried before the reconcile gives up until the next trigger. */
const MAX_ATTEMPTS = 3;

/** An empty document: what a doc with no body yet is. */
const EMPTY_DOC = { type: "doc", content: [{ type: "paragraph" }] };

/** Whether two documents hold the same blocks, however their JSON is written. */
export function sameBlocks(a: unknown, b: unknown): boolean {
  const left = blocksOfDoc(a).map(canonicalBlock);
  const right = blocksOfDoc(b).map(canonicalBlock);
  return left.length === right.length && left.every((block, index) => block === right[index]);
}

/**
 * Deletes the draft of `docId` only while it still holds `handled`, the text that was just dealt
 * with. A member can keep typing during the network save: that newer text stays as the draft, and
 * the answer is false.
 */
async function dropHandledDraft(
  deps: Pick<OfflineMergeDeps, "store" | "serializeDrafts">,
  docId: string,
  handled: unknown,
): Promise<boolean> {
  const drop = async (): Promise<boolean> => {
    const current = await deps.store.getOfflineDraft(docId);
    if (current === null) return true;
    if (!sameBlocks(current.draftContent, handled)) return false;
    await deps.store.deleteOfflineDraft(docId);
    return true;
  };
  return deps.serializeDrafts === undefined ? drop() : deps.serializeDrafts(drop);
}

/**
 * Reconciles the offline draft of `docId` with the server's body. It never throws for a lost
 * race more than {@link MAX_ATTEMPTS} times, when the server cannot be reached, or when it refuses
 * for another reason; the draft stays untouched, so the call can simply be repeated on the next
 * reconnect.
 *
 * Text typed while a save was on its way is published by another pass of the same call, merged
 * against the text just published: against the draft's first base it would collide with itself.
 * If that pass fails, the stored draft keeps its text and its first base, so a later call may answer
 * a conflict between the member's own two versions.
 */
export async function reconcileOfflineDraft(
  deps: OfflineMergeDeps,
  docId: string,
  /** `publish`: a person pressed Publish. A reconnect leaves it out. */
  intent: { publish?: boolean } = {},
): Promise<OfflineReconcile> {
  let published: Extract<OfflineReconcile, { status: "published" }> | null = null;
  let publishedDraft: unknown;
  let lostRaces = 0;
  while (lostRaces < MAX_ATTEMPTS) {
    const stored = await deps.store.getOfflineDraft(docId);
    if (stored === null) return published ?? { status: "none" };
    const draft: OfflineDocDraft =
      published === null ? stored : { ...stored, baseContent: publishedDraft };
    // Typed over and back to the starting text: there is nothing to publish.
    if (sameBlocks(draft.baseContent, draft.draftContent)) {
      if (!(await dropHandledDraft(deps, docId, draft.draftContent))) continue;
      return published ?? { status: "none" };
    }
    const remote = await deps.loadBody(docId);
    const theirsRev = remote?.rev ?? 0;
    const theirs = remote?.content ?? EMPTY_DOC;

    let content = draft.draftContent;
    const fastForward = theirsRev === draft.baseBodyRev;
    if (!fastForward) {
      const merge = mergeDocuments(draft.baseContent, draft.draftContent, theirs);
      if (merge.status !== "clean") {
        return { status: "conflict", conflict: conflictOf(draft, theirsRev, theirs, merge.result) };
      }
      content = merge.content;
    }
    let saved: Awaited<ReturnType<typeof saveOrOverlap>>;
    try {
      saved = await saveOrOverlap(deps, draft, theirsRev, content, theirs, intent.publish);
    } catch (error) {
      if (deps.isHeld?.(error) !== true) throw error;
      return published ?? { status: "held" };
    }
    if (saved === "lost") {
      lostRaces += 1;
      continue;
    }
    if ("conflict" in saved) return { status: "conflict", conflict: saved.conflict };
    published = {
      status: "published",
      mode: fastForward ? "fast-forward" : "merged",
      rev: saved.rev,
    };
    publishedDraft = draft.draftContent;
    if (await dropHandledDraft(deps, docId, draft.draftContent)) return published;
  }
  // Three lost races in a row: the draft is still there, so the next trigger retries.
  throw new Error("The doc keeps changing; try again in a moment.");
}

export type DocProposal = {
  docId: string;
  scopeKey: string;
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
      hunks:
        theirsBlocks.length === 0
          ? []
          : [{ kind: "stable", origin: "unchanged", blocks: [...theirsBlocks] }],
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
    return await saveOrLose(deps, proposal.docId, baseRev, content, baseContent, true);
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

export async function publishDraftProposal(
  deps: Omit<OfflineMergeDeps, "store">,
  proposal: DocProposal,
): Promise<PublishDraftOutcome> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const [remote, live] = await Promise.all([
      deps.loadBody(proposal.docId),
      deps.loadLiveBody?.(proposal.docId) ?? Promise.resolve(null),
    ]);
    const theirsRev = remote?.rev ?? 0;
    const theirs = live?.content ?? remote?.content ?? EMPTY_DOC;
    const base = await resolveProposalBase(deps, proposal, remote, live);
    const result = mergeProposalBlocks(base, proposal.content, theirs);

    if (result.conflictCount > 0) {
      return {
        status: "conflict",
        conflict: {
          docId: proposal.docId,
          scopeKey: proposal.scopeKey,
          theirsRev,
          base,
          mine: proposal.content,
          theirs,
          result,
        },
      };
    }

    const resolved = resolveMerge(result, {});
    const merged = docOfBlocks(resolved.status === "resolved" ? resolved.blocks : []);
    if (sameBlocks(merged, theirs)) return { status: "published", rev: theirsRev };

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
  publish: boolean | undefined,
): Promise<{ rev: number } | "lost" | { conflict: OfflineConflict }> {
  try {
    return await saveOrLose(deps, draft.docId, baseRev, content, baseContent, publish);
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
  publish: boolean | undefined,
): Promise<{ rev: number } | "lost"> {
  try {
    return await deps.saveBody({
      docId,
      baseRev,
      content,
      baseContent,
      ...(publish === true ? { publish: true as const } : {}),
    });
  } catch (error) {
    if (deps.isConflict(error)) return "lost";
    throw error;
  }
}

export type PublishResolved =
  /** `newerDraft`: the draft changed since the conflict was opened; it is still there to reconcile. */
  | { status: "published"; rev: number; newerDraft?: true }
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
    true,
  );
  if (saved === "lost") return { status: "stale" };
  if (options.keepOfflineDraft === true) return { status: "published", rev: saved.rev };
  const dropped = await dropHandledDraft(deps, conflict.docId, conflict.mine);
  return { status: "published", rev: saved.rev, ...(dropped ? {} : { newerDraft: true }) };
}
