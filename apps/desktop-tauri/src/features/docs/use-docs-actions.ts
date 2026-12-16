import { useMemo, useRef } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorData } from "@rumik/convex-api/convex/lib/errors";
import { newLogicalId } from "@rumik/domain/scope";
import {
  cleanNewDocTitle,
  DocumentCreationLedger,
  type DocumentCreateRequest,
  type DocumentCreateResult,
} from "@rumik/web-ui";
import { useConvexClient } from "@/features/sync/desktop-sync-provider";

export type DocPatch = {
  title?: string;
  status?: "draft" | "in_review" | "published" | "deprecated";
  tags?: string[];
};

/**
 * The doc writes of the desktop: live Convex mutations, never outbox items (a doc's metadata and
 * body are online-only in this layer). The replica picks every change up from the feed.
 */
export function useDocsActions(workspaceId: string) {
  const client = useConvexClient();
  // One ledger per editor: the ids of a creation outlive a lost response (see the ledger).
  const ledger = useRef<DocumentCreationLedger | null>(null);
  ledger.current ??= new DocumentCreationLedger(newLogicalId);
  return useMemo(
    () => ({
      async createDoc(input: { scopeKey: string; folderId?: string; title?: string }) {
        const docId = newLogicalId();
        await client.mutation(api.docs.createDoc, {
          workspaceId,
          operationId: newLogicalId(),
          docId,
          scopeKey: input.scopeKey,
          ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
          title: input.title ?? "Untitled",
        });
        return docId;
      },
      /**
       * A doc created for a link, once per intent: a double submit shares one write and a retry
       * after a lost response reuses the operation and doc ids, so the server answers the same
       * doc. Answers its key (`DOC-12`) for the link. Never touches the body.
       */
      async createLinkedDoc(request: DocumentCreateRequest): Promise<DocumentCreateResult> {
        const title = cleanNewDocTitle(request.title);
        return await ledger.current!.run(
          request,
          async (ids) => {
            const created = await client.mutation(api.docs.createDoc, {
              workspaceId,
              operationId: ids.operationId,
              docId: ids.docId,
              scopeKey: request.scopeKey,
              ...(request.folderId === undefined ? {} : { folderId: request.folderId }),
              title,
            });
            return { docId: ids.docId, key: created.key, title, scopeKey: request.scopeKey };
          },
          // A ConvexError means the server answered and rolled back: nothing was written.
          (error) => errorData(error) !== null,
        );
      },
      /** The doc an intent created, once its response arrived (the recovery link of a failed insertion). */
      createdForIntent: (intentId: string) => ledger.current!.created(intentId),
      async createFolder(input: { scopeKey: string; parentFolderId?: string; name: string }) {
        await client.mutation(api.docFolders.createDocFolder, {
          workspaceId,
          operationId: newLogicalId(),
          folderId: newLogicalId(),
          scopeKey: input.scopeKey,
          ...(input.parentFolderId === undefined ? {} : { parentFolderId: input.parentFolderId }),
          name: input.name,
        });
      },
      async updateDoc(docId: string, patch: DocPatch) {
        await client.mutation(api.docs.updateDoc, {
          workspaceId,
          operationId: newLogicalId(),
          docId,
          patch,
        });
      },
      async publishDoc(docId: string, toScopeKey: string) {
        await client.mutation(api.docs.publishDoc, {
          workspaceId,
          operationId: newLogicalId(),
          docId,
          toScopeKey,
        });
      },
      async grant(input: { docId: string; granteeTeamId: string; role: "view" | "edit" }) {
        await client.mutation(api.docGrants.grantToTeam, {
          workspaceId,
          operationId: newLogicalId(),
          grantId: newLogicalId(),
          ...input,
        });
      },
      async revoke(input: { docId: string; granteeTeamId: string }) {
        await client.mutation(api.docGrants.revokeDocGrant, { workspaceId, ...input });
      },
    }),
    [workspaceId, client],
  );
}
