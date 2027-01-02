import { useCallback, useContext, useRef, useSyncExternalStore } from "react";
import type { SyncStatus } from "@rumik/application/sync";
import type { ILocalStore, LocalRow, RejectedItem } from "@rumik/domain/repositories";
import { SyncContext, type SyncContextValue } from "./sync-context";
import { issueKeyOf } from "./issue-key";
import { readyKey, rejectedKey, rowKey, rowsKey, scopesKey, warmKey } from "./replica-reader";

export function useSyncEngine(): SyncContextValue {
  const value = useContext(SyncContext);
  if (value === null) throw new Error("useSyncEngine must be used inside SyncContextProvider");
  return value;
}

/**
 * One reader key as an external store: `undefined` until the first read. A `null` key reads and
 * subscribes to nothing, for a hook that has nothing to ask.
 */
export function useReaderKey<T>(
  key: string | null,
  read: () => Promise<T>,
  tables?: readonly string[],
): T | undefined {
  const { reader } = useSyncEngine();
  // `read` changes identity on every render; the key is what identifies it. The reader keeps the
  // closure of the first hook that acquires a key, so each subscription hands it a frozen one: a
  // later render of another hook must not change what a shared key reads.
  const latest = useRef(read);
  latest.current = read;
  const latestTables = useRef(tables);
  latestTables.current = tables;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (key === null) return () => {};
      const off = reader.subscribe(listener);
      const frozen = latest.current;
      const release = reader.acquire(key, () => frozen(), latestTables.current);
      return () => {
        release();
        off();
      };
    },
    [reader, key],
  );
  return useSyncExternalStore(
    subscribe,
    () => (key === null ? undefined : (reader.get(key) as T | undefined)),
    () => undefined,
  );
}

/**
 * One derived snapshot of the replica, kept under `key` and re-read when one of `tables` changes
 * (or after every engine event when `tables` is omitted or the engine reports no table names). It
 * is replaced only when its JSON changed, so a screen that reads several tables re-renders once
 * per real change. `read` must not depend on anything but the store: the first holder's closure
 * serves every holder of the key. `undefined` until the first read.
 */
export function useReplicaSnapshot<T>(
  key: string | null,
  read: (store: ILocalStore) => Promise<T>,
  tables?: readonly string[],
) {
  const { store } = useSyncEngine();
  return useReaderKey(key === null ? null : `snapshot|${key}`, () => read(store), tables);
}

/**
 * The scope is in the access state the server granted. `undefined` until the first sync has stored
 * an access state: before it, "not warm" would be a guess, and a screen that acts on it would flash
 * "no access" for every member on every page load.
 */
export function useWarmScope(scopeKey: string): boolean | undefined {
  const { store } = useSyncEngine();
  return useReaderKey(warmKey(scopeKey), async () => {
    const access = await store.getAccessState();
    return access === null ? undefined : access.scopes.includes(scopeKey);
  });
}

/** Warm and bootstrapped (`undefined` while the access state is unknown): the scope has a cursor, so an empty read means empty, not "not loaded". */
export function useScopeReady(scopeKey: string): boolean | undefined {
  const { store } = useSyncEngine();
  return useReaderKey(readyKey(scopeKey), async () => {
    const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
    if (access === null) return undefined;
    return access.scopes.includes(scopeKey) && cursors[scopeKey] !== undefined;
  });
}

/**
 * Every warm scope and every warm scope that has a cursor (bootstrapped), for a screen that lists
 * teams or asks "is anything downloaded yet". `undefined` until the first sync has stored an
 * access state, for the same reason as `useWarmScope`.
 */
export function useReplicaScopes(): { warm: string[]; ready: string[] } | undefined {
  const { store } = useSyncEngine();
  return useReaderKey(scopesKey(), async () => {
    const [access, cursors] = await Promise.all([store.getAccessState(), store.getCursors()]);
    if (access === null) return undefined;
    return {
      warm: access.scopes,
      ready: access.scopes.filter((scope) => cursors[scope] !== undefined),
    };
  });
}

export function useReplicaRows(
  table: string,
  filter?: { scopeKey?: string },
  enabled = true,
): LocalRow[] | undefined {
  const { store } = useSyncEngine();
  const key = enabled ? rowsKey(table, filter?.scopeKey) : null;
  return useReaderKey(key, () => store.listRows(table, filter));
}

