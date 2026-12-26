import { useCallback, useMemo, useRef } from "react";
import { newLogicalId } from "@rumik/domain/scope";
import {
  buildChangesetOpRow,
  buildChangesetRow,
  nextOpSeq,
  type ChangesetOpInput,
} from "@rumik/infra-sync";
import { discardedChangesetsOf } from "./doc-proposals";
import { openChangesetOf, type OpenChangeset } from "./draft-overlay";
import { useRejected, useReplicaRows, useReplicaScopes, useSyncEngine } from "./hooks";
import type { SyncContextValue } from "./sync-context";

/** A refusal with its own reason, shown to the member as is (an app's `errorMessage` hides plain errors). */
export class DraftActionError extends Error {
  constructor(
    message: string,
    /** What refused it, so an app can show the message in its language. */
    readonly reason?: "noDraft" | "offline" | "syncing",
  ) {
    super(message);
  }
}

/**
 * The live half of a private draft: the two mutations that need the server's re-check and the
 * connection state that gates them. The app supplies it from its Convex client, so this package
 * imports neither Convex nor its generated API directly (it uses `@rumik/infra-sync` only for the
 * pure row builders that write a draft into the outbox).
 */
export type DraftServer = {
  /** True while the socket is up: a mutation sent on a closed one fires on reconnect, racing the outbox. */
  isConnected(): boolean;
  publishChangeset(args: {
    workspaceId: string;
    operationId: string;
    changesetId: string;
  }): Promise<unknown>;
  discardChangeset(args: {
    workspaceId: string;
    operationId: string;
    changesetId: string;
  }): Promise<unknown>;
};

/** The member's open changeset as the replica holds it, and the `user:<memberId>` scope it lives in. */
export type OpenChangesetView = {
  /** The member's `user:<memberId>` scope; `null` until the server has granted it. */
  userScope: string | null;
  /** The open changeset and its ops; `null` when the member has none (or the replica has not synced yet). */
  changeset: OpenChangeset | null;
};

/**
 * Read-only: the draft as the replica shows it, so a screen that only displays it (the web's
 * sidebar) never needs the connection. Rows of a queued write that the server refused are left
 * out (`openChangesetOf`).
 */
export function useOpenChangeset(): OpenChangesetView {
  const scopes = useReplicaScopes();
  // Ready, not just warm: before the scope's first snapshot the store holds no changesets, and an
  // append would find "no open draft" and queue a second `createChangeset`.
  const userScope = scopes?.ready.find((scope) => scope.startsWith("user:")) ?? null;
  const changesets = useReplicaRows("changesets");
  const ops = useReplicaRows("changesetOps");
  const rejected = useRejected();

  const rejectedIds = useMemo(
    () => new Set(rejected.items.map((item) => item.operationId)),
    [rejected.items],
  );
  const changeset = useMemo(
    () =>
      userScope === null
        ? null
        : openChangesetOf(
            (changesets ?? []).filter((row) => row.scopeKey === userScope),
            (ops ?? []).filter((row) => row.scopeKey === userScope),
            rejectedIds,
            "app",
          ),
    [userScope, changesets, ops, rejectedIds],
  );
  return { userScope, changeset };
}

/** What an append needs: the engine and store of the sync context, and the member's draft scope. */
export type DraftTarget = {
  engine: SyncContextValue["engine"];
  store: SyncContextValue["store"];
  workspaceId: string;
  /** The `user:<memberId>` scope of the member. */
  userScope: string;
};

const queues = new WeakMap<object, Promise<unknown>>();

/**
 * Runs `task` after every task already queued for the same store. The draft hook and the desktop
 * mirror both append to the member's open changeset: one queue per store keeps them from both
 * finding "no open changeset", or from computing the same `seq`.
 */
export function serializeOnStore<T>(store: object, task: () => Promise<T>): Promise<T> {
  const next = (queues.get(store) ?? Promise.resolve()).then(task, task);
  queues.set(
    store,
    next.catch(() => {}),
  );
  return next;
}

/**
 * Queues one op into the member's open changeset through the outbox, creating the changeset first
 * (queued before the op, so the outbox pushes them in order) when the member has none. `source`
 * names where a new changeset came from, and an open one is reused only when it has the same
 * source (`openChangesetOf`'s `kind`): file edits and issue drafts never share one. The caller
 * runs it through `serializeOnStore`: two at once would both find no open changeset, or compute
 * one `seq`.
 */
export async function appendToOpenChangeset(
  target: DraftTarget,
  operationId: string,
  op: ChangesetOpInput,
  options: { source?: "app" | "file"; name?: string; docId?: string } = {},
): Promise<void> {
  const { engine, store, workspaceId, userScope } = target;
  // From the store, not the last render: the previous op of this queue is already in it.
  const [changesetRows, opRows, rejectedItems] = await Promise.all([
    store.listRows("changesets", { scopeKey: userScope }),
    store.listRows("changesetOps", { scopeKey: userScope }),
    store.listRejected(),
  ]);
  const dead = new Set(rejectedItems.map((item) => item.operationId));
  const discarded = discardedChangesetsOf(store);
  const liveChangesets =
    discarded.size === 0 ? changesetRows : changesetRows.filter((row) => !discarded.has(row.id));
  const source = options.source ?? "app";
  // File drafts keep one changeset per document (`options.docId`), separate from the issue draft,
  // so one stale file never blocks publishing another document or the member's issue changes.
  let changesetId =
    openChangesetOf(liveChangesets, opRows, dead, source, options.docId)?.changesetId ?? null;
  if (changesetId === null) {
    const createOperationId = newLogicalId();
    changesetId = newLogicalId();
    const name = options.name ?? `Draft ${new Date().toLocaleDateString("en-CA")}`;
    await engine.write({
      fn: "changesets:createChangeset",
      args: { workspaceId, changesetId, name, ...(source === "app" ? {} : { source }) },
      scopeKey: userScope,
      operationId: createOperationId,
      optimistic: buildChangesetRow({
        changesetId,
        operationId: createOperationId,
        name,
        ownerMemberId: userScope.slice("user:".length),
        now: Date.now(),
        source,
      }),
    });
  }
  await engine.write({
    fn: "changesets:appendChangesetOp",
    args: { workspaceId, changesetId, op },
    scopeKey: userScope,
    operationId,
    optimistic: buildChangesetOpRow({
      operationId,
      changesetId,
      scopeKey: userScope,
      seq: nextOpSeq(opRows, changesetId),
      op,
      now: Date.now(),
    }),
  });
}

