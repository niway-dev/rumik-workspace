import { useMemo, useRef } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { errorData } from "@rumik/convex-api/convex/lib/errors";
import { newLogicalId } from "@rumik/domain/scope";
import {
  cleanNewDocTitle,
  docScopeMove,
  DocumentCreationLedger,
  type DocumentCreateRequest,
  type DocumentCreateResult,
} from "@rumik/web-ui";
import { useSyncEngine } from "@rumik/sync-react";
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
  const { engine } = useSyncEngine();
  // One ledger per editor: the ids of a creation outlive a lost response (see the ledger).
  const ledger = useRef<DocumentCreationLedger | null>(null);
  ledger.current ??= new DocumentCreationLedger(newLogicalId);
  return useMemo(
    () => ({
      /**
       * A new doc has no title: the editor shows the "Untitled" placeholder and the explorer a
       * muted "Untitled" row. The replica is asked to pull at once so the explorer lists the doc.
       */
      async createDoc(input: { scopeKey: string; folderId?: string }) {
        const docId = newLogicalId();
        await client.mutation(api.docs.createDoc, {
          workspaceId,
          operationId: newLogicalId(),
          docId,
          scopeKey: input.scopeKey,
          ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
          title: "",
          untitled: true,
        });
        await engine.syncOnce().catch(() => undefined);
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
      /**
       * One imported `.md` file: the document and its body in one mutation. The caller supplies the
       * ids so a retry of the same file replays instead of duplicating.
       */
      async importDoc(input: {
        ids: { docId: string; operationId: string; bodyOperationId: string };
        scopeKey: string;
        folderId?: string;
        title: string;
        status?: DocPatch["status"];
        tags?: string[];
        content: unknown;
      }) {
        const { ids, ...fields } = input;
        await client.mutation(api.docs.createDocWithBody, { workspaceId, ...ids, ...fields });
        return ids.docId;
      },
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
      /** Resolves with the doc's revision after the write. */
      async updateDoc(docId: string, patch: DocPatch) {
        return await client.mutation(api.docs.updateDoc, {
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
      /**
       * The Scope chip: a private draft leaves through `publishDoc`, a move between the workspace
       * and a team through `moveDoc`. A `user:` destination is never sent: `docScopeMove` says
       * `none`, and the server refuses it too. Like every doc write it is a live
       * mutation, and the replica is asked to pull at once so the explorer and the chip follow.
       */
      async moveDocScope(docId: string, fromScopeKey: string, toScopeKey: string) {
        const kind = docScopeMove(fromScopeKey, toScopeKey);
        if (kind === "none") return;
        await client.mutation(kind === "publish" ? api.docs.publishDoc : api.docs.moveDoc, {
          workspaceId,
          operationId: newLogicalId(),
          docId,
          toScopeKey,
        });
        await engine.syncOnce().catch(() => undefined);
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
    [workspaceId, client, engine],
  );
}
