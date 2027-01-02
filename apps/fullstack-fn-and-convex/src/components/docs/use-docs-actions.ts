import { useMutation } from "convex/react";
import { useMemo, useRef } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import {
  cleanNewDocTitle,
  docScopeMove,
  DocumentCreationLedger,
  MAX_NEW_DOC_TITLE,
  TITLE_CREATE_RETRY_MS,
  type DocumentCreateIds,
  type DocumentCreateRequest,
  type DocumentCreateResult,
} from "@rumik/web-ui";
import { useSyncEngine } from "@rumik/sync-react";
import { errorData } from "@/lib/convex-errors";

export type DocPatch = {
  title?: string;
  status?: "draft" | "in_review" | "published" | "deprecated";
  tags?: string[];
};

/**
 * The doc writes of the web: live Convex mutations, never outbox items. A doc's metadata and its
 * body are online-only in this layer (the offline doc drafts arrive with the desktop mirror), and
 * the replica picks every change up from the feed.
 */
export function useDocsActions(workspaceId: string) {
  const { engine } = useSyncEngine();
  const createDoc = useMutation(api.docs.createDoc);
  const createDocWithBody = useMutation(api.docs.createDocWithBody);
  const updateDoc = useMutation(api.docs.updateDoc);
  const publishDoc = useMutation(api.docs.publishDoc);
  const moveDoc = useMutation(api.docs.moveDoc);
  const createFolder = useMutation(api.docFolders.createDocFolder);
  const grantToTeam = useMutation(api.docGrants.grantToTeam);
  const revokeDocGrant = useMutation(api.docGrants.revokeDocGrant);
  // One ledger per editor: the ids of a creation outlive a lost response (see the ledger).
  const ledger = useRef<DocumentCreationLedger | null>(null);
  ledger.current ??= new DocumentCreationLedger(newLogicalId);
  return useMemo(() => {
    const send = async (ids: DocumentCreateIds, request: DocumentCreateRequest) => {
      const title = cleanNewDocTitle(request.title);
      const created = await createDoc({
        workspaceId,
        operationId: ids.operationId,
        docId: ids.docId,
        scopeKey: request.scopeKey,
        ...(request.folderId === undefined ? {} : { folderId: request.folderId }),
        title,
        ...(title === "" ? { untitled: true } : {}),
      });
      return { docId: ids.docId, key: created.key, title, scopeKey: request.scopeKey };
    };
    // A ConvexError means the server answered and rolled back: nothing was written.
    const answered = (error: unknown) => errorData(error) !== null;
    const run = (request: DocumentCreateRequest, retryWithinMs?: number) =>
      ledger.current!.run(request, send, answered, retryWithinMs);
    return {
      /**
       * With a title, the doc is created with it; the same press retried within
       * `TITLE_CREATE_RETRY_MS` of a lost response reuses the ids, so it makes one doc. Without one the doc is untitled: the editor shows the
       * "Untitled" placeholder and the explorer a muted row, so no one has to delete placeholder
       * text before typing. The replica is asked to pull at once, so the explorer lists the doc
       * without waiting for the next round.
       */
      async createDoc(input: { scopeKey: string; folderId?: string; title?: string }) {
        const { title: typed = "", ...target } = input;
        const title = cleanNewDocTitle(typed).slice(0, MAX_NEW_DOC_TITLE);
        let docId: string;
        if (title === "") {
          docId = newLogicalId();
          await createDoc({
            workspaceId,
            operationId: newLogicalId(),
            docId,
            scopeKey: target.scopeKey,
            ...(target.folderId === undefined ? {} : { folderId: target.folderId }),
            title: "",
            untitled: true,
          });
        } else {
          const intentId = JSON.stringify([target.scopeKey, target.folderId ?? null, title]);
          ({ docId } = await run({ intentId, title, ...target }, TITLE_CREATE_RETRY_MS));
          ledger.current!.release(intentId);
        }
        await engine.syncOnce().catch(() => undefined);
        return docId;
      },
      /**
       * A doc created for a link, once per intent: a double submit shares one write and a retry
       * after a lost response reuses the operation and doc ids, so the server answers the same
       * doc. Answers its key (`DOC-12`) for the link. Never touches the body.
       */
      createLinkedDoc: (request: DocumentCreateRequest): Promise<DocumentCreateResult> =>
        run(request),
      /** The doc an intent created, once its response arrived (the recovery link of a failed insertion). */
      createdForIntent: (intentId: string) => ledger.current!.created(intentId),
      /**
       * One imported `.md` file: the document and its body in one mutation. The three ids come from
       * the caller so a retry of the same file replays instead of duplicating.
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
        await createDocWithBody({ workspaceId, ...ids, ...fields });
        return ids.docId;
      },
      async createFolder(input: { scopeKey: string; parentFolderId?: string; name: string }) {
        await createFolder({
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
        return await updateDoc({ workspaceId, operationId: newLogicalId(), docId, patch });
      },
      async publishDoc(docId: string, toScopeKey: string) {
        await publishDoc({ workspaceId, operationId: newLogicalId(), docId, toScopeKey });
      },
      /**
       * The Scope chip: a private draft leaves through `publishDoc`, a move between the workspace
       * and a team through `moveDoc`. A `user:` destination is never sent: `docScopeMove` says
       * `none`, and the server refuses it too. The replica is asked to pull at
       * once, so the explorer and the chip show the new scope without waiting for the next round.
       */
      async moveDocScope(docId: string, fromScopeKey: string, toScopeKey: string) {
        const kind = docScopeMove(fromScopeKey, toScopeKey);
        if (kind === "none") return;
        if (kind === "publish") {
          await publishDoc({ workspaceId, operationId: newLogicalId(), docId, toScopeKey });
        } else {
          await moveDoc({ workspaceId, operationId: newLogicalId(), docId, toScopeKey });
        }
        await engine.syncOnce().catch(() => undefined);
      },
      async grant(input: { docId: string; granteeTeamId: string; role: "view" | "edit" }) {
        await grantToTeam({
          workspaceId,
          operationId: newLogicalId(),
          grantId: newLogicalId(),
          ...input,
        });
      },
      async revoke(input: { docId: string; granteeTeamId: string }) {
        await revokeDocGrant({ workspaceId, ...input });
      },
    };
  }, [
    workspaceId,
    engine,
    createDoc,
    createDocWithBody,
    updateDoc,
    publishDoc,
    moveDoc,
    createFolder,
    grantToTeam,
    revokeDocGrant,
  ]);
}
