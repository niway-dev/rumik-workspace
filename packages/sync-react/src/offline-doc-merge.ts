// The reconnect merge of one doc as a hook (Layer 7.3). It reconciles the offline draft when the
// device is online, holds the conflict it found, the member's choices and the resolver's
// proposals, and publishes only on an explicit `publish()`. Both apps use it; they differ only in
// the `resolver` (Desktop has the sandboxed CLI, the web resolves by hand).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  openProposal,
  publishResolvedMerge,
  reconcileOfflineDraft,
  type OfflineConflict,
  type OfflineMergeDeps,
  type OfflineNoteReconcile,
  type OfflineReconcile,
  type PublishResolved,
} from "@rumik/application/docs";
import {
  canonicalBlock,
  ProposalRejectedError,
  proposeResolution,
  type Block,
  type ConflictReason,
  type ConflictResolver,
  type MarkdownCodec,
  type MergeResult,
  type StableOrigin,
} from "@rumik/domain/docs";
import {
  isAgentProposal,
  type DocProposalSource,
  type DocProposalView,
  type DraftDiscardReason,
} from "./doc-proposals";
import { useSyncEngine } from "./hooks";
import { serializeOfflineDrafts, useOfflineDraft, useOfflineDraftActions } from "./offline-drafts";

export type ConflictHunkView =
  | {
      kind: "stable";
      key: string;
      origin: StableOrigin;
      blocks: Block[];
      deleted?: Block[];
    }
  | {
      kind: "conflict";
      id: number;
      reason: "modify-modify" | "delete-modify" | "insert-insert" | "ambiguous";
      base: string;
      mine: string;
      theirs: string;
      baseBlocks: Block[];
      mineBlocks: Block[];
      theirsBlocks: Block[];
    };

export type ConflictResolutionView = {
  source: "mine" | "theirs" | "both" | "edited" | "ade";
  text: string;
  blocks?: Block[];
};

export type ConflictProposalView =
  | { status: "running" }
  | { status: "error"; message: string }
  | { status: "ready"; summary: [string, string]; text: string };

export type OfflineDocMergeOptions = {
  docId: string;
  /** The server calls; `store` comes from the sync context. */
  deps: Omit<OfflineMergeDeps, "store">;
  /** Reconcile runs only while this is true. */
  online: boolean;
  /** `false` while the draft must not merge by itself (a doc in publish mode). Default `true`. */
  autoMerge?: boolean;
  /** Blocks <-> Markdown, supplied by the app (`@rumik/markdown`). */
  codec: MarkdownCodec;
  /** Present on Desktop with a configured CLI. */
  resolver?: ConflictResolver;
  /** Called after the doc was saved by a reconcile or a resolved publish. */
  onPublished?(rev: number): void;
  /**
   * The agent proposal to review when the member has no offline draft of their own (the newest
   * one; `useDocProposals` lists them). It opens through the same view as an offline conflict.
   */
  proposal?: DocProposalView | null;
  /** False while the replica's proposal snapshot has not loaded yet, so a handoff session is not closed prematurely. */
  proposalsLoaded?: boolean;
  /**
   * Discards the proposal's changeset: after it was published, or when the member rejects it.
   * `stale` means a newer edit arrived meanwhile, so nothing was discarded.
   */
  onDiscardProposal?(
    changesetId: string,
    opId?: string,
    savedAt?: number,
    reason?: DraftDiscardReason,
  ): Promise<{ stale?: boolean } | void>;
};

