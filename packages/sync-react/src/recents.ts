// What the command menu lists before anything is typed. Both hooks are called only inside the open
// menu, read every warm scope as it is (a team still syncing does not hold them back) and keep only
// the rows they show.
import type { LocalRow } from "@rumik/domain/repositories";
import { docKey, docPathLabel, recentDocs } from "@rumik/domain/docs";
import { docRowOf, readDocPlaces } from "./docs";
import { useReplicaSnapshot } from "./hooks";

export type RecentDoc = {
  id: string;
  number: number;
  key: string;
  title: string;
  path: string;
  /** In the member's private drafts. */
  private: boolean;
};

/**
 * The latest updated docs the member holds, newest first. A doc shared by a grant is not one: the
 * grant carries no update time. `undefined` until the first read.
 */
export function useRecentDocs(limit: number): RecentDoc[] | undefined {
  return useReplicaSnapshot(
    `docrecent|${limit}`,
    async (store) => {
      const [rows, places] = await Promise.all([store.listRows("docs"), readDocPlaces(store)]);
      return recentDocs(rows.map(docRowOf), limit).map((doc) => ({
        id: doc.id,
        number: doc.number,
        key: docKey(doc.number),
        title: doc.title,
        path: docPathLabel(doc, places.teams, places.folders),
        private: doc.scopeKey.startsWith("user:"),
      }));
    },
    ["docs", "docFolders", "teams"],
  );
}

const updatedAt = (row: LocalRow): number =>
  typeof row.data.updatedAt === "number" ? row.data.updatedAt : 0;

/** The latest updated issues that are not archived, newest first. `undefined` until the first read. */
export function useRecentIssues(limit: number): LocalRow[] | undefined {
  return useReplicaSnapshot(
    `issuerecent|${limit}`,
    async (store) =>
      (await store.listRows("issues"))
        .filter((row) => row.data.archivedAt === undefined)
        .sort((a, b) => updatedAt(b) - updatedAt(a))
        .slice(0, limit),
    ["issues"],
  );
}
