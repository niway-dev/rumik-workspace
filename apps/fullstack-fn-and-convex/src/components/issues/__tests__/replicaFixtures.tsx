import { act, render } from "@testing-library/react";
import type { ReactElement } from "react";
import { vi } from "vitest";
import { MemoryLocalStore } from "@rumik/infra-sync";
import type { SyncEngine, SyncStatus } from "@rumik/application/sync";
import type { LocalRow } from "@rumik/domain/repositories";
import { SyncContextProvider } from "@rumik/sync-react";

/** A valid logical id: `scopeKey.team` rejects anything else. */
export const TEAM_ID = "0190a000-0000-7000-8000-000000000001";
export const TEAM_SCOPE = `team:${TEAM_ID}` as const;
export const team = { teamId: TEAM_ID, name: "Core", key: "CORE", defaultStatusId: "s1" };

export const row = (
  table: string,
  id: string,
  scopeKey: string,
  data: Record<string, unknown>,
  rev = 1,
): LocalRow => ({ table, id, scopeKey, rev, data: { id, scopeKey, rev, ...data } });

export const issueRow = (id: string, number: number | null, extra: Record<string, unknown> = {}) =>
  row(
    "issues",
    id,
    TEAM_SCOPE,
    {
      number,
      teamId: TEAM_ID,
      title: `Issue ${id}`,
      statusId: "s1",
      priority: 0,
      labelIds: [],
      sortKey: id,
      createdAt: 1,
      updatedAt: 1,
      ...extra,
    },
    number === null ? 0 : 1,
  );

/**
 * A body session over the fake's `openBody`: the tests keep scripting `openBody`, and the session
 * delivers its answer as a fresh body or its rejection as an error, once, unless closed first.
 */
export function sessionOverOpenBody(engine: { openBody: (id: string) => Promise<unknown> }) {
  return vi.fn(
    (
      rootId: string,
      handlers: {
        onData(event: { body: unknown; stale: boolean }): void;
        onError?(error: unknown): void;
      },
    ) => {
      let open = true;
      engine.openBody(rootId).then(
        (body) => open && handlers.onData({ body, stale: false }),
        (error: unknown) => open && handlers.onError?.(error),
      );
      return {
        close: () => {
          open = false;
        },
      };
    },
  );
}

// `useSyncExternalStore` needs the same snapshot until something changes.
const IDLE_STATUS: SyncStatus = {
  state: "idle",
  pending: 0,
  rejected: 0,
  skippedOps: 0,
  lastSyncedAt: null,
};

/** A fake engine over a real store: `emit` is what the engine does after a write or a round. */
export function fakeEngine() {
  let status = IDLE_STATUS;
  const listeners = new Set<() => void>();
  const engine = {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getStatus: () => status,
    write: vi.fn(async () => {}),
    openBody: vi.fn(async () => null),
    openBodySession: undefined as unknown,
    syncOnce: vi.fn(async () => {}),
    dismissRejected: vi.fn(async () => {}),
    start: () => {},
    stop: () => {},
  };
  engine.openBodySession = sessionOverOpenBody(engine);
  const emit = () => act(() => listeners.forEach((listener) => listener()));
  return {
    setStatus: (next: Partial<SyncStatus>) => {
      status = { ...status, ...next };
      emit();
    },
    engine: engine as unknown as SyncEngine & { write: ReturnType<typeof vi.fn> },
    emit,
  };
}

/** A warm team: access state, a cursor per scope, the workspace row, one status, and `issues`. */
export async function seedWarmTeam(
  store: MemoryLocalStore,
  issues: LocalRow[],
  /** The member's `user:` scope, when the server granted it (private drafts need it). */
  userScope?: string,
) {
  await store.setAccessState({
    accessVersion: 1,
    scopes: userScope === undefined ? ["ws", TEAM_SCOPE] : ["ws", TEAM_SCOPE, userScope],
  });
  await store.applyBatch({
    upserts: [row("workspaces", "w1", "ws", { issuePrefix: "NIW", name: "Niway" })],
    deletes: [],
    cursor: { scopeKey: "ws", seq: 1 },
  });
  await store.applyBatch({
    upserts: [
      row("statuses", "s1", TEAM_SCOPE, {
        teamId: TEAM_ID,
        name: "Todo",
        category: "unstarted",
        position: 0,
      }),
      ...issues,
    ],
    deletes: [],
    cursor: { scopeKey: TEAM_SCOPE, seq: 1 },
  });
  if (userScope !== undefined) {
    await store.applyBatch({ upserts: [], deletes: [], cursor: { scopeKey: userScope, seq: 0 } });
  }
}

export function renderInSync(ui: ReactElement, store: MemoryLocalStore) {
  const { engine, emit, setStatus } = fakeEngine();
  const result = render(
    <SyncContextProvider engine={engine} store={store}>
      {ui}
    </SyncContextProvider>,
  );
  return { ...result, engine, emit, setStatus };
}
