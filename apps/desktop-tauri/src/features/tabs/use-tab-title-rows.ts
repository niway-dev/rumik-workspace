import { useMemo, useRef } from "react";
import type { ILocalStore, LocalRow } from "@rumik/domain/repositories";
import { useReplicaSnapshot } from "@rumik/sync-react";
import { currentLocation, type TabsState } from "./tabs-reducer";

type TitleTable = "issues" | "docs" | "notes";

/** The fields `tabTitleState` reads from each table; anything else must not re-render the tabs. */
const TITLE_FIELDS: Record<TitleTable, readonly string[]> = {
  issues: ["number", "archivedAt"],
  docs: ["title"],
  notes: ["title"],
};

const TABLES: readonly TitleTable[] = ["issues", "docs", "notes"];

type OpenIds = Record<TitleTable, string[]>;

function openIds(state: TabsState | null): OpenIds {
  const ids: Record<TitleTable, Set<string>> = {
    issues: new Set(),
    docs: new Set(),
    notes: new Set(),
  };
  for (const tab of state?.tabs ?? []) {
    const location = currentLocation(tab);
    if (location.kind === "team-issues" && location.peekIssueId !== null) {
      ids.issues.add(location.peekIssueId);
    } else if (location.kind === "docs" && location.tab !== "table" && location.docId !== null) {
      ids.docs.add(location.docId);
    } else if (location.kind === "notes" && location.noteId !== null) {
      ids.notes.add(location.noteId);
    }
  }
  return {
    issues: [...ids.issues].sort(),
    docs: [...ids.docs].sort(),
    notes: [...ids.notes].sort(),
  };
}

/** One row cut down to its title fields. `rev` is left at 0: it moves on every unrelated edit. */
function titleRow(row: LocalRow): LocalRow {
  const data = Object.fromEntries(
    TITLE_FIELDS[row.table as TitleTable].map((field) => [field, row.data[field]]),
  );
  return { table: row.table, id: row.id, scopeKey: row.scopeKey, rev: 0, data };
}

async function readTitleRows(store: ILocalStore, ids: OpenIds) {
  // One batched read for all three tables: a call per tab would cost one IPC round trip each.
  const keys = TABLES.flatMap((table) => ids[table].map((id) => ({ table, id })));
  const found = keys.length === 0 ? [] : (await store.getRows(keys)).rows;
  const rows = found.flatMap((row) => (row === null ? [] : [titleRow(row)]));
  const of = (table: TitleTable) => rows.filter((row) => row.table === table);
  return { issues: of("issues"), docs: of("docs"), notes: of("notes") };
}

const NONE: Awaited<ReturnType<typeof readTitleRows>> = { issues: [], docs: [], notes: [] };

/**
 * The issues, docs and notes the open tabs point at, reduced to what their titles show. The reader
 * key carries the ids: a key keeps the first closure it was given.
 */
export function useTabTitleRows(state: TabsState | null) {
  const ids = useMemo(() => openIds(state), [state]);
  const rows = useReplicaSnapshot(
    `tab-title-rows|${JSON.stringify(ids)}`,
    (store) => readTitleRows(store, ids),
    TABLES,
  );
  // A tab that opens or navigates changes the key, which reads `undefined` for a moment: the titles
  // already on screen stay until the new read answers.
  const last = useRef(NONE);
  if (rows !== undefined) last.current = rows;
  return last.current;
}
