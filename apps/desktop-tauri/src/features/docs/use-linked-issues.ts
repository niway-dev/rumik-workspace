import type { ILocalStore } from "@rumik/domain/repositories";
import { STATUS_CATEGORIES, type StatusCategory } from "@rumik/domain/views";
import { useReplicaSnapshot } from "@rumik/sync-react";

/** What a doc shows of an issue linked to it. */
export type LinkedIssueRow = {
  id: string;
  number: unknown;
  title: string;
  teamId: string;
  statusName: string;
  statusCategory: StatusCategory;
  isSpec: boolean;
};

const categoryOf = (value: unknown): StatusCategory =>
  (STATUS_CATEGORIES as readonly unknown[]).includes(value) ? (value as StatusCategory) : "backlog";

async function readLinkedIssues(store: ILocalStore, docId: string): Promise<LinkedIssueRow[]> {
  const [rows, statuses] = await Promise.all([
    store.listRows("issues"),
    store.listRows("statuses"),
  ]);
  const statusById = new Map(statuses.map((row) => [row.id, row.data]));
  return rows
    .filter(
      (row) =>
        row.data.archivedAt === undefined &&
        (row.data.specDocId === docId ||
          (Array.isArray(row.data.docIds) && row.data.docIds.includes(docId))),
    )
    .map((row) => {
      const status = statusById.get(String(row.data.statusId ?? ""));
      return {
        id: row.id,
        number: row.data.number,
        title: String(row.data.title ?? ""),
        teamId: String(row.data.teamId ?? ""),
        statusName: String(status?.name ?? ""),
        statusCategory: categoryOf(status?.category),
        isSpec: row.data.specDocId === docId,
      };
    })
    .sort((left, right) => left.id.localeCompare(right.id));
}

/**
 * The live issues that use `docId` as their spec or as another document, so an edit to any other
 * issue does not re-render the doc. The reader key carries the doc: a key keeps the first closure
 * it was given.
 */
export function useLinkedIssues(docId: string): LinkedIssueRow[] | undefined {
  return useReplicaSnapshot(
    `doc-linked-issues|${docId}`,
    (store) => readLinkedIssues(store, docId),
    ["issues", "statuses"],
  );
}
