// The reconnect merge of one doc as a hook (Layer 7.3). It reconciles the offline draft when the
// device is online, holds the conflict it found, the member's choices and the resolver's
// proposals, and publishes only on an explicit `publish()`. Both apps use it; they differ only in
// the `resolver` (Desktop has the sandboxed CLI, the web resolves by hand).
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  publishResolvedMerge,
  reconcileOfflineDraft,
  type OfflineConflict,
  type OfflineMergeDeps,
} from "@rumik/application/docs";
import {
  ProposalRejectedError,
  proposeResolution,
  type Block,
  type ConflictResolver,
  type MarkdownCodec,
} from "@rumik/domain/docs";
import { useSyncEngine } from "./hooks";
import { useOfflineDraft, useOfflineDraftActions } from "./offline-drafts";

export type ConflictHunkView =
  | { kind: "stable"; key: string; blockCount: number }
  | {
      kind: "conflict";
      id: number;
      reason: "modify-modify" | "delete-modify" | "insert-insert" | "ambiguous";
      base: string;
      mine: string;
      theirs: string;
    };

export type ConflictResolutionView = {
  source: "mine" | "theirs" | "edited" | "ade";
  text: string;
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
  /** Blocks <-> Markdown, supplied by the app (`@rumik/markdown`). */
  codec: MarkdownCodec;
  /** Present on Desktop with a configured CLI. */
  resolver?: ConflictResolver;
  /** Called after the doc was saved by a reconcile or a resolved publish. */
  onPublished?(rev: number): void;
};

export type OfflineDocMerge = {
  /** An offline draft exists and has not been published yet. */
  hasDraft: boolean;
  /** The conflict waiting for a decision, or `null`. */
  conflictCount: number;
  hunks: ConflictHunkView[];
  resolutions: Record<number, ConflictResolutionView>;
  errors: Record<number, string>;
  proposals: Record<number, ConflictProposalView>;
  publishing: boolean;
  publishError: string | undefined;
  resolve(id: number, resolution: ConflictResolutionView): void;
  clearResolution(id: number): void;
  runResolver(id: number): void;
  publish(): Promise<void>;
  discardDraft(): Promise<void>;
  /** Reconcile now (also runs on its own when the device comes back online). */
  reconcile(): Promise<void>;
};

export function useOfflineDocMerge(options: OfflineDocMergeOptions): OfflineDocMerge {
  const { docId, online, codec, resolver } = options;
  const { store } = useSyncEngine();
  const draft = useOfflineDraft(docId);
  const actions = useOfflineDraftActions();
  const [conflict, setConflict] = useState<OfflineConflict | null>(null);
  const [resolutions, setResolutions] = useState<Record<number, ConflictResolutionView>>({});
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [proposals, setProposals] = useState<Record<number, ConflictProposalView>>({});
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | undefined>(undefined);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const running = useRef(false);
  const aborts = useRef(new Map<number, AbortController>());

  const clearSession = useCallback(() => {
    for (const controller of aborts.current.values()) controller.abort();
    aborts.current.clear();
    setConflict(null);
    setResolutions({});
    setErrors({});
    setProposals({});
    setPublishError(undefined);
  }, []);

  const mergeDeps = useCallback(
    (): OfflineMergeDeps => ({ store, ...optionsRef.current.deps }),
    [store],
  );

  const reconcile = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    try {
      const outcome = await reconcileOfflineDraft(mergeDeps(), docId);
      if (outcome.status === "conflict") {
        setConflict(outcome.conflict);
        setResolutions({});
        setErrors({});
        setProposals({});
      } else {
        clearSession();
        if (outcome.status === "published") optionsRef.current.onPublished?.(outcome.rev);
        // The draft is gone (published or empty): tell the readers.
        await actions.discard(docId).catch(() => {});
      }
    } catch {
      // Offline again, or the doc keeps changing: the draft is still there for the next trigger.
    } finally {
      running.current = false;
    }
  }, [mergeDeps, docId, clearSession, actions]);

  const hasDraft = draft !== null && draft !== undefined;
  useEffect(() => {
    if (online && hasDraft && conflict === null) void reconcile();
  }, [online, hasDraft, conflict, reconcile]);

  useEffect(
    () => () => {
      for (const controller of aborts.current.values()) controller.abort();
    },
    [],
  );

  const hunks = useMemo<ConflictHunkView[]>(() => {
    if (conflict === null) return [];
    return conflict.result.hunks.map((hunk, index) =>
      hunk.kind === "stable"
        ? { kind: "stable", key: `stable-${index}`, blockCount: hunk.blocks.length }
        : {
            kind: "conflict",
            id: hunk.id,
            reason: hunk.reason,
            base: codec.toMarkdown(hunk.base),
            mine: codec.toMarkdown(hunk.mine),
            theirs: codec.toMarkdown(hunk.theirs),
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
      try {
        blocks[Number(key)] = codec.toBlocks(resolution.text);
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
    try {
      const outcome = await publishResolvedMerge(mergeDeps(), conflict, blocks);
      if (outcome.status === "stale") {
        // A teammate saved while the member was resolving. The draft is still stored, so clearing
        // the session makes the reconcile effect merge again against the new head.
        clearSession();
        setPublishError("A teammate saved this doc while you were resolving. Review the update.");
      } else {
        clearSession();
        optionsRef.current.onPublished?.(outcome.rev);
        await actions.discard(docId).catch(() => {});
      }
    } catch (error) {
      setPublishError(error instanceof Error ? error.message : "Could not publish the merge.");
    } finally {
      setPublishing(false);
    }
  }, [conflict, publishing, resolutions, codec, mergeDeps, clearSession, actions, docId]);

  const discardDraft = useCallback(async () => {
    clearSession();
    await actions.discard(docId);
  }, [clearSession, actions, docId]);

  return {
    hasDraft,
    conflictCount: conflict?.result.conflictCount ?? 0,
    hunks,
    resolutions,
    errors,
    proposals,
    publishing,
    publishError,
    resolve,
    clearResolution,
    runResolver,
    publish,
    discardDraft,
    reconcile,
  };
}
