import { useMemo } from "react";
import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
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
      /** A doc made from a ghost link `[[Title]]`: answers its key (`DOC-12`) for the link. */
      async createDocForLink(input: { scopeKey: string; folderId?: string; title: string }) {
        const docId = newLogicalId();
        const created = await client.mutation(api.docs.createDoc, {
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