export type OfflineDocMerge = {
  /** An offline draft exists and has not been published yet. */
  hasDraft: boolean;
  /** A merge is open for review: an offline conflict, or a proposal (which may hold no conflict). */
  reviewing: boolean;
  /** Where the open merge came from; `null` while none is open. */
  source: "draft" | "proposal" | null;
  proposalChangesetId: string | null;
  /** The changeset source (`file`, `app`, `cli`, `mcp`) while `source` is `proposal`. */
  proposalSource: DocProposalSource | undefined;
  /** The proposal's changeset name while `source` is `proposal`. */
  proposalName: string | undefined;
  /** Property edits (title, tags...) the open proposal carries that publishing the merge does not apply. */
  proposalMetaKeys: string[];
  /** The conflicts waiting for a decision, 0 when none. */
  conflictCount: number;
  hunks: ConflictHunkView[];
  resolutions: Record<number, ConflictResolutionView>;
  errors: Record<number, string>;
  proposals: Record<number, ConflictProposalView>;
  publishing: boolean;
  publishError: string | undefined;
  /** The last reconcile could not finish (offline again, or a failing server); `reconcile()` retries. */
  reconcileError: string | undefined;
  /** Whether the shown error has a retry path (`reconcile()` clears it and retries the call). */
  canRetry: boolean;
  /** Opens a specific draft/proposal conflict in the review view (null proposal = offline draft). */
  openReview(proposal: DocProposalView | null, conflict: OfflineConflict): void;
  resolve(id: number, resolution: ConflictResolutionView): void;
  clearResolution(id: number): void;
  runResolver(id: number): void;
  publish(): Promise<void>;
  discardDraft(): Promise<void>;
  /** Reconcile now (also runs on its own when the device comes back online). */
  reconcile(): Promise<void>;
};

/**
 * The blocks a resolution stands for. Keep Mine / Keep Theirs / Keep Both use the hunk's own
 * blocks, so deletions and non-Markdown constructs are never lost; edited text that is blank means
 * "no block" (the codec would turn an empty string into one empty paragraph).
 */
function blocksOf(
  resolution: ConflictResolutionView,
  hunk: { kind: string; mine?: Block[]; theirs?: Block[] } | undefined,
  codec: MarkdownCodec,
): Block[] {
  if (resolution.source === "mine" && hunk?.mine !== undefined) return hunk.mine;
  if (resolution.source === "theirs" && hunk?.theirs !== undefined) return hunk.theirs;
  if (resolution.source === "both" && hunk?.theirs !== undefined && hunk?.mine !== undefined) {
    return [...hunk.theirs, ...hunk.mine];
  }
  if (resolution.blocks !== undefined) return resolution.blocks;
  return resolution.text.trim() === "" ? [] : codec.toBlocks(resolution.text);
}

function conflictSignature(hunk: { base: Block[]; mine: Block[]; theirs: Block[] }): string {
  return JSON.stringify([
    hunk.base.map(canonicalBlock),
    hunk.mine.map(canonicalBlock),
    hunk.theirs.map(canonicalBlock),
  ]);
}

function carryOverResolutions(
  previous: MergeResult,
  previousResolutions: Readonly<Record<number, ConflictResolutionView>>,
  next: MergeResult,
): { resolutions: Record<number, ConflictResolutionView>; kept: number } {
  const bySignature = new Map<string, ConflictResolutionView[]>();
  for (const hunk of previous.hunks) {
    if (hunk.kind !== "conflict") continue;
    const resolution = previousResolutions[hunk.id];
    if (resolution === undefined) continue;
    const signature = conflictSignature(hunk);
    const list = bySignature.get(signature) ?? [];
    list.push(resolution);
    bySignature.set(signature, list);
  }
  const nextResolutions: Record<number, ConflictResolutionView> = {};
  let kept = 0;
  for (const hunk of next.hunks) {
    if (hunk.kind !== "conflict") continue;
    const list = bySignature.get(conflictSignature(hunk));
    const matched = list?.shift();
    if (matched !== undefined) {
      nextResolutions[hunk.id] = matched;
      kept += 1;
    }
  }
  return { resolutions: nextResolutions, kept };
}

function staleNotice(kept: number): string {
  return kept > 0
    ? "The document changed while you were reviewing (a teammate saved). Your choices for unchanged conflicts were kept."
    : "The document changed while you were reviewing (a teammate saved). Review the updated conflicts.";
}

/**
 * What the shared merge session needs from the kind of body it merges (a doc or a note): whether a
 * draft exists and the four operations on it. The session itself (conflict, resolutions, resolver
 * proposals, publishing) is the same for both, so a note conflict opens in the doc's resolution view.
 */
