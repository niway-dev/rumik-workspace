import { useMutation } from "convex/react";
import { useMemo } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";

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
  const createDoc = useMutation(api.docs.createDoc);
  const updateDoc = useMutation(api.docs.updateDoc);
  const publishDoc = useMutation(api.docs.publishDoc);
  const createFolder = useMutation(api.docFolders.createDocFolder);
  const grantToTeam = useMutation(api.docGrants.grantToTeam);
  const revokeDocGrant = useMutation(api.docGrants.revokeDocGrant);
  return useMemo(
    () => ({
      async createDoc(input: { scopeKey: string; folderId?: string; title?: string }) {
        const docId = newLogicalId();
        await createDoc({
          workspaceId,
          operationId: newLogicalId(),
          docId,
          scopeKey: input.scopeKey,
          ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
          title: input.title ?? "Untitled",
        });
        return docId;
      },
      /** A doc made from a ghost link `[[Title]]`: answers its key (`DOC-12`) for the link. */
      async createDocForLink(input: { scopeKey: string; folderId?: string; title: string }) {
        const docId = newLogicalId();
        const created = await createDoc({
          workspaceId,
          operationId: newLogicalId(),
          docId,
          scopeKey: input.scopeKey,
          ...(input.folderId === undefined ? {} : { folderId: input.folderId }),
          title: input.title,
        });
        return { docId, key: created.key };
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
      async updateDoc(docId: string, patch: DocPatch) {
        await updateDoc({ workspaceId, operationId: newLogicalId(), docId, patch });
      },
      async publishDoc(docId: string, toScopeKey: string) {
        await publishDoc({ workspaceId, operationId: newLogicalId(), docId, toScopeKey });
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
    }),
    [workspaceId, createDoc, updateDoc, publishDoc, createFolder, grantToTeam, revokeDocGrant],
  );
}
