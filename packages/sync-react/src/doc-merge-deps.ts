import { makeFunctionReference } from "convex/server";
import { useMemo } from "react";
import type { DraftCopyDeps, OfflineMergeDeps } from "@rumik/application/docs";
import { blocksOfDoc } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import { blocksToMarkdown } from "@rumik/markdown";
import type { DraftDiscardReason } from "./doc-proposals";
import { createConvexDocCollabApi, type DocCollabClient } from "./ot/doc-collab-api";
import { loadLiveOtBody } from "./ot/live-body";
import { saveBodyOverOt } from "./ot/save-over-ot";

export type DocMergeClient = Pick<DocCollabClient, "query" | "mutation"> &
  Partial<Pick<DocCollabClient, "watchQuery">>;

type DocBodyResult = { rev: number; content: unknown } | null;

const ref = {
  getBody: makeFunctionReference<
    "query",
    { workspaceId: string; rootKind: "doc"; rootId: string },
    DocBodyResult
  >("bodies:getBody"),
  saveBody: makeFunctionReference<
    "mutation",
    {
      workspaceId: string;
      operationId: string;
      rootKind: "doc";
      rootId: string;
      baseRev: number;
      content: unknown;
      publish?: true;
    },
    { rev: number }
  >("bodies:saveBody"),
  saveDocDraft: makeFunctionReference<
    "mutation",
    {
      workspaceId: string;
      operationId: string;
      changesetId: string;
      docId: string;
      baseRev: number;
      contentJson: string;
      baseContentJson?: string;
      expectedSavedAt?: number;
    },
    { changesetId: string; savedAt: number }
  >("changesets:saveDocDraft"),
  getDoc: makeFunctionReference<
    "query",
    { workspaceId: string; docId: string },
    { otSession?: { epoch?: number } } | null
  >("docs:getDoc"),
  getDocBodyAt: makeFunctionReference<
    "query",
    { workspaceId: string; docId: string; bodyRev: number },
    DocBodyResult
  >("docs:getDocBodyAt"),
  discardChangeset: makeFunctionReference<
    "mutation",
    {
      workspaceId: string;
      operationId: string;
      changesetId: string;
      expectedSavedAt?: number;
      reason?: DraftDiscardReason;
    },
    unknown
  >("changesets:discardChangeset"),
};

function convexErrorData(error: unknown): { code?: string; reason?: string } | undefined {
  if (typeof error !== "object" || error === null || !("data" in error)) return undefined;
  const data = (error as { data?: unknown }).data;
  if (typeof data !== "object" || data === null) return undefined;
  return data as { code?: string; reason?: string };
}

export function copyDocBodyMarkdown(content: unknown): void {
  void navigator.clipboard?.writeText(blocksToMarkdown(blocksOfDoc(content))).catch(() => {});
}

/** The refusals after which a draft is kept under a new id instead. */
const DRAFT_GONE = new Set(["DRAFT_MOVED", "NOT_A_DRAFT", "discarded", "published"]);

function discardOf(client: DocMergeClient, workspaceId: string) {
  return async (changesetId: string, expectedSavedAt?: number, reason?: DraftDiscardReason) => {
    const args = {
      workspaceId,
      operationId: newLogicalId(),
      changesetId,
      ...(expectedSavedAt === undefined ? {} : { expectedSavedAt }),
    };
    if (reason === undefined) {
      await client.mutation(ref.discardChangeset, args);
      return;
    }
    try {
      await client.mutation(ref.discardChangeset, { ...args, reason });
    } catch (error) {
      // A server older than `reason` refuses the argument. Production hides why ("Server Error"), so
      // that is tried again too, with the same `operationId`: a discard that did run is not run twice.
      const refused =
        error instanceof Error &&
        (error as { data?: unknown }).data === undefined &&
        /ArgumentValidationError|Validator error|Server Error/.test(error.message);
      if (!refused) throw error;
      await client.mutation(ref.discardChangeset, args);
    }
  };
}

/** The calls behind a member's private draft of a doc in publish mode. */
export function docDraftDeps(
  client: DocMergeClient,
  workspaceId: string,
): DraftCopyDeps & Pick<DocMergeServer, "discardChangeset"> {
  return {
    saveDocDraft: ({ content, baseContent, ...input }) =>
      client.mutation(ref.saveDocDraft, {
        ...input,
        workspaceId,
        operationId: newLogicalId(),
        contentJson: JSON.stringify(content),
        ...(baseContent === undefined ? {} : { baseContentJson: JSON.stringify(baseContent) }),
      }),
    newId: newLogicalId,
    isDraftGone: (error) => DRAFT_GONE.has(convexErrorData(error)?.reason ?? ""),
    discardChangeset: discardOf(client, workspaceId),
  };
}

export type DocMergeServer = {
  deps: Omit<OfflineMergeDeps, "store">;
  discardChangeset(
    changesetId: string,
    expectedSavedAt?: number,
    reason?: DraftDiscardReason,
  ): Promise<void>;
};

export function docMergeDeps(client: DocMergeClient, workspaceId: string): DocMergeServer {
  const collabClient = client as DocCollabClient;
  const discardChangeset = discardOf(client, workspaceId);
  const deps: Omit<OfflineMergeDeps, "store"> = {
    loadBody: (docId) => client.query(ref.getBody, { workspaceId, rootKind: "doc", rootId: docId }),
    loadBodyAt: (docId, bodyRev) => client.query(ref.getDocBodyAt, { workspaceId, docId, bodyRev }),
    saveBody: (input) =>
      saveBodyOverOt(input, {
        save: ({ docId, baseRev, content }) =>
          client.mutation(ref.saveBody, {
            workspaceId,
            operationId: newLogicalId(),
            rootKind: "doc",
            rootId: docId,
            baseRev,
            content,
            ...(input.publish === true ? { publish: true as const } : {}),
          }),
        // A live editing session owns the body: merge into it instead of saving over a revision.
        mergeIncoming: (merge) =>
          createConvexDocCollabApi(collabClient, { workspaceId, docId: input.docId }).mergeIncoming(
            merge,
          ),
      }),
    // A lost race is retried. An overlap, a missing base or publish mode is not: retrying cannot
    // change it.
    isConflict: (error) =>
      convexErrorData(error)?.code === "CONFLICT" &&
      convexErrorData(error)?.reason !== "MERGE_CONFLICT" &&
      convexErrorData(error)?.reason !== "BASE_UNAVAILABLE" &&
      convexErrorData(error)?.reason !== "PUBLISH_MODE",
    isHeld: (error) => convexErrorData(error)?.reason === "PUBLISH_MODE",
    // An overlap with a live session the stored body has not caught up with opens as a conflict.
    isOverlap: (error) => convexErrorData(error)?.reason === "MERGE_CONFLICT",
    loadLiveBody: async (docId) => {
      const liveDoc = await client.query(ref.getDoc, { workspaceId, docId });
      return loadLiveOtBody(
        createConvexDocCollabApi(collabClient, { workspaceId, docId }),
        liveDoc?.otSession?.epoch,
      );
    },
  };
  return { deps, discardChangeset };
}

export function useDocMergeDeps(client: DocMergeClient, workspaceId: string): DocMergeServer {
  return useMemo(() => docMergeDeps(client, workspaceId), [client, workspaceId]);
}