export function useReplicaRow(table: string, id: string): LocalRow | null | undefined {
  const { store } = useSyncEngine();
  return useReaderKey(rowKey(table, id), () => store.getRow(table, id));
}

export function useSyncStatus(): SyncStatus {
  const { engine } = useSyncEngine();
  return useSyncExternalStore(engine.subscribe, engine.getStatus, engine.getStatus);
}

/**
 * One slice of the sync status, re-rendering only while that slice changes. The selector must
 * return a value comparable with `Object.is` (a primitive or a stable reference): `syncing ↔
 * idle` ticks leave other slices alone and cause no render.
 */
export function useSyncStatusSelector<T>(selector: (status: SyncStatus) => T): T {
  const { engine } = useSyncEngine();
  const select = useRef(selector);
  select.current = selector;
  const cached = useRef<{ status: SyncStatus; value: T } | null>(null);
  const getSnapshot = useCallback(() => {
    const status = engine.getStatus();
    const next = select.current(status);
    const previous = cached.current;
    if (previous !== null && Object.is(previous.value, next)) {
      if (previous.status !== status) cached.current = { status, value: previous.value };
      return previous.value;
    }
    cached.current = { status, value: next };
    return next;
  }, [engine]);
  return useSyncExternalStore(engine.subscribe, getSnapshot, getSnapshot);
}

const isOffline = (status: SyncStatus): boolean => status.state === "offline";
const pendingCount = (status: SyncStatus): number => status.pending;

/** Whether the sync engine reports itself offline, without subscribing to the rest of its status. */
export function useIsSyncOffline(): boolean {
  return useSyncStatusSelector(isOffline);
}

/** How many outbox items are still pending, without subscribing to the rest of the sync status. */
export function useSyncPendingCount(): number {
  return useSyncStatusSelector(pendingCount);
}

const NO_ITEMS: RejectedWrite[] = [];

/** Tables whose optimistic rows carry the `pendingOperationId` of the write that made them. */
const OPTIMISTIC_DRAFT_TABLES = ["changesets", "changesetOps"];

export type RejectedWrite = RejectedItem & { issueKeys?: string[] };

async function listRejectedWithKeys(store: ILocalStore): Promise<RejectedWrite[]> {
  const items = await store.listRejected();
  if (!items.some((item) => Array.isArray(item.args.issueIds))) return items;
  const workspaces = await store.listRows("workspaces", { scopeKey: "ws" });
  return Promise.all(
    items.map(async (item) => {
      const ids = item.args.issueIds;
      if (!Array.isArray(ids)) return item;
      const workspace = workspaces.find((row) => row.id === item.args.workspaceId);
      const rows = await Promise.all(ids.map((id) => store.getRow("issues", String(id))));
      const issueKeys = rows.flatMap((row) => (row && issueKeyOf(row, workspace)) ?? []);
      return { ...item, issueKeys };
    }),
  );
}

export function useRejected(): {
  items: RejectedWrite[];
  dismiss(operationId: string): Promise<void>;
} {
  const { store, engine } = useSyncEngine();
  const items = useReaderKey(rejectedKey(), () => listRejectedWithKeys(store));
  return {
    items: items ?? NO_ITEMS,
    dismiss: async (operationId) => {
      // The engine undoes a refused write's optimistic rows before it rejects it, so this is a
      // guard for the ones it could not undo (a root it could not read, an item
      // rejected before that repair existed). Those rows are hidden only while
      // the item sits in the rejected list (`openChangesetOf`), and dismissing it ends that, so
      // they go first: else a draft whose `createChangeset` was refused would come back as a
      // changeset that does not exist, and every later edit would append to it.
      const item = (await store.listRejected()).find((entry) => entry.operationId === operationId);
      if (item !== undefined) {
        const deletes: { table: string; id: string }[] = [];
        for (const table of OPTIMISTIC_DRAFT_TABLES) {
          for (const row of await store.listRows(table, { scopeKey: item.scopeKey })) {
            if (row.data.pendingOperationId === operationId) deletes.push({ table, id: row.id });
          }
        }
        if (deletes.length > 0) await store.applyBatch({ upserts: [], deletes });
      }
      await engine.dismissRejected(operationId);
    },
  };
}
