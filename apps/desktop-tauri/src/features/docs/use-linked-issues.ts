import type { ILocalStore } from "@rumik/domain/repositories";
import { useReplicaSnapshot } from "@rumik/sync-react";

/** What a doc shows of an issue linked to it. */
export type LinkedIssueRow = {
  id: string;
  number: unknown;
  title: string;
  teamId: string;
};

async function readLinkedIssues(store: ILocalStore, docId: string): Promise<LinkedIssueRow[]> {
  const rows = await store.listRows("issues");
  return rows
    .filter((row) => row.data.specDocId === docId && row.data.archivedAt === undefined)
    .map((row) => ({
      id: row.id,
      number: row.data.number,
      title: String(row.data.title ?? ""),
      teamId: String(row.data.teamId ?? ""),
    }))
    .sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * The live issues whose spec is `docId`, so an edit to any other issue does not re-render the doc.
 * The reader key carries the doc: a key keeps the first closure it was given.
 */
export function useLinkedIssues(docId: string): LinkedIssueRow[] | undefined {
  return useReplicaSnapshot(
    `doc-linked-issues|${docId}`,
    (store) => readLinkedIssues(store, docId),
    ["issues"],
  );
}