export type MergeBackend = {
  hasDraft: boolean;
  /** False until the draft was read: before that, `hasDraft: false` says nothing. */
  draftLoaded: boolean;
  reconcile(): Promise<OfflineReconcile | OfflineNoteReconcile>;
  publish(
    conflict: OfflineConflict,
    resolutions: Record<number, Block[]>,
    options: { keepOfflineDraft: boolean },
  ): Promise<PublishResolved>;
  discard(id: string): Promise<void>;
  /** Tells the readers a draft was removed by the merge itself. */
  refresh(): void;
  /** Changes when a reconcile that had to wait (a queued create) may now go ahead. */
  retryKey?: unknown;
};

export type OfflineMergeSessionOptions = Omit<OfflineDocMergeOptions, "deps"> & {
  /** Only the proposal review reads it (it loads the server's body); notes have no proposals. */
  deps?: Omit<OfflineMergeDeps, "store">;
};

export function useOfflineDocMerge(options: OfflineDocMergeOptions): OfflineDocMerge {
  const { docId } = options;
  const { store } = useSyncEngine();
  const draft = useOfflineDraft(docId);
  const actions = useOfflineDraftActions();
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const mergeDeps = useCallback(
    (): OfflineMergeDeps => ({
      store,
      serializeDrafts: (task) => serializeOfflineDrafts(store, task),
      ...optionsRef.current.deps,
    }),
    [store],
  );
  const backend: MergeBackend = {
    hasDraft: draft !== null && draft !== undefined,
    draftLoaded: draft !== undefined,
    reconcile: () => reconcileOfflineDraft(mergeDeps(), docId),
    publish: (conflict, resolutions, publishOptions) =>
      publishResolvedMerge(mergeDeps(), conflict, resolutions, publishOptions),
    discard: (id) => actions.discard(id),
    refresh: () => actions.refresh(),
  };
  return useOfflineMergeSession(options, backend);
}

