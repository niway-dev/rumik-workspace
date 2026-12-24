import { makeFunctionReference } from "convex/server";
import { useMemo } from "react";
import type { OfflineMergeDeps } from "@rumik/application/docs";
import { blocksOfDoc } from "@rumik/domain/docs";
import { newLogicalId } from "@rumik/domain/scope";
import { blocksToMarkdown } from "@rumik/markdown";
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
    },
    { rev: number }
  >("bodies:saveBody"),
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
    { workspaceId: string; operationId: string; changesetId: string },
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

export type DocMergeServer = {
  deps: Omit<OfflineMergeDeps, "store">;
  discardChangeset(changesetId: string): Promise<void>;
};

export function docMergeDeps(client: DocMergeClient, workspaceId: string): DocMergeServer {
  const collabClient = client as DocCollabClient;
  const discardChangeset = async (changesetId: string) => {
    await client.mutation(ref.discardChangeset, {
      workspaceId,
      operationId: newLogicalId(),
      changesetId,
    });
  };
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
