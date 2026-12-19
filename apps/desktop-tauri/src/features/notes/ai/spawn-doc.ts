import { api } from "@rumik/convex-api/convex/_generated/api";
import { newLogicalId } from "@rumik/domain/scope";
import type { ConvexSyncClient } from "@rumik/infra-sync";

export type SpawnedDoc = { docId: string; key: string };

/** The ids of one create, kept across retries so a lost response replays instead of duplicating. */
export type SpawnIds = { docId: string; operationId: string; bodyOperationId: string };

export const newSpawnIds = (): SpawnIds => ({
  docId: newLogicalId(),
  operationId: newLogicalId(),
  bodyOperationId: newLogicalId(),
});

/**
 * Creates one workspace `DOC-N` from a formalized note: the document and its first body in one
 * mutation (both or neither). The scope is the workspace, so the member sees in the preview that
 * the text leaves their private note; the note itself is not touched.
 */
export async function createDocFromNote(
  client: Pick<ConvexSyncClient, "mutation">,
  input: { workspaceId: string; title: string; content: unknown; ids: SpawnIds },
): Promise<SpawnedDoc> {
  const created = await client.mutation(api.docs.createDocWithBody, {
    workspaceId: input.workspaceId,
    ...input.ids,
    scopeKey: "ws",
    title: input.title,
    content: input.content,
  });
  return { docId: input.ids.docId, key: created.key };
}
