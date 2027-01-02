// docs/features/docs-bank.md
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { OfflineConflict } from "@rumik/application/docs";
import type { DocProposalView } from "./doc-proposals";
import type { UnpublishedDocOrigin } from "./unpublished-summary";

export type PendingUnpublishedReview = {
  workspaceId: string;
  docId: string;
  origin: UnpublishedDocOrigin;
  changesetId: string | null;
  conflict?: OfflineConflict;
  draft?: DocProposalView;
};

let pendingReview: PendingUnpublishedReview | null = null;
const reviewListeners = new Set<() => void>();

export function queueUnpublishedReview(review: PendingUnpublishedReview): void {
  pendingReview = review;
  for (const listener of reviewListeners) listener();
}

export function clearUnpublishedReview(filter?: {
  workspaceId?: string;
  keepDocId?: string | null;
}): void {
  if (pendingReview === null) return;
  if (filter === undefined) {
    pendingReview = null;
    return;
  }
  if (filter.workspaceId !== undefined && pendingReview.workspaceId !== filter.workspaceId) {
    pendingReview = null;
    return;
  }
  if (filter.keepDocId !== undefined && pendingReview.docId !== filter.keepDocId) {
    pendingReview = null;
  }
}

export function consumeUnpublishedReview(
  workspaceId: string,
  docId: string,
): PendingUnpublishedReview | null {
  if (
    pendingReview === null ||
    pendingReview.workspaceId !== workspaceId ||
    pendingReview.docId !== docId
  ) {
    return null;
  }
  const taken = pendingReview;
  pendingReview = null;
  return taken;
}

export function useConsumeUnpublishedReview(
  workspaceId: string,
  docId: string | null,
  onReview: (review: PendingUnpublishedReview) => void,
): void {
  const onReviewRef = useRef(onReview);
  onReviewRef.current = onReview;
  useEffect(() => {
    clearUnpublishedReview({ workspaceId });
  }, [workspaceId]);
  useEffect(() => {
    if (docId === null) return;
    const check = () => {
      if (pendingReview !== null && pendingReview.workspaceId !== workspaceId) {
        pendingReview = null;
        return;
      }
      const taken = consumeUnpublishedReview(workspaceId, docId);
      if (taken !== null) onReviewRef.current(taken);
    };
    check();
    reviewListeners.add(check);
    return () => {
      reviewListeners.delete(check);
    };
  }, [workspaceId, docId]);
}

export function useUnpublishedReviewGuard(input: {
  workspaceId: string;
  locationKey: string;
  activeDocId: string | null;
}): void {
  const { workspaceId, locationKey, activeDocId } = input;
  const prevWorkspaceRef = useRef(workspaceId);
  const prevLocationRef = useRef(locationKey);
  useEffect(() => {
    if (prevWorkspaceRef.current !== workspaceId) {
      prevWorkspaceRef.current = workspaceId;
      clearUnpublishedReview({ workspaceId });
    }
    if (prevLocationRef.current !== locationKey) {
      prevLocationRef.current = locationKey;
      clearUnpublishedReview({ workspaceId, keepDocId: activeDocId });
    }
  }, [workspaceId, locationKey, activeDocId]);
}

let mergeScreenDepth = 0;
const mergeScreenListeners = new Set<() => void>();

function notifyMergeScreen() {
  for (const listener of mergeScreenListeners) listener();
}

export function useReportMergeScreen(open: boolean): void {
  useEffect(() => {
    if (!open) return;
    mergeScreenDepth += 1;
    notifyMergeScreen();
    return () => {
      mergeScreenDepth = Math.max(0, mergeScreenDepth - 1);
      notifyMergeScreen();
    };
  }, [open]);
}

export function useIsMergeScreenOpen(): boolean {
  return useSyncExternalStore(
    (listener) => {
      mergeScreenListeners.add(listener);
      return () => {
        mergeScreenListeners.delete(listener);
      };
    },
    () => mergeScreenDepth > 0,
    () => false,
  );
}