export type ReplicaDraft = OpenChangesetView & {
  /** Queues a `create` op (the new-issue dialog's "Save to private draft"). */
  appendCreate(input: {
    operationId: string;
    issueId: string;
    teamId: string;
    patch: Record<string, unknown>;
  }): Promise<void>;
  /** Queues an `update` op on a live issue, with the `rev` the member edited from as `baseRev`. */
  appendUpdate(input: {
    issueId: string;
    teamId: string;
    baseRev: number;
    patch: Record<string, unknown>;
  }): Promise<void>;
  /** Live mutations: they need the server's re-check, so they are never queued. */
  publish(): Promise<unknown>;
  discard(): Promise<unknown>;
};

/**
 * The member's private draft, read from and written through the replica on both the web and the
 * desktop. Reads come from the replica (the `user:<memberId>` scope is stored with the rest);
 * `appendCreate` and `appendUpdate` go through the outbox with optimistic changeset and op rows,
 * so drafting works offline. The draft's first op queues a `createChangeset` before its
 * `appendChangesetOp`, and the outbox pushes them in order. `publish` and `discard` are live
 * mutations through `server`.
 */
export function useReplicaDraft(workspaceId: string | null, server: DraftServer): ReplicaDraft {
  const { engine, store } = useSyncEngine();
  const { userScope, changeset } = useOpenChangeset();
  const serverRef = useRef(server);
  serverRef.current = server;

  // Appends run one at a time (and behind the mirror's, which share the store's queue): two quick
  // ops must not both find "no open changeset" and queue two `createChangeset`, nor compute the
  // same `seq`.
  const serial = useCallback(
    <T>(task: () => Promise<T>): Promise<T> => serializeOnStore(store, task),
    [store],
  );

  const append = useCallback(
    (operationId: string, op: ChangesetOpInput) =>
      serial(async () => {
        if (workspaceId === null || userScope === null) {
          throw new Error("Private drafts need a synced workspace.");
        }
        await appendToOpenChangeset({ engine, store, workspaceId, userScope }, operationId, op);
      }),
    [engine, store, serial, userScope, workspaceId],
  );

  const act = (name: "publishChangeset" | "discardChangeset") => (): Promise<unknown> =>
    // Behind the appends in flight: the outbox check below must see an op that is still being
    // queued, or the publish would leave it out and send it to a closed changeset.
    serial(async () => {
      if (workspaceId === null || userScope === null) {
        throw new DraftActionError("There is no open draft.", "noDraft");
      }
      // From the store, like `append`: a draft whose first op is still being queued is not in
      // the last render yet.
      const [changesetRows, opRows, rejectedItems] = await Promise.all([
        store.listRows("changesets", { scopeKey: userScope }),
        store.listRows("changesetOps", { scopeKey: userScope }),
        store.listRejected(),
      ]);
      const open = openChangesetOf(
        changesetRows,
        opRows,
        new Set(rejectedItems.map((item) => item.operationId)),
        "app",
      );
      if (open === null) throw new DraftActionError("There is no open draft.", "noDraft");
      // A mutation sent while the socket is down is held by the client and fires on reconnect,
      // where it can race with the queued writes.
      if (!serverRef.current.isConnected()) {
        throw new DraftActionError(
          "You're offline. Publish and Discard need a connection.",
          "offline",
        );
      }
      // The server knows only what the outbox has pushed: publishing earlier would miss ops, or
      // name a changeset it has not created yet.
      if ((await store.listOutbox()).some((item) => item.scopeKey === userScope)) {
        throw new DraftActionError(
          "Your draft is still syncing. Try again in a moment.",
          "syncing",
        );
      }
      const args = { workspaceId, operationId: newLogicalId(), changesetId: open.changesetId };
      const result = await serverRef.current[name](args);
      // The changeset is closed on the server: pull it now, so a following edit does not append
      // to a draft this device still shows as open. On a follower tab `syncOnce` only nudges the
      // leader, so that window is as long as the leader's pull.
      await engine.syncOnce().catch(() => {});
      return result;
    });

  return {
    userScope,
    changeset,
    appendCreate: ({ operationId, issueId, teamId, patch }) =>
      append(operationId, {
        opType: "create",
        targetKind: "issue",
        targetId: issueId,
        targetScopeKey: `team:${teamId}`,
        patch,
      }),
    appendUpdate: ({ issueId, teamId, baseRev, patch }) =>
      append(newLogicalId(), {
        opType: "update",
        targetKind: "issue",
        targetId: issueId,
        targetScopeKey: `team:${teamId}`,
        baseRev,
        patch,
      }),
    publish: act("publishChangeset"),
    discard: act("discardChangeset"),
  };
}