export function useOfflineMergeSession(
  options: OfflineMergeSessionOptions,
  backend: MergeBackend,
): OfflineDocMerge {
  const { docId, online, codec, resolver } = options;
  const backendRef = useRef(backend);
  backendRef.current = backend;
  const [session, setSession] = useState<OfflineConflict | null>(null);
  const [activeProposal, setActiveProposal] = useState<DocProposalView | null>(null);
  const proposalId = activeProposal?.changesetId ?? null;
  // A conflict belongs to one doc: another doc never shows it, even for the render before the reset.
  const conflict = session !== null && session.docId === docId ? session : null;
  const activeForDoc = conflict !== null ? activeProposal : null;
  const [resolutions, setResolutions] = useState<Record<number, ConflictResolutionView>>({});
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [proposals, setProposals] = useState<Record<number, ConflictProposalView>>({});
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | undefined>(undefined);
  const [reconcileError, setReconcileError] = useState<string | undefined>(undefined);
  const [proposalError, setProposalError] = useState<string | undefined>(undefined);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  // Bumped when a resolved merge left a newer draft: `hasDraft` stays true, so nothing else would
  // start the next reconcile.
  const [newerDraftRound, setNewerDraftRound] = useState(0);
  const running = useRef(false);
  // Bumped when the doc changes or the hook unmounts: an async result of an older doc is dropped.
  const generation = useRef(0);
  const aborts = useRef(new Map<number, AbortController>());
  // Saved right before a stale publish recomputes the merge, so unchanged conflicts keep choices.
  const staleCarryOver = useRef<{
    docId: string;
    previous: MergeResult;
    resolutions: Record<number, ConflictResolutionView>;
  } | null>(null);

  const abortProposals = useCallback(() => {
    for (const controller of aborts.current.values()) controller.abort();
    aborts.current.clear();
  }, []);

  const clearSession = useCallback(() => {
    abortProposals();
    setSession(null);
    setActiveProposal(null);
    setResolutions({});
    setErrors({});
    setProposals({});
    setPublishError(undefined);
  }, [abortProposals]);

  const openWithCarryOver = useCallback(
    (opened: OfflineConflict, target: DocProposalView | null) => {
      abortProposals();
      const pending = staleCarryOver.current;
      staleCarryOver.current = null;
      setSession(opened);
      setActiveProposal(target);
      setErrors({});
      setProposals({});
      if (pending !== null && pending.docId === docId) {
        const carried = carryOverResolutions(pending.previous, pending.resolutions, opened.result);
        setResolutions(carried.resolutions);
        setPublishError(staleNotice(carried.kept));
      } else {
        setResolutions({});
      }
    },
    [abortProposals, docId],
  );

  const openReview = useCallback(
    (target: DocProposalView | null, opened: OfflineConflict) => {
      staleCarryOver.current = null;
      openWithCarryOver(opened, target);
      setPublishError(undefined);
    },
    [openWithCarryOver],
  );

  // A proposal whose review closed but whose changeset discard failed: Try again retries it.
  const failedDiscard = useRef<{
    changesetId: string;
    opId: string;
    docId: string;
    published: boolean;
  } | null>(null);

  const reconcile = useCallback(async () => {
    if (running.current) return;
    // A failed proposal open or discard retries its own call, without a draft reconcile.
    if (!backendRef.current.hasDraft) {
      const active = optionsRef.current.proposal ?? null;
      const pending = failedDiscard.current;
      if (pending !== null || (proposalError !== undefined && active !== null)) {
        setReconcileError(undefined);
        setProposalError(undefined);
        if (pending === null) return;
        if (pending.docId !== docId) {
          failedDiscard.current = null;
          setPublishError(undefined);
          return;
        }
        try {
          await optionsRef.current.onDiscardProposal?.(
            pending.changesetId,
            pending.opId,
            undefined,
            pending.published ? "published" : undefined,
          );
          failedDiscard.current = null;
          setPublishError(undefined);
        } catch (error) {
          setPublishError(
            pending.published
              ? `The merge was published, but the proposal could not be discarded: ${
                  error instanceof Error ? error.message : "unknown error"
                }`
              : error instanceof Error
                ? error.message
                : "Could not discard the proposal.",
          );
        }
        return;
      }
    }
    running.current = true;
    const started = generation.current;
    setReconcileError(undefined);
    setProposalError(undefined);
    try {
      const outcome = await backendRef.current.reconcile();
      if (generation.current !== started) return;
      // Waiting: a queued `notes:createNote` has not committed yet. Held: the doc is in publish
      // mode, so the draft stays private.
      if (outcome.status === "waiting" || outcome.status === "held") return;
      if (outcome.status === "conflict") {
        // Proposals of an earlier conflict must not attach to the hunks of this one.
        openWithCarryOver(outcome.conflict, null);
      } else {
        staleCarryOver.current = null;
        clearSession();
        backendRef.current.refresh();
        if (outcome.status === "published") optionsRef.current.onPublished?.(outcome.rev);
      }
    } catch (error) {
      // Offline again, or the doc keeps changing: the draft is still there for the next trigger.
      if (generation.current === started) {
        setReconcileError(
          error instanceof Error ? error.message : "Could not merge your offline edits yet.",
        );
      }
    } finally {
      if (generation.current === started) running.current = false;
    }
  }, [docId, clearSession, openWithCarryOver, proposalError]);

  // Another doc (or none): drop the session of the previous one and let the new one reconcile.
  useEffect(() => {
    running.current = false;
    failedDiscard.current = null;
    staleCarryOver.current = null;
    clearSession();
    setReconcileError(undefined);
    setProposalError(undefined);
    return () => {
      generation.current += 1;
      abortProposals();
    };
  }, [docId, clearSession, abortProposals]);

  const { hasDraft, draftLoaded, retryKey } = backend;
  // A new connection is a new chance for a reconcile that failed.
  useEffect(() => {
    setReconcileError(undefined);
    setProposalError(undefined);
  }, [online]);
  const autoMerge = options.autoMerge !== false;
  useEffect(() => {
    if (!autoMerge) return;
    if (online && hasDraft && conflict === null && reconcileError === undefined) void reconcile();
  }, [autoMerge, online, hasDraft, conflict, reconcile, reconcileError, retryKey, newerDraftRound]);

  // Only agent proposals (`cli`, `mcp`) open the review by themselves; own drafts wait for a click.
  const proposal = options.proposal ?? null;
  const autoProposal = proposal !== null && isAgentProposal(proposal) ? proposal : null;
  const autoProposalKey =
    autoProposal === null ? null : `${autoProposal.changesetId}:${autoProposal.opId}`;
  const opening = useRef(false);
  const spent = useRef(new Set<string>());
  useEffect(() => {
    if (!online || hasDraft || conflict !== null || autoProposal === null) return;
    if (spent.current.has(`${autoProposal.changesetId}:${docId}:${autoProposal.opId}`)) return;
    if (proposalError !== undefined || opening.current) return;
    opening.current = true;
    const started = generation.current;
    const deps = optionsRef.current.deps;
    if (deps?.loadBody === undefined) {
      opening.current = false;
      return;
    }
    void openProposal(
      {
        loadBody: (id) => deps.loadBody(id),
        ...(deps.loadBodyAt === undefined
          ? {}
          : { loadBodyAt: (id, rev) => deps.loadBodyAt!(id, rev) }),
        ...(deps.loadLiveBody === undefined
          ? {}
          : { loadLiveBody: (id) => deps.loadLiveBody!(id) }),
      },
      {
        docId,
        scopeKey: autoProposal.scopeKey,
        baseRev: autoProposal.baseRev,
        baseContent: autoProposal.baseContent,
        content: autoProposal.content,
      },
    )
      .then((opened) => {
        if (generation.current !== started) return;
        openWithCarryOver(opened, autoProposal);
      })
      .catch((error: unknown) => {
        if (generation.current !== started) return;
        setProposalError(
          error instanceof Error ? error.message : "Could not open the proposal yet.",
        );
      })
      .finally(() => {
        opening.current = false;
      });
    // `autoProposalKey` stands for the proposal: a newer one reopens, a rewritten one does not loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [online, hasDraft, conflict, autoProposalKey, proposalError, docId, openWithCarryOver]);
  useEffect(() => {
    if (draftLoaded && !hasDraft && conflict !== null && activeProposal === null) {
      clearSession();
    }
  }, [draftLoaded, hasDraft, conflict, activeProposal, clearSession]);
  // An auto-opened agent proposal that went away (discarded, published elsewhere) closes its review.
  const proposalsLoaded = options.proposalsLoaded !== false;
  useEffect(() => {
    if (
      proposalsLoaded &&
      activeProposal !== null &&
      isAgentProposal(activeProposal) &&
      autoProposal?.changesetId !== activeProposal.changesetId
    ) {
      clearSession();
    }
  }, [proposalsLoaded, activeProposal, autoProposal, clearSession]);

  const hunks = useMemo<ConflictHunkView[]>(() => {
    if (conflict === null) return [];
    return conflict.result.hunks.map((hunk, index) =>
      hunk.kind === "stable"
        ? {
            kind: "stable",
            key: `stable-${index}`,
            origin: hunk.origin,
            blocks: hunk.blocks,
            ...(hunk.deleted === undefined ? {} : { deleted: hunk.deleted }),
          }
        : {
            kind: "conflict",
            id: hunk.id,
            reason: hunk.reason,
            base: codec.toMarkdown(hunk.base),
            mine: codec.toMarkdown(hunk.mine),
            theirs: codec.toMarkdown(hunk.theirs),
            baseBlocks: hunk.base,
            mineBlocks: hunk.mine,
            theirsBlocks: hunk.theirs,
          },
    );
  }, [conflict, codec]);

  const resolve = useCallback((id: number, resolution: ConflictResolutionView) => {
    setErrors((current) => {
      const { [id]: _drop, ...rest } = current;
      return rest;
    });
    setResolutions((current) => ({ ...current, [id]: resolution }));
  }, []);
  const clearResolution = useCallback((id: number) => {
    setResolutions((current) => {
      const { [id]: _drop, ...rest } = current;
      return rest;
    });
  }, []);

  const runResolver = useCallback(
    (id: number) => {
      const hunk = conflict?.result.hunks.find((h) => h.kind === "conflict" && h.id === id);
      if (resolver === undefined || hunk === undefined || hunk.kind !== "conflict") return;
      aborts.current.get(id)?.abort();
      const controller = new AbortController();
      aborts.current.set(id, controller);
      setProposals((current) => ({ ...current, [id]: { status: "running" } }));
      void proposeResolution(resolver, hunk, codec, { signal: controller.signal })
        .then((proposal) => {
          if (controller.signal.aborted) return;
          // A proposal only stages: the member still picks it, then accepts the whole merge.
          setProposals((current) => ({
            ...current,
            [id]: {
              status: "ready",
              summary: [proposal.summary[0] ?? "", proposal.summary[1] ?? ""],
              text: proposal.markdown,
            },
          }));
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          setProposals((current) => ({
            ...current,
            [id]: {
              status: "error",
              message:
                error instanceof ProposalRejectedError || error instanceof Error
                  ? error.message
                  : "The resolver failed.",
            },
          }));
        });
    },
    [conflict, resolver, codec],
  );

  const publish = useCallback(async () => {
    if (conflict === null || publishing) return;
    const blocks: Record<number, Block[]> = {};
    const nextErrors: Record<number, string> = {};
    for (const [key, resolution] of Object.entries(resolutions)) {
      const hunk = conflict.result.hunks.find((h) => h.kind === "conflict" && h.id === Number(key));
      try {
        blocks[Number(key)] = blocksOf(resolution, hunk, codec);
      } catch (error) {
        nextErrors[Number(key)] =
          error instanceof Error ? error.message : "The editor cannot hold this text.";
      }
    }
    if (Object.keys(nextErrors).length > 0) {
      setErrors(nextErrors);
      return;
    }
    setPublishing(true);
    setPublishError(undefined);
    const started = generation.current;
    try {
      const outcome = await backendRef.current.publish(conflict, blocks, {
        keepOfflineDraft: proposalId !== null,
      });
      if (generation.current !== started) return;
      if (outcome.status === "stale") {
        // A teammate saved while the member was resolving. Reopen against the new head and keep
        // choices for conflicts whose (base, mine, theirs) content did not change.
        const staleTarget = activeProposal;
        const previousResult = conflict.result;
        const previousResolutions = resolutions;
        staleCarryOver.current = {
          docId,
          previous: previousResult,
          resolutions: previousResolutions,
        };
        clearSession();
        setPublishError(staleNotice(0));
        if (staleTarget !== null && !isAgentProposal(staleTarget) && optionsRef.current.deps) {
          const deps = optionsRef.current.deps;
          void openProposal(
            {
              loadBody: (id) => deps.loadBody(id),
              ...(deps.loadBodyAt === undefined
                ? {}
                : { loadBodyAt: (id, rev) => deps.loadBodyAt!(id, rev) }),
              ...(deps.loadLiveBody === undefined
                ? {}
                : { loadLiveBody: (id) => deps.loadLiveBody!(id) }),
            },
            {
              docId: staleTarget.docId,
              scopeKey: staleTarget.scopeKey,
              baseRev: staleTarget.baseRev,
              baseContent: staleTarget.baseContent,
              content: staleTarget.content,
            },
          )
            .then((reopened) => {
              if (generation.current !== started) return;
              openWithCarryOver(reopened, staleTarget);
            })
            .catch(() => {
              if (generation.current !== started) return;
              staleCarryOver.current = null;
              setPublishError(
                "The document changed and could not be reloaded yet. Your draft is still saved: open it again to review.",
              );
            });
        }
      } else {
        const published = activeProposal;
        if (published !== null) {
          spent.current.add(`${published.changesetId}:${docId}:${published.opId}`);
        }
        clearSession();
        backendRef.current.refresh();
        optionsRef.current.onPublished?.(outcome.rev);
        if (outcome.newerDraft === true) setNewerDraftRound((round) => round + 1);
        // The proposal is spent: its changeset goes, so it does not open again on the next visit.
        if (published !== null) {
          try {
            await optionsRef.current.onDiscardProposal?.(
              published.changesetId,
              published.opId,
              published.savedAt,
              "published",
            );
            failedDiscard.current = null;
          } catch (error) {
            failedDiscard.current = {
              changesetId: published.changesetId,
              opId: published.opId,
              docId,
              published: true,
            };
            setPublishError(
              `The merge was published, but the proposal could not be discarded: ${
                error instanceof Error ? error.message : "unknown error"
              }`,
            );
          }
        }
      }
    } catch (error) {
      if (generation.current === started) {
        setPublishError(error instanceof Error ? error.message : "Could not publish the merge.");
      }
    } finally {
      if (generation.current === started) setPublishing(false);
    }
  }, [
    conflict,
    publishing,
    resolutions,
    codec,
    clearSession,
    openWithCarryOver,
    proposalId,
    activeProposal,
    docId,
  ]);

  const discardDraft = useCallback(async () => {
    staleCarryOver.current = null;
    const rejected = activeProposal;
    if (rejected !== null) {
      spent.current.add(`${rejected.changesetId}:${docId}:${rejected.opId}`);
    }
    clearSession();
    if (rejected !== null) {
      // Rejecting a proposal never touches the member's own offline draft.
      try {
        const result = await optionsRef.current.onDiscardProposal?.(
          rejected.changesetId,
          rejected.opId,
          rejected.savedAt,
        );
        failedDiscard.current = null;
        if (result?.stale === true) {
          setPublishError(
            "This draft changed while you were reviewing it, so the newer edits were kept.",
          );
        }
      } catch (error) {
        failedDiscard.current = {
          changesetId: rejected.changesetId,
          opId: rejected.opId,
          docId,
          published: false,
        };
        setPublishError(error instanceof Error ? error.message : "Could not discard the proposal.");
      }
      return;
    }
    await backendRef.current.discard(docId);
  }, [clearSession, docId, activeProposal]);

  return {
    hasDraft,
    reviewing: conflict !== null,
    source: conflict === null ? null : activeForDoc === null ? "draft" : "proposal",
    proposalChangesetId: activeForDoc?.changesetId ?? null,
    proposalSource: activeForDoc?.source,
    proposalName: activeForDoc?.name,
    proposalMetaKeys: activeForDoc?.metaKeys ?? [],
    conflictCount: conflict?.result.conflictCount ?? 0,
    hunks,
    resolutions,
    errors,
    proposals,
    publishing,
    publishError,
    reconcileError: reconcileError ?? proposalError,
    canRetry:
      reconcileError !== undefined || proposalError !== undefined || failedDiscard.current !== null,
    openReview,
    resolve,
    clearResolution,
    runResolver,
    publish,
    discardDraft,
    reconcile,
  };
}

/**
 * `online`, held back until the editor wrote its typed text into the draft. Going online makes the
 * editor read-only while the draft merges, and a merge that publishes remounts it: text typed since
 * the last blur would be lost, so the editor is flushed first (it still saves to the draft).
 */
export function useSettledOnline(
  online: boolean,
  editor: { current: { flush(): Promise<unknown> } | null },
): boolean {
  const [settled, setSettled] = useState(online);
  useEffect(() => {
    if (!online) {
      setSettled(false);
      return;
    }
    let cancelled = false;
    void (editor.current?.flush() ?? Promise.resolve())
      .catch(() => {})
      .then(() => {
        if (!cancelled) setSettled(true);
      });
    return () => {
      cancelled = true;
    };
  }, [online, editor]);
  return online && settled;
}

export type MergeReviewCopy = {
  originLabel: string;
  tabLabel: string;
  banner: string;
  action: string;
  mineTitle: string;
  theirsTitle: string;
  autoMineLabel: string;
  autoTheirsLabel: string;
  autoBothLabel: string;
  deletedMineLabel: string;
  deletedTheirsLabel: string;
  deletedBothLabel: string;
  reasonLabels: Record<ConflictReason, string>;
  discardLabel: string;
  discardConfirmMessage: string;
  intro: string;
};

const MEMBER_REASON_LABELS: Record<ConflictReason, string> = {
  "modify-modify": "Both of you edited this section",
  "delete-modify": "One side deleted what the other edited",
  "insert-insert": "Both of you added different text here",
  ambiguous: "Repeated blocks could not be matched automatically",
};

const AGENT_REASON_LABELS: Record<ConflictReason, string> = {
  "modify-modify": "The agent and your team edited this section",
  "delete-modify": "One side deleted what the other edited",
  "insert-insert": "The agent and your team added different text here",
  ambiguous: "Repeated blocks could not be matched automatically",
};

const PROPERTY_NAMES: Record<string, string> = {
  title: "title",
  tags: "tags",
  icon: "icon",
  status: "status",
};

const nextStep = (conflictCount: number) =>
  conflictCount > 0
    ? "Choose what stays, then publish the merged doc."
    : "Nothing overlaps: check the changes, then publish.";

export function mergeReviewCopy(
  merge: Pick<OfflineDocMerge, "source" | "conflictCount" | "proposalMetaKeys"> & {
    proposalName?: string;
    proposalSource?: DocProposalSource;
  },
): MergeReviewCopy {
  if (merge.source !== "proposal") {
    return {
      originLabel: "Edited offline",
      tabLabel: `Offline Conflict (${merge.conflictCount})`,
      banner: "Your offline edits conflict with changes from your team.",
      action: "Review conflicts",
      mineTitle: "Your offline edits",
      theirsTitle: "Published version",
      autoMineLabel: "From you",
      autoTheirsLabel: "From your team",
      autoBothLabel: "Changed by both",
      deletedMineLabel: "Deleted by you",
      deletedTheirsLabel: "Deleted by your team",
      deletedBothLabel: "Deleted by both",
      reasonLabels: MEMBER_REASON_LABELS,
      discardLabel: "Discard my draft",
      discardConfirmMessage:
        "Discard your offline edits? Your unsaved changes on this device will be removed.",
      intro:
        "You edited this offline while someone else saved it. Choose what stays, then publish.",
    };
  }
  if (merge.proposalSource === "file") {
    return {
      originLabel: "Edited in a file",
      tabLabel: merge.conflictCount > 0 ? `File draft (${merge.conflictCount})` : "File draft",
      banner: "You edited this doc in a Markdown file.",
      action: "Review draft",
      mineTitle: "Your draft",
      theirsTitle: "Published version",
      autoMineLabel: "From you",
      autoTheirsLabel: "From your team",
      autoBothLabel: "Changed by both",
      deletedMineLabel: "Deleted by you",
      deletedTheirsLabel: "Deleted by your team",
      deletedBothLabel: "Deleted by both",
      reasonLabels: MEMBER_REASON_LABELS,
      discardLabel: "Discard draft",
      discardConfirmMessage:
        "Discard this draft? The Markdown file on your computer keeps your text.",
      intro: `You edited this doc in a Markdown file. ${nextStep(merge.conflictCount)}`,
    };
  }
  if (merge.proposalSource === "app") {
    return {
      originLabel: "Edited here",
      tabLabel: merge.conflictCount > 0 ? `Doc draft (${merge.conflictCount})` : "Doc draft",
      banner: "You have unpublished draft edits for this doc.",
      action: "Review draft",
      mineTitle: "Your draft",
      theirsTitle: "Published version",
      autoMineLabel: "From you",
      autoTheirsLabel: "From your team",
      autoBothLabel: "Changed by both",
      deletedMineLabel: "Deleted by you",
      deletedTheirsLabel: "Deleted by your team",
      deletedBothLabel: "Deleted by both",
      reasonLabels: MEMBER_REASON_LABELS,
      discardLabel: "Discard draft",
      discardConfirmMessage: "Discard this draft? Your unpublished edits will be removed.",
      intro: `You drafted changes to this doc. ${nextStep(merge.conflictCount)}`,
    };
  }
  const properties = merge.proposalMetaKeys.map((key) => PROPERTY_NAMES[key] ?? key);
  const also =
    properties.length === 0
      ? ""
      : ` It also proposes a change to the ${properties.join(", ")}, which publishing here does not apply.`;
  return {
    originLabel: "Proposed by an agent",
    tabLabel:
      merge.conflictCount > 0 ? `Agent proposal (${merge.conflictCount})` : "Agent proposal",
    banner: `An agent proposed changes to this doc${
      merge.proposalName === undefined || merge.proposalName === ""
        ? ""
        : ` (${merge.proposalName})`
    }.`,
    action: "Review proposal",
    mineTitle: "Agent proposal",
    theirsTitle: "Published version",
    autoMineLabel: "From agent",
    autoTheirsLabel: "From your team",
    autoBothLabel: "Changed by both",
    deletedMineLabel: "Deleted by agent",
    deletedTheirsLabel: "Deleted by your team",
    deletedBothLabel: "Deleted by both",
    reasonLabels: AGENT_REASON_LABELS,
    discardLabel: "Reject proposal",
    discardConfirmMessage: "Reject this proposal? The agent's changes will be discarded.",
    intro: `An agent proposed this change from an earlier copy of the doc. ${nextStep(merge.conflictCount)}${also}`,
  };
}
